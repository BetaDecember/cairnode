import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { OllamaProvider } from './ollama.ts'
import { ProviderError } from './common.ts'
import type { ChatRequest, ProviderEvent } from './types.ts'

/**
 * Recorded-shape fixtures for the native Ollama adapter.
 *
 * `/api/chat` streams newline-delimited JSON rather than SSE. A proxy can cut
 * a line anywhere, close without a trailing newline, or pass through a
 * non-object record, so the parser has to treat all three as protocol input.
 */

interface Call {
  url: string
  init: RequestInit
}

type FakeFetch = typeof fetch & { calls: Call[] }

function fakeFetch(responses: Array<Response | (() => Response)>): FakeFetch {
  const calls: Call[] = []
  const impl = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(input), init: init ?? {} })
    const next = responses.shift()
    if (!next) throw new Error('No scripted response left')
    return typeof next === 'function' ? next() : next
  }
  return Object.assign(impl as typeof fetch, { calls })
}

/** A streaming response whose body is cut into fixed-size pieces. */
function streamResponse(text: string, chunkSize = 7, status = 200): Response {
  const encoder = new TextEncoder()
  const bytes = encoder.encode(text)
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += chunkSize) {
        controller.enqueue(bytes.slice(at, at + chunkSize))
      }
      controller.close()
    },
  })
  return new Response(stream, {
    status,
    headers: { 'content-type': 'application/x-ndjson' },
  })
}

function jsonl(...lines: string[]): string {
  return lines.map((line) => `${line}\n`).join('')
}

async function collect(provider: OllamaProvider, request: ChatRequest): Promise<ProviderEvent[]> {
  const events: ProviderEvent[] = []
  for await (const event of provider.chat(request)) events.push(event)
  return events
}

const base: ChatRequest = {
  model: 'local-model',
  messages: [{ role: 'user', content: 'hi' }],
  tools: [],
  numCtx: 8192,
  think: false,
}

function bodyOf(call: Call): Record<string, unknown> {
  return JSON.parse(String(call.init.body)) as Record<string, unknown>
}

