import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { escapeBidiControls } from '../display.ts'
import {
  messageOf,
  pathError,
  readPathError,
  readRegularFile,
  writeFileNoFollow,
  writePathError,
} from './fs-safe.ts'
import { runGrepWorker } from './grep-worker.ts'
import { displayPath, globPatternError, isWithin, resolveRealWithin, resolveWithin } from './paths.ts'
import { failure, truncate } from './types.ts'
import type { Tool, ToolResult } from './types.ts'

const MAX_GREP_FILES = 2_000
const MAX_GREP_FILE_BYTES = 400_000
const MAX_GREP_RESULTS = 200
/** Bound the walk even when many entries fail the real-path check. */
const MAX_GLOB_VISITS = 20_000
/** Bound the command so a model cannot freeze the approval card or the shell. */
const MAX_BASH_COMMAND_CHARS = 64_000
/** The card cannot review a novel-sized write; the same bound protects memory. */
const MAX_WRITE_CHARS = 1_000_000
/** Enough content for a useful approval preview without a huge DOM node. */
const MAX_PREVIEW_CHARS = 12_000

function previewForCard(text: string): string {
  if (text.length <= MAX_PREVIEW_CHARS) return text
  return `${text.slice(0, MAX_PREVIEW_CHARS)}\n… ${text.length - MAX_PREVIEW_CHARS} more characters not shown …`
}

function inputSizeError(input: Record<string, unknown>): string | null {
  for (const key of ['content', 'new_string']) {
    const value = input[key]
    if (typeof value === 'string' && value.length > MAX_WRITE_CHARS) {
      return `${key} is ${value.length} characters; the limit is ${MAX_WRITE_CHARS}. Split the write into smaller edits.`
    }
  }
  return null
}

/* -------------------------------------------------------------------- Read */

const read: Tool = {
  name: 'Read',
  description: 'Read a text file. Returns numbered lines.',
  risk: 'low',
  summarize(input) {
    const offset = Number(input['offset'] ?? 0)
    const limit = input['limit']
    const range = offset > 0 || limit != null ? ` @${offset}+${limit ?? '…'}` : ''
    return `${String(input['path'] ?? '?')}${range}`
  },
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Project-relative path' },
      offset: { type: 'number', description: 'First line, 0-based' },
      limit: { type: 'number', description: 'Number of lines, default 2000' },
    },
    required: ['path'],
  },
  validate: readPathError,
  async execute(input, context): Promise<ToolResult> {
    const label = String(input['path'])
    let path: string
    try {
      path = await resolveRealWithin(context.cwd, label)
    } catch (error) {
      return failure(messageOf(error))
    }

    const read = await readRegularFile(path, label, { root: context.cwd })
    if (!read.ok) return failure(read.error)
    const raw = read.content

    const offset = Math.max(0, Number(input['offset'] ?? 0))
    const limit = Math.min(4000, Number(input['limit'] ?? 2000))
    const lines = raw.split('\n').slice(offset, offset + limit)

    const numbered = lines
      .map((line, index) => `${String(offset + index + 1).padStart(6)}\t${line}`)
      .join('\n')

    return { ok: true, content: truncate(numbered) }
  },
}

/* ------------------------------------------------------------------- Write */

const write: Tool = {
  name: 'Write',
  description: 'Create or overwrite a file with the given content.',
  risk: 'medium',
  validate: async (input, context) => {
    const invalid = await writePathError(input, context)
    return invalid ?? inputSizeError(input)
  },
  summarize(input) {
    const content = String(input['content'] ?? '')
    return `${String(input['path'] ?? '?')} (${content.split('\n').length} lines)`
  },
  permissionDetail(input) {
    const content = String(input['content'] ?? '')
    return `${String(input['path'] ?? '?')}\n\n${previewForCard(escapeBidiControls(content))}`
  },
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      content: { type: 'string' },
    },
    required: ['path', 'content'],
  },
  async execute(input, context): Promise<ToolResult> {
    const label = String(input['path'])
    let path: string
    try {
      path = await resolveRealWithin(context.cwd, label, { allowMissing: true })
    } catch (error) {
      return failure(messageOf(error))
    }

    const content = String(input['content'] ?? '')
    const sizeError = inputSizeError(input)
    if (sizeError) return failure(sizeError)
    await fs.mkdir(dirname(path), { recursive: true })
    await writeFileNoFollow(path, content, label, context.cwd)
    const shown = displayPath(context.cwd, resolveWithin(context.cwd, label))

    const lines = content.split('\n')
    return {
      ok: true,
      content: `Wrote ${lines.length} lines to ${shown}.`,
      diff: {
        path: shown,
        added: lines.length,
        removed: 0,
        lines: lines.map((line) => `+${line}`),
      },
    }
  },
}

