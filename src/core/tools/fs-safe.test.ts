import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { readRegularFile, writeFileNoFollow } from './fs-safe.ts'
import { resolveRealWithin } from './paths.ts'

/**
 * These fixtures simulate the window the tools cannot close with a path check
 * alone: the caller resolved a path, then a directory or leaf was replaced.
 */
describe('descriptor-relative file opens', () => {
  it('refuses a read after the parent directory is swapped', async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'cairnode-fs-safe-'))
    try {
      const project = path.join(base, 'project')
      const outside = path.join(base, 'outside')
      await fs.mkdir(path.join(project, 'dir'), { recursive: true })
      await fs.mkdir(outside)
      await fs.writeFile(path.join(project, 'dir', 'file.txt'), 'INSIDE\n')
      await fs.writeFile(path.join(outside, 'file.txt'), 'OUTSIDE-SECRET\n')

      const root = await fs.realpath(project)
      const outsideReal = await fs.realpath(outside)
      const resolved = await resolveRealWithin(root, 'dir/file.txt')

      await fs.rename(path.join(root, 'dir'), path.join(root, 'dir-real'))
      await fs.symlink(outsideReal, path.join(root, 'dir'))

      const result = await readRegularFile(resolved, 'dir/file.txt', { root })
      assert.equal(result.ok, false)
      if (result.ok) assert.fail('the outside target was read')
      assert.doesNotMatch(result.error, /OUTSIDE-SECRET/)
    } finally {
      await fs.rm(base, { recursive: true, force: true })
    }
  })

  it('refuses a leaf swapped for a symlink after resolution', async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'cairnode-fs-safe-'))
    try {
      const project = path.join(base, 'project')
      const outside = path.join(base, 'outside')
      await fs.mkdir(project)
      await fs.mkdir(outside)
      await fs.writeFile(path.join(project, 'file.txt'), 'INSIDE\n')
      await fs.writeFile(path.join(outside, 'file.txt'), 'OUTSIDE-SECRET\n')

      const root = await fs.realpath(project)
      const outsideReal = await fs.realpath(outside)
      const resolved = await resolveRealWithin(root, 'file.txt')

      await fs.rename(path.join(root, 'file.txt'), path.join(root, 'file-real.txt'))
      await fs.symlink(path.join(outsideReal, 'file.txt'), path.join(root, 'file.txt'))

      const result = await readRegularFile(resolved, 'file.txt', { root })
      assert.equal(result.ok, false)
      if (result.ok) assert.fail('the outside target was read')
      assert.doesNotMatch(result.error, /OUTSIDE-SECRET/)
    } finally {
      await fs.rm(base, { recursive: true, force: true })
    }
  })

  it('refuses a write after the parent directory is swapped', async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'cairnode-fs-safe-'))
    try {
      const project = path.join(base, 'project')
      const outside = path.join(base, 'outside')
      await fs.mkdir(path.join(project, 'dir'), { recursive: true })
      await fs.mkdir(outside)

      const root = await fs.realpath(project)
      const outsideReal = await fs.realpath(outside)
      const resolved = await resolveRealWithin(root, 'dir/new.txt', { allowMissing: true })

      await fs.rename(path.join(root, 'dir'), path.join(root, 'dir-real'))
      await fs.symlink(outsideReal, path.join(root, 'dir'))

      await assert.rejects(
        () => writeFileNoFollow(resolved, 'PWNED\n', 'dir/new.txt', root),
        /outside the project/,
      )
      await assert.rejects(fs.stat(path.join(outsideReal, 'new.txt')))
    } finally {
      await fs.rm(base, { recursive: true, force: true })
    }
  })

  it('refuses a write when the leaf becomes a symlink', async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'cairnode-fs-safe-'))
    try {
      const project = path.join(base, 'project')
      const outside = path.join(base, 'outside')
      await fs.mkdir(project)
      await fs.mkdir(outside)
      await fs.writeFile(path.join(outside, 'target.txt'), 'ORIGINAL\n')
      await fs.writeFile(path.join(project, 'file.txt'), 'inside\n')

      const root = await fs.realpath(project)
      const resolved = await fs.realpath(path.join(root, 'file.txt'))
      const outsideReal = await fs.realpath(outside)

      await fs.rename(path.join(root, 'file.txt'), path.join(root, 'file-real.txt'))
      await fs.symlink(path.join(outsideReal, 'target.txt'), path.join(root, 'file.txt'))

      await assert.rejects(
        () => writeFileNoFollow(resolved, 'PWNED\n', 'file.txt', root),
        /symbolic link|outside the project/,
      )
      assert.equal(await fs.readFile(path.join(outsideReal, 'target.txt'), 'utf8'), 'ORIGINAL\n')
    } finally {
      await fs.rm(base, { recursive: true, force: true })
    }
  })
})
