import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runGrepWorker } from './grep-worker.ts'

describe('grep worker', () => {
  it('does not follow a symlink leaf swapped in after validation', async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'cairnode-grep-worker-'))

    try {
      const outside = path.join(base, 'outside.txt')
      await fs.writeFile(outside, 'AUDIT-OUTSIDE-SECRET-c41f9a2d7e60\n', 'utf8')

      const project = path.join(base, 'project')
      await fs.mkdir(project)
      const link = path.join(project, 'victim.txt')
      await fs.symlink(outside, link)

      const outcome = await runGrepWorker({
        pattern: 'AUDIT-OUTSIDE-SECRET',
        flags: '',
        // This is the shape main passes after realpath/lstat: a string path.
        files: [link],
        root: project,
        maxResults: 10,
        maxFileBytes: 400_000,
      })

      assert.equal(outcome.ok, true)
      if (outcome.ok) assert.deepEqual(outcome.matches, [])
    } finally {
      await fs.rm(base, { recursive: true, force: true })
    }
  })
})