/* -------------------------------------------------------------------- Edit */

const edit: Tool = {
  name: 'Edit',
  description: 'Replace an exact string in a file. old_string must match exactly once.',
  risk: 'medium',
  validate: async (input, context) => {
    const invalid = await pathError(input, context)
    return invalid ?? inputSizeError(input)
  },
  summarize(input) {
    return String(input['path'] ?? '?')
  },
  permissionDetail(input) {
    const oldText = escapeBidiControls(String(input['old_string'] ?? ''))
    const newText = escapeBidiControls(String(input['new_string'] ?? ''))
    return `${String(input['path'] ?? '?')}\n\n--- remove ---\n${previewForCard(oldText)}\n\n--- add ---\n${previewForCard(newText)}`
  },
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      old_string: { type: 'string' },
      new_string: { type: 'string' },
      replace_all: { type: 'boolean' },
    },
    required: ['path', 'old_string', 'new_string'],
  },
  async execute(input, context): Promise<ToolResult> {
    const label = String(input['path'])
    let path: string
    try {
      path = await resolveRealWithin(context.cwd, label)
    } catch (error) {
      return failure(messageOf(error))
    }

    const oldString = String(input['old_string'] ?? '')
    const newString = String(input['new_string'] ?? '')
    const replaceAll = input['replace_all'] === true

    if (!oldString) return failure('old_string is empty.')
    const sizeError = inputSizeError(input)
    if (sizeError) return failure(sizeError)

    const read = await readRegularFile(path, label, { root: context.cwd })
    if (!read.ok) return failure(read.error)
    const before = read.content
    const occurrences = before.split(oldString).length - 1

    if (occurrences === 0) {
      return failure(
        `No exact match for old_string in ${label}. Read the file and copy the text exactly, including indentation.`,
      )
    }
    if (occurrences > 1 && !replaceAll) {
      return failure(
        `old_string appears ${occurrences} times. Include more surrounding lines to make it unique, or set replace_all.`,
      )
    }

    const after = replaceAll
      ? before.split(oldString).join(newString)
      : before.replace(oldString, newString)

    await writeFileNoFollow(path, after, label, context.cwd)
    const shown = displayPath(context.cwd, resolveWithin(context.cwd, label))

    return {
      ok: true,
      content: `Edited ${shown}.`,
      diff: {
        path: shown,
        added: newString.split('\n').length,
        removed: oldString.split('\n').length,
        lines: [
          ...oldString.split('\n').map((line) => `-${line}`),
          ...newString.split('\n').map((line) => `+${line}`),
        ],
      },
    }
  },
}

/* -------------------------------------------------------------------- Bash */

