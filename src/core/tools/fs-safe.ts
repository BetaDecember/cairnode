import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isWithin, resolveRealWithin } from './paths.ts'
import type { ToolContext } from './types.ts'

const MAX_READ_BYTES = 1_000_000
const READ_CHUNK_BYTES = 64 * 1024

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Refuse a path before the permission card appears. The lexical check is fast;
 * the real-path check is what stops a symlink from laundering an outside target.
 */
export async function pathError(
  input: Record<string, unknown>,
  context: Pick<ToolContext, 'cwd'>,
  options: { allowMissing?: boolean } = {},
): Promise<string | null> {
  try {
    await resolveRealWithin(context.cwd, String(input['path'] ?? ''), options)
    return null
  } catch (error) {
    return messageOf(error)
  }
}

export function writePathError(
  input: Record<string, unknown>,
  context: Pick<ToolContext, 'cwd'>,
): Promise<string | null> {
  return pathError(input, context, { allowMissing: true })
}

export async function readPathError(
  input: Record<string, unknown>,
  context: Pick<ToolContext, 'cwd'>,
): Promise<string | null> {
  const invalid = await pathError(input, context)
  if (invalid) return invalid
  try {
    const target = await resolveRealWithin(context.cwd, String(input['path'] ?? ''))
    const stat = await fs.lstat(target)
    return stat.isFile() ? null : `${String(input['path'] ?? '')} is not a regular file.`
  } catch (error) {
    return messageOf(error)
  }
}

export type BoundedRead = { ok: true; content: string } | { ok: false; error: string }

interface OpenOptions {
  /** Re-check containment at open time, after a possible directory swap. */
  root?: string
  /** Memory wants to skip a symlinked instruction file, not resolve it. */
  rejectSymlink?: boolean
}

/**
 * Open a regular file through a descriptor and pin its identity.
 *
 * The real path is resolved again here, after the caller's fast containment
 * check. If a parent directory was swapped for a symlink in between, the new
 * real path escapes the root and is refused. If the swap happens after this
 * resolve, the stat/open identity check catches a different inode. O_NOFOLLOW
 * refuses a leaf swapped for a symlink, and O_NONBLOCK keeps a FIFO from
 * blocking the open. Callers own the returned handle.
 */
export async function openRegularFile(
  path: string,
  label: string,
  options: OpenOptions = {},
): Promise<FileHandle> {
  if (options.rejectSymlink) {
    const link = await fs.lstat(path)
    if (link.isSymbolicLink()) {
      throw new Error(`Refusing to follow a symbolic link: ${label}`)
    }
  }

  const real = await fs.realpath(path)
  if (options.root) {
    const root = await fs.realpath(options.root)
    if (!isWithin(root, real)) {
      throw new Error(`Path is outside the project: ${label}`)
    }
  }

  // Capture identity immediately before the open. A parent swap after this
  // point makes the same path string resolve somewhere else.
  const before = await fs.stat(real)
  if (!before.isFile()) throw new Error(`${label} is not a regular file.`)

  let handle: FileHandle
  try {
    handle = await fs.open(
      real,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') {
      throw new Error(`Refusing to follow a symbolic link: ${label}`)
    }
    throw error
  }

  try {
    const after = await handle.stat()
    if (!after.isFile()) throw new Error(`${label} is not a regular file.`)
    if (after.dev !== before.dev || after.ino !== before.ino) {
      throw new Error(`Path changed while opening: ${label}`)
    }
    return handle
  } catch (error) {
    await handle.close().catch(() => {})
    throw error
  }
}

/**
 * Read a regular file through a descriptor with a bound on size and memory.
 * The read loop bounds a file that grows after the initial stat.
 */
export async function readRegularFile(
  path: string,
  label: string,
  options: { maxBytes?: number; root?: string; rejectSymlink?: boolean } = {},
): Promise<BoundedRead> {
  const maxBytes = options.maxBytes ?? MAX_READ_BYTES

  let handle: FileHandle
  try {
    handle = await openRegularFile(path, label, {
      root: options.root,
      rejectSymlink: options.rejectSymlink,
    })
  } catch (error) {
    return { ok: false, error: messageOf(error) }
  }

  try {
    const stat = await handle.stat()
    if (!stat.isFile()) return { ok: false, error: `${label} is not a regular file.` }
    if (stat.size > maxBytes) {
      return { ok: false, error: `File is ${Math.round(stat.size / 1024)}KB; read a range instead.` }
    }

    const chunks: Buffer[] = []
    let total = 0
    for (;;) {
      const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES)
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null)
      if (bytesRead === 0) break
      total += bytesRead
      if (total > maxBytes) {
        return { ok: false, error: `File grew past ${Math.round(maxBytes / 1024)}KB while reading.` }
      }
      chunks.push(chunk.subarray(0, bytesRead))
    }
    return { ok: true, content: Buffer.concat(chunks).toString('utf8') }
  } finally {
    await handle.close()
  }
}

/**
 * Write through a descriptor without following a leaf symlink or a swapped
 * parent directory. The parent is resolved again here and re-checked against
 * the root; the parent inode must also be unchanged across the open.
 *
 * A newly created file is opened with O_EXCL after the first lstat, so a file
 * that appears in the meantime is not silently truncated.
 */
export async function writeFileNoFollow(
  path: string,
  content: string,
  label: string,
  root?: string,
): Promise<void> {
  const parentPath = dirname(path)
  const parentReal = await fs.realpath(parentPath)
  const target = join(parentReal, basename(path))

  if (root) {
    const rootReal = await fs.realpath(root)
    if (!isWithin(rootReal, target)) {
      throw new Error(`Path is outside the project: ${label}`)
    }
  }

  const parentBefore = await fs.lstat(parentReal)
  if (!parentBefore.isDirectory()) {
    throw new Error(`Parent is not a directory: ${label}`)
  }

  let before
  try {
    before = await fs.lstat(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  if (before?.isSymbolicLink()) {
    throw new Error(`Refusing to write through a symbolic link: ${label}`)
  }
  if (before && !before.isFile()) {
    throw new Error(`Refusing to write to a non-regular file: ${label}`)
  }

  let handle: FileHandle
  try {
    handle = await fs.open(
      target,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK |
        (before ? 0 : constants.O_EXCL),
      0o666,
    )
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ELOOP') {
      throw new Error(`Refusing to write through a symbolic link: ${label}`)
    }
    if (code === 'ENXIO') {
      throw new Error(`Refusing to write to a FIFO: ${label}`)
    }
    if (code === 'EEXIST') {
      // The file appeared after the lstat. Fail instead of overwriting an
      // inode that was never checked.
      throw new Error(`Path changed while opening: ${label}`)
    }
    throw error
  }

  try {
    const after = await handle.stat()
    if (!after.isFile()) {
      throw new Error(`Refusing to write to a non-regular file: ${label}`)
    }
    if (before && (after.dev !== before.dev || after.ino !== before.ino)) {
      throw new Error(`Path changed while opening: ${label}`)
    }

    const parentAfter = await fs.lstat(parentReal)
    if (
      parentAfter.isSymbolicLink() ||
      !parentAfter.isDirectory() ||
      parentAfter.dev !== parentBefore.dev ||
      parentAfter.ino !== parentBefore.ino
    ) {
      throw new Error(`Parent directory changed while opening: ${label}`)
    }

    await handle.truncate(0)
    await handle.writeFile(content, 'utf8')
  } finally {
    await handle.close()
  }
}