describe('OllamaProvider', () => {
  it('streams thinking, text, tool calls, and usage across fragmented chunks', async () => {
    const raw = jsonl(
      '{"message":{"thinking":"Let me "}}',
      '{"message":{"thinking":"think."}}',
      '{"message":{"content":"Hel"}}',
      '{"message":{"content":"lo"}}',
      '{"message":{"tool_calls":[{"id":"call_a","function":{"name":"Read","arguments":{"path":"src/a.ts"}}},{"function":{"name":"Glob","arguments":"{\\"pattern\\":\\"**/*.ts\\"}"}}]}}',
      '{"done":true,"done_reason":"stop","prompt_eval_count":120,"prompt_eval_cached_count":64,"eval_count":8}',
    )
    const transport = fakeFetch([streamResponse(raw, 3)])
    const events = await collect(
      new OllamaProvider('http://127.0.0.1:11434', transport),
      base,
    )

    assert.deepEqual(events.slice(0, 4), [
      { type: 'thinking', text: 'Let me ' },
      { type: 'thinking', text: 'think.' },
      { type: 'text', text: 'Hel' },
      { type: 'text', text: 'lo' },
    ])

    const calls = events.filter(
      (event): event is Extract<ProviderEvent, { type: 'tool_call' }> =>
        event.type === 'tool_call',
    )
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[0], {
      type: 'tool_call',
      id: 'call_a',
      name: 'Read',
      input: { path: 'src/a.ts' },
    })
    assert.equal(calls[1]?.name, 'Glob')
    assert.deepEqual(calls[1]?.input, { pattern: '**/*.ts' })
    assert.equal(typeof calls[1]?.id, 'string')

    assert.deepEqual(events.slice(-2), [
      { type: 'usage', promptTokens: 120, outputTokens: 8, cachedTokens: 64 },
      { type: 'done', reason: 'stop' },
    ])
  })

  it('reports malformed chunks instead of throwing a raw SyntaxError', async () => {
    const transport = fakeFetch([
      streamResponse('{"message":{"content":"ok"}}\n{nope\n'),
    ])
    const provider = new OllamaProvider('http://127.0.0.1:11434', transport)

    await assert.rejects(
      () => collect(provider, base),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError)
        assert.equal(error.errorClass, 'unknown')
        assert.match(error.message, /Malformed stream chunk/)
        return true
      },
    )
  })

  it('rejects non-object records', async () => {
    const transport = fakeFetch([streamResponse('null\n')])
    const provider = new OllamaProvider('http://127.0.0.1:11434', transport)

    await assert.rejects(
      () => collect(provider, base),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError)
        assert.match(error.message, /Malformed stream chunk/)
        return true
      },
    )
  })

  it('handles a final line with no trailing newline', async () => {
    const transport = fakeFetch([
      streamResponse('{"message":{"content":"tail"}}\n{"done":true}'),
    ])
    const provider = new OllamaProvider('http://127.0.0.1:11434', transport)

    const events = await collect(provider, base)
    assert.deepEqual(events, [
      { type: 'text', text: 'tail' },
      { type: 'usage', promptTokens: 0, outputTokens: 0, cachedTokens: 0 },
      { type: 'done', reason: 'stop' },
    ])
  })

  it('bounds a line that never ends', async () => {
    const transport = fakeFetch([streamResponse('x'.repeat(1_000_001), 1_000_000)])
    const provider = new OllamaProvider('http://127.0.0.1:11434', transport)

    await assert.rejects(
      () => collect(provider, base),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError)
        assert.match(error.message, /size limit/)
        return true
      },
    )
  })

  it('maps history, thinking, tool calls, and options onto the request', async () => {
    const transport = fakeFetch([streamResponse('{"done":true}\n')])
    const provider = new OllamaProvider('http://127.0.0.1:11434/', transport)

    const events = await collect(provider, {
      ...base,
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'Add multiply' },
        {
          role: 'assistant',
          content: '',
          thinking: 'plan',
          toolCalls: [{ id: 'call_a', name: 'Read', input: { path: 'a.ts' } }],
        },
        { role: 'tool', toolName: 'Read', toolCallId: 'call_a', content: 'file body' },
      ],
      tools: [
        {
          name: 'Read',
          description: 'Read a file',
          parameters: { type: 'object', properties: {} },
        },
      ],
    })

    const call = transport.calls[0]
    assert.ok(call)
    assert.equal(call.url, 'http://127.0.0.1:11434/api/chat')
    assert.equal(String(call.init.method), 'POST')

    const body = bodyOf(call)
    assert.equal(body['model'], 'local-model')
    assert.equal(body['stream'], true)
    assert.equal(body['think'], false)
    assert.deepEqual(body['options'], { num_ctx: 8192, temperature: 0.6 })

    const messages = body['messages'] as Array<Record<string, unknown>>
    assert.equal(messages[0]?.['role'], 'system')
    assert.equal(messages[1]?.['content'], 'Add multiply')
    assert.equal(messages[2]?.['thinking'], 'plan')
    const toolCalls = messages[2]?.['tool_calls'] as Array<Record<string, unknown>>
    const fn = toolCalls[0]?.['function'] as Record<string, unknown>
    assert.equal(fn['name'], 'Read')
    assert.deepEqual(fn['arguments'], { path: 'a.ts' })
    assert.equal(messages[3]?.['role'], 'tool')
    assert.equal(messages[3]?.['tool_name'], 'Read')

    const tools = body['tools'] as Array<Record<string, unknown>>
    const tool = tools[0]?.['function'] as Record<string, unknown>
    assert.equal(tool['name'], 'Read')

    assert.deepEqual(events, [
      { type: 'usage', promptTokens: 0, outputTokens: 0, cachedTokens: 0 },
      { type: 'done', reason: 'stop' },
    ])
  })

  it('treats a malformed model list as empty', async () => {
    const transport = fakeFetch([
      new Response(JSON.stringify({ models: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ])
    const provider = new OllamaProvider('http://127.0.0.1:11434', transport)

    assert.deepEqual(await provider.listModels(), [])
  })

  it('falls back to defaults when model details have the wrong shape', async () => {
    const transport = fakeFetch([
      new Response(JSON.stringify({ model_info: null, capabilities: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ])
    const provider = new OllamaProvider('http://127.0.0.1:11434', transport)

    assert.deepEqual(await provider.inspect('llama3'), {
      contextWindow: 8192,
      tools: false,
      thinking: false,
    })
  })

  it('bounds the number of tool calls in one response', async () => {
    const calls = Array.from({ length: 65 }, (_, index) => ({
      id: `call_${index}`,
      function: { name: 'Read', arguments: {} },
    }))
    const transport = fakeFetch([
      streamResponse(jsonl(JSON.stringify({ message: { tool_calls: calls } }))),
    ])
    const provider = new OllamaProvider('http://127.0.0.1:11434', transport)

    await assert.rejects(() => collect(provider, base), /too many tool calls/)
  })
})