const bash: Tool = {
  name: 'Bash',
  description: 'Run a shell command in the project root. Returns combined stdout and stderr.',
  risk: 'high',
  summarize(input) {
    const command = String(input['command'] ?? '')
    return `$ ${escapeBidiControls(command.slice(0, 160))}`
  },
  permissionDetail(input) {
    // Show the whole command. A truncated card that executes the full command
    // is a display-integrity hole: the approval must cover every byte.
    return escapeBidiControls(String(input['command'] ?? ''))
  },
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string' },
      timeout_ms: { type: 'number', description: 'Default 120000' },
    },
    required: ['command'],
  },
  async execute(input, context): Promise<ToolResult> {
    const command = String(input['command'] ?? '').trim()
    if (!command) return failure('command is empty.')
    // A queued call can reach execute after the user pressed Stop. Never spawn
    // a shell for an already-cancelled run.
    if (context.signal?.aborted) return failure('Cancelled.')
    if (command.length > MAX_BASH_COMMAND_CHARS) {
      return failure(
        `Command is ${command.length} characters; the limit is ${MAX_BASH_COMMAND_CHARS}. Split it into smaller commands.`,
      )
    }
    const timeoutMs = Math.min(600_000, Number(input['timeout_ms'] ?? 120_000))

    return await new Promise<ToolResult>((resolveResult) => {
      const child = spawn(command, {
        cwd: context.cwd,
        shell: true,
        detached: true,
        env: { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat' },
      })

      let output = ''
      let settled = false

      const finish = (result: ToolResult) => {
        if (settled) return
        settled = true
        resolveResult(result)
      }

      const killGroup = () => {
        if (child.pid) {
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch {
            child.kill('SIGKILL')
          }
        }
      }

      const timer = setTimeout(() => {
        killGroup()
        finish({
          ok: false,
          content: truncate(`${output}\nCommand timed out after ${timeoutMs}ms.`),
        })
      }, timeoutMs)

      const onAbort = () => {
        clearTimeout(timer)
        killGroup()
        finish({ ok: false, content: 'Cancelled.' })
      }
      context.signal?.addEventListener('abort', onAbort, { once: true })
      // Close the window between the pre-check and installing the listener.
      if (context.signal?.aborted) onAbort()

      const collect = (chunk: Buffer) => {
        const text = chunk.toString()
        output += text
        // Bound memory on runaway output.
        if (output.length > 400_000) output = output.slice(-200_000)
        context.onProgress?.(text)
      }

      child.stdout?.on('data', collect)
      child.stderr?.on('data', collect)

      child.on('error', (error) => {
        clearTimeout(timer)
        context.signal?.removeEventListener('abort', onAbort)
        finish(failure(`Failed to start: ${error.message}`))
      })

      child.on('close', (code) => {
        clearTimeout(timer)
        context.signal?.removeEventListener('abort', onAbort)
        const body = output.trim() || '(no output)'
        finish({
          ok: code === 0,
          content: truncate(
            code === 0 ? body : `${body}\n\nExit code ${code}.`,
            { headLines: 150, tailLines: 60 },
          ),
        })
      })
    })
  },
}

/* -------------------------------------------------------------------- Glob */

const glob: Tool = {
  name: 'Glob',
  description: 'List files matching a glob pattern, newest first.',
  risk: 'low',
  summarize(input) {
    return String(input['pattern'] ?? '?')
  },
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'e.g. src/**/*.ts' },
    },
    required: ['pattern'],
  },
  validate(input) {
    return globPatternError(String(input['pattern'] ?? ''))
  },
  async execute(input, context): Promise<ToolResult> {
    const pattern = String(input['pattern'] ?? '').trim()
    if (!pattern) return failure('pattern is empty.')
    const patternError = globPatternError(pattern)
    if (patternError) return failure(patternError)

    const root = await fs.realpath(context.cwd)
    const matches: Array<{ entry: string; path: string }> = []
    let scanned = 0
    for await (const entry of fs.glob(pattern, {
      cwd: context.cwd,
      exclude: ['**/node_modules/**', '**/.git/**', '**/out/**', '**/dist/**'],
    })) {
      if (scanned++ >= MAX_GLOB_VISITS) break
      // A symlink inside the project can still point outside it. Node's glob
      // follows directory links, so resolve every match and drop both outside
      // targets and paths reached through any symlink. A link that points back
      // inside is still a different path than the user reviewed; skipping it
      // also avoids duplicate listings and link cycles.
      try {
        const lexical = join(root, entry)
        const target = await fs.realpath(lexical)
        if (target !== lexical || !isWithin(root, target)) continue
        matches.push({ entry, path: target })
      } catch {
        continue
      }
      if (matches.length >= 500) break
    }

    if (matches.length === 0) return { ok: true, content: `No files match ${pattern}.` }

    const withStats = await Promise.all(
      matches.map(async (match) => {
        try {
          const stat = await fs.stat(match.path)
          return { entry: match.entry, mtime: stat.mtimeMs }
        } catch {
          return { entry: match.entry, mtime: 0 }
        }
      }),
    )
    withStats.sort((a, b) => b.mtime - a.mtime)

    return { ok: true, content: truncate(withStats.map((item) => item.entry).join('\n')) }
  },
}

