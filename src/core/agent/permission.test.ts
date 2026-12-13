import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { PermissionBroker } from './permission.ts'
import type { PermissionRequest } from './permission.ts'

const request: PermissionRequest = {
  id: 'p1',
  tool: 'Bash',
  summary: '$ echo ok',
  risk: 'high',
}

describe('PermissionBroker', () => {
  it('remembers allow_run only for the broker instance', async () => {
    let asked = 0
    const first = new PermissionBroker('default', async () => {
      asked++
      return 'allow_run'
    })

    assert.equal(first.requiresApproval(request), true)
    assert.equal(await first.check(request), true)
    assert.equal(asked, 1)
    // The same run continues without another card.
    assert.equal(first.requiresApproval(request), false)

    // A new run gets a new broker, so the approval does not leak forward.
    const second = new PermissionBroker('default', async () => {
      asked++
      return 'deny'
    })
    assert.equal(second.requiresApproval(request), true)
    assert.equal(await second.check(request), false)
    assert.equal(asked, 2)
  })

  it('does not remember allow_once', async () => {
    const broker = new PermissionBroker('default', async () => 'allow_once')
    assert.equal(await broker.check(request), true)
    assert.equal(broker.requiresApproval(request), true)
  })
})
