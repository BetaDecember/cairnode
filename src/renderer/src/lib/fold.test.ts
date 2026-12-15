/// <reference types="node" />
import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentEvent } from '@core/types'
import type { Block } from './transcript.ts'
import { beginTurn, emptyFold, reduce, resolvePermission, type Fold } from './fold.ts'

function permissionBlock(fold: Fold): Block | undefined {
  for (const item of fold.items) {
    if (item.kind !== 'assistant') continue
    const block = item.blocks.find((candidate) => candidate.type === 'permission')
    if (block) return block
  }
  return undefined
}

function prompt(): Fold {
  return reduce(beginTurn(emptyFold(), 'run it'), {
    type: 'permission_request',
    id: 'p1',
    tool: 'Bash',
    summary: '$ rm -rf build',
    risk: 'medium',
  } satisfies AgentEvent)
}

const done: AgentEvent = { type: 'done', stopReason: 'cancelled' }

test('a pending permission card is closed when the run ends', () => {
  const block = permissionBlock(reduce(prompt(), done))
  assert.equal(block?.type, 'permission')
  assert.equal(block?.type === 'permission' ? block.resolved : undefined, 'denied')
})

test('an answered permission card keeps its own decision', () => {
  const allowed = resolvePermission(prompt(), 'p1', 'allowed')
  const block = permissionBlock(reduce(allowed, done))
  assert.equal(block?.type === 'permission' ? block.resolved : undefined, 'allowed')
})

test('a fold with no permission card is unchanged', () => {
  const fold = beginTurn(emptyFold(), 'hello')
  const after = reduce(fold, done)
  assert.equal(after.items.length, fold.items.length)
  assert.equal(permissionBlock(after), undefined)
})