/* -------------------------------------------------------------------- Grep */

const grep: Tool = {
  name: 'Grep',
  description: 'Search file contents with a JavaScript regular expression.',
  risk: 'low',
  summarize(input) {
    const glob = input['glob']
    return glob ? `${String(input['pattern'] ?? '?')} in ${String(glob)}` : String(input['pattern'] ?? '?')
  },
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string' },
      glob: { type: 'string', description: 'File filter, default **/*' },
      case_sensitive: { type: 'boolean' },
    },
    required: ['pattern'],
  },
  validate(input) {
    return globPatternError(String(input['glob'] ?? '**/*'))
  },
  async execute(input, context): Promise<ToolResult> {
    const pattern = String(input['pattern'] ?? '')
    if (!pattern) return failure('pattern is empty.')
    const fileGlob = String(input['glob'] ?? '**/*')
    const globError = globPatternError(fileGlob)
    if (globError) return failure(globError)
    const flags = input['case_sensitive'] === true ? '' : 'i'

    try {
      new RegExp(pattern, flags)
    } catch (error) {
      return failure(`Invalid regular expression: ${messageOf(error)}`)
    }

    const root = await fs.realpath(context.cwd)
    const files: string[] = []
    let scanned = 0

    for await (const entry of fs.glob(fileGlob, {
      cwd: context.cwd,
      exclude: ['**/node_modules/**', '**/.git/**', '**/out/**', '**/dist/**'],
    })) {
      if (scanned++ >= MAX_GREP_FILES) break
      try {
        const lexical = join(root, entry)
        const target = await fs.realpath(lexical)
        // Skip every symlink-reached path, not only outside targets.
        if (target !== lexical || !isWithin(root, target)) continue
        const stat = await fs.lstat(target)
        if (!stat.isFile() || stat.size > MAX_GREP_FILE_BYTES) continue
        files.push(target)
      } catch {
        // Dropped entries cannot be searched safely.
      }
    }

    if (files.length === 0) return { ok: true, content: `No matches for ${pattern}.` }

    const outcome = await runGrepWorker({
      pattern,
      flags,
      files,
      root,
      maxResults: MAX_GREP_RESULTS,
      maxFileBytes: MAX_GREP_FILE_BYTES,
    })
    if (!outcome.ok) return failure(outcome.message)
    if (outcome.matches.length === 0) return { ok: true, content: `No matches for ${pattern}.` }

    const lines = outcome.matches.map((match) => `${match.file}:${match.line}: ${match.text}`)
    return { ok: true, content: truncate(lines.join('\n')) }
  },
}

/* --------------------------------------------------------------- TodoWrite */

export interface TodoInput {
  items: Array<{ text: string; status: 'pending' | 'in_progress' | 'done' }>
}

const todoWrite: Tool = {
  name: 'TodoWrite',
  description: 'Record the task plan. Call when starting or finishing a step.',
  risk: 'low',
  summarize(input) {
    const count = Array.isArray(input['items']) ? input['items'].length : 0
    return `${count} item${count === 1 ? '' : 's'}`
  },
  parameters: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'done'] },
          },
          required: ['text', 'status'],
        },
      },
    },
    required: ['items'],
  },
  async execute(input): Promise<ToolResult> {
    const items = Array.isArray(input['items']) ? input['items'] : []
    return { ok: true, content: `Plan updated (${items.length} items).` }
  },
}

export const builtinTools: Tool[] = [read, write, edit, bash, glob, grep, todoWrite]

export function toolByName(name: string): Tool | undefined {
  return builtinTools.find((tool) => tool.name === name)
}
