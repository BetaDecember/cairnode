import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  DIAGNOSTICS_LIMIT,
  DiagnosticsLog,
  buildDiagnosticsReport,
  redactPath,
  redactText,
  redactUrl,
} from './diagnostics.ts'
import type { Settings } from './settings.ts'

const HOME = '/Users/dev'

describe('redactUrl', () => {
  it('keeps the origin and path but drops credentials, query, and fragment', () => {
    assert.equal(
      redactUrl('https://user:secret@example.com:8443/v1?api_key=abc#top'),
      'https://example.com:8443/v1',
    )
  })

  it('leaves a local endpoint alone', () => {
    assert.equal(redactUrl('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1')
  })

  it('does not throw on a malformed value', () => {
    assert.equal(redactUrl('not a url'), 'not a url')
  })
})

describe('redactText', () => {
  it('replaces the home directory', () => {
    assert.equal(redactText(`failed in ${HOME}/project/a.ts`, HOME), 'failed in ~/project/a.ts')
  })

  it('strips tokens and URL secrets embedded in an error', () => {
    const text =
      'POST https://user:pw@example.com/v1/chat?key=abc failed: Bearer abcdef123456 sk-live_1234567890'
    assert.equal(
      redactText(text, HOME),
      'POST https://example.com/v1/chat failed: Bearer [redacted] sk-[redacted]',
    )
  })

  it('does nothing when there is nothing to redact', () => {
    assert.equal(redactText('fetch failed', HOME), 'fetch failed')
  })

  it('redacts NVIDIA NIM and NVCF keys by prefix', () => {
    assert.equal(
      redactText('key nvapi-AUDIT-TEST-KEY and nvcf-abcdef123456 failed', HOME),
      'key nv-[redacted] and nv-[redacted] failed',
    )
  })

  it('redacts authorization headers and api-key fields', () => {
    assert.equal(
      redactText('Authorization: Basic dXNlcjpwYXNz x-api-key=abcdef123456', HOME),
      'Authorization: [redacted] x-api-key=[redacted]',
    )
  })

  it('redacts quoted JSON fields and quoted authorization values', () => {
    const text =
      '{"api_key": "abcdef123456", "Authorization": "Bearer abcdef123456"}'
    const redacted = redactText(text, HOME)

    assert.doesNotMatch(redacted, /abcdef123456/)
    assert.match(redacted, /"api_key": \[redacted\]/)
    assert.match(redacted, /"Authorization": \[redacted\]/)
  })

  it('redacts an exact secret even without a known prefix', () => {
    assert.equal(
      redactText('upstream rejected custom-Key-123456', HOME, ['custom-Key-123456']),
      'upstream rejected [redacted]',
    )
  })
})

describe('redactPath', () => {
  it('turns home into a tilde path', () => {
    assert.equal(redactPath(`${HOME}/Desktop/Client/Project`, HOME), '~/Desktop/Client/Project')
  })

  it('keeps two trailing segments for paths outside home', () => {
    assert.equal(redactPath('/Volumes/Work/Client/Project', HOME), '…/Client/Project')
  })

  it('handles the home directory itself', () => {
    assert.equal(redactPath(HOME, HOME), '~')
  })

  it('matches home case-insensitively and across the macOS /private alias', () => {
    assert.equal(redactPath('/Users/Dev/Desktop/Project', HOME), '~/Desktop/Project')
    assert.equal(redactPath('/private/Users/dev/Desktop/Project', HOME), '~/Desktop/Project')
    assert.equal(redactPath('/private/Users/dev', HOME), '~')
  })
})

describe('DiagnosticsLog', () => {
  it('keeps the newest entries within the bound', () => {
    const log = new DiagnosticsLog()
    for (let index = 0; index < DIAGNOSTICS_LIMIT + 5; index++) {
      log.record({ kind: 'done', stopReason: `stop-${index}` })
    }

    const entries = log.snapshot()
    assert.equal(entries.length, DIAGNOSTICS_LIMIT)
    assert.equal(entries[0]?.stopReason, 'stop-5')
    assert.equal(entries.at(-1)?.stopReason, `stop-${DIAGNOSTICS_LIMIT + 4}`)
  })

  it('truncates long details and returns copies', () => {
    const log = new DiagnosticsLog()
    log.record({ kind: 'error', detail: 'x'.repeat(3_000) })
    const first = log.snapshot()
    assert.equal(first[0]?.detail?.length, 2_001)
    if (first[0]) first[0].detail = 'mutated'

    assert.notEqual(log.snapshot()[0]?.detail, 'mutated')
  })
})

describe('buildDiagnosticsReport', () => {
  const settings: Settings = {
    ollama: { baseUrl: 'http://127.0.0.1:11434', numCtx: 8_192 },
    openai: {
      enabled: true,
      baseUrl: 'https://user:pw@api.example.com/v1?token=x',
      models: ['model-a'],
      numCtx: 16_384,
      apiKeySet: true,
      apiKeyOrigin: 'https://api.example.com',
    },
  }

  it('redacts configuration, paths, and event details', () => {
    const report = buildDiagnosticsReport({
      generatedAt: '2026-01-01T00:00:00.000Z',
      app: { version: '0.1.0', isDev: true, electron: '45', node: '24', chrome: '140' },
      machine: {
        platform: 'darwin',
        arch: 'x64',
        osType: 'Darwin',
        osRelease: '25.0.0',
        osVersion: 'macOS 26',
      },
      home: HOME,
      userData: `${HOME}/Library/Application Support/Cairnode`,
      settings,
      encryptionAvailable: true,
      sessions: [
        {
          id: 'abc123',
          cwd: `${HOME}/Desktop/Client`,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:05:00.000Z',
          resumable: true,
          running: false,
          compacting: false,
          messages: { user: 2, assistant: 1, tool: 1 },
          compactions: 0,
        },
      ],
      events: [
        {
          at: '2026-01-01T00:04:00.000Z',
          kind: 'error',
          sessionId: 'abc123',
          errorClass: 'network',
          retryable: true,
          detail: `GET https://user:pw@api.example.com/v1?key=x failed in ${HOME}/Desktop/Client`,
        },
      ],
    })

    assert.equal(report.format, 'cairnode-diagnostics')
    assert.equal(report.userData, '~/Library/Application Support/Cairnode')
    assert.equal(report.settings.openai.baseUrl, 'https://api.example.com/v1')
    assert.equal(report.settings.openai.apiKeySet, true)
    assert.equal(report.sessions.count, 1)
    assert.equal(report.sessions.items[0]?.cwd, '~/Desktop/Client')
    assert.deepEqual(report.sessions.items[0]?.messages, { user: 2, assistant: 1, tool: 1 })
    assert.equal(
      report.events[0]?.detail,
      'GET https://api.example.com/v1 failed in ~/Desktop/Client',
    )
    assert.match(report.note, /does not contain your prompts/)
    assert.match(report.note, /configured provider API key is removed/)
  })

  it('removes the configured key by value from event details', () => {
    const report = buildDiagnosticsReport({
      generatedAt: '2026-01-01T00:00:00.000Z',
      app: { version: '0.1.0', isDev: false, electron: '45', node: '24', chrome: '140' },
      machine: {
        platform: 'darwin',
        arch: 'arm64',
        osType: 'Darwin',
        osRelease: '25.0.0',
        osVersion: 'macOS 26',
      },
      home: HOME,
      userData: `${HOME}/Library/Application Support/Cairnode`,
      settings,
      encryptionAvailable: true,
      secrets: ['custom-Key-123456'],
      sessions: [],
      events: [
        {
          at: '2026-01-01T00:04:00.000Z',
          kind: 'error',
          detail: 'upstream rejected custom-Key-123456',
        },
      ],
    })

    assert.equal(report.events[0]?.detail, 'upstream rejected [redacted]')
  })

  it('redacts secrets pasted into model ids', () => {
    const report = buildDiagnosticsReport({
      generatedAt: '2026-01-01T00:00:00.000Z',
      app: { version: '0.1.0', isDev: false, electron: '45', node: '24', chrome: '140' },
      machine: {
        platform: 'darwin',
        arch: 'arm64',
        osType: 'Darwin',
        osRelease: '25.0.0',
        osVersion: 'macOS 26',
      },
      home: HOME,
      userData: `${HOME}/Library/Application Support/Cairnode`,
      settings: {
        ...settings,
        openai: { ...settings.openai, models: ['model-a', 'sk-live_1234567890'] },
      },
      encryptionAvailable: true,
      sessions: [],
      events: [],
    })

    assert.deepEqual(report.settings.openai.models, ['model-a', 'sk-[redacted]'])
  })
})
