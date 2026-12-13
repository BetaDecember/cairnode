import type { ChatRequest, ModelRef, Provider, ProviderEvent } from './types.ts'
import {
  LIST_TIMEOUT_MS,
  MAX_ERROR_BODY_BYTES,
  ProviderError,
  asRecord,
  asRecordArray,
  classifyStatus,
  normalizeArguments,
  parseRetryAfter,
  readJsonBounded,
  readTextBounded,
} from './common.ts'

/**
 * Ollama native API adapter.
 *
 * Uses `/api/chat` (not the OpenAI-compatible `/v1`) because it exposes
 * `message.thinking`, `prompt_eval_cached_count`, and `eval_count` — all of which
 * the UI depends on.
 */

interface RawToolCall {
  id?: string
  function?: { name?: string; arguments?: unknown }
}

interface RawChunk {
  message?: {
    role?: string
    content?: string
    thinking?: string
    tool_calls?: RawToolCall[]
  }
  done?: boolean
  done_reason?: string
  prompt_eval_count?: number
  prompt_eval_cached_count?: number
  eval_count?: number
  error?: string
}

/** A single JSONL line should never approach this; bounded to avoid growth. */
const MAX_STREAM_LINE_CHARS = 1_000_000
/** A model turn cannot need more than a handful of calls. */
const MAX_TOOL_CALLS = 64

export class OllamaProvider implements Provider {
  readonly id = 'ollama'
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch

  constructor(baseUrl = 'http://127.0.0.1:11434', fetchImpl: typeof fetch = fetch) {
    this.baseUrl = baseUrl.replace(/\/+$/, '')
    this.fetchImpl = fetchImpl
  }

  async listModels(): Promise<ModelRef[]> {
    const response = await this.request('/api/tags', {
      signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
    })
    const data = asRecord(await readJsonBounded(response))
    return asRecordArray(data['models']).map((model) => {
      const id =
        typeof model['name'] === 'string'
          ? model['name']
          : typeof model['model'] === 'string'
            ? model['model']
            : 'unknown'
      return {
        id,
        label: id,
        // Filled in by probeModel; the list endpoint does not report it.
        contextWindow: 8192,
      }
    })
  }

  /** Context window and capabilities for one model. */
  async inspect(model: string): Promise<{ contextWindow: number; tools: boolean; thinking: boolean }> {
    const response = await this.request('/api/show', {
      method: 'POST',
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
    })
    const data = asRecord(await readJsonBounded(response))

    let contextWindow = 8192
    for (const [key, value] of Object.entries(asRecord(data['model_info']))) {
      if (
        key.endsWith('.context_length') &&
        typeof value === 'number' &&
        Number.isFinite(value) &&
        value > 0 &&
        value <= 10_000_000
      ) {
        contextWindow = value
        break
      }
    }

    const capabilities = new Set(
      Array.isArray(data['capabilities'])
        ? data['capabilities'].filter((entry): entry is string => typeof entry === 'string')
        : [],
    )
    return {
      contextWindow,
      tools: capabilities.has('tools'),
      thinking: capabilities.has('thinking'),
    }
  }

  async *chat(request: ChatRequest): AsyncGenerator<ProviderEvent> {
    const body = {
      model: request.model,
      messages: request.messages.map((message) => ({
        role: message.role,
        content: message.content,
        ...(message.thinking ? { thinking: message.thinking } : {}),
        ...(message.toolName ? { tool_name: message.toolName } : {}),
        ...(message.toolCalls?.length
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                function: { name: call.name, arguments: call.input },
              })),
            }
          : {}),
      })),
      tools: request.tools.map((tool) => ({
        type: 'function' as const,
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      })),
      stream: true,
      think: request.think,
      options: {
        num_ctx: request.numCtx,
        temperature: request.temperature ?? 0.6,
      },
    }

    const response = await this.request('/api/chat', {
      method: 'POST',
      body: JSON.stringify(body),
      signal: request.signal,
    })

    if (!response.body) {
      throw new ProviderError('network', 'The provider returned an empty response body.')
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let toolCallCount = 0

    const handleLine = (line: string): { done: boolean; events: ProviderEvent[] } => {
      const events: ProviderEvent[] = []
      const trimmed = line.trim()
      if (!trimmed) return { done: false, events }

      let chunk: RawChunk
      try {
        chunk = JSON.parse(trimmed) as RawChunk
      } catch {
        throw new ProviderError('unknown', `Malformed stream chunk: ${trimmed.slice(0, 200)}`)
      }
      if (typeof chunk !== 'object' || chunk === null || Array.isArray(chunk)) {
        throw new ProviderError('unknown', `Malformed stream chunk: ${trimmed.slice(0, 200)}`)
      }

      const rawError = (chunk as { error?: unknown }).error
      if (rawError) {
        const detail =
          typeof rawError === 'string'
            ? rawError
            : rawError instanceof Error
              ? rawError.message
              : JSON.stringify(rawError).slice(0, 200)
        throw new ProviderError('unknown', detail || 'The provider reported an error mid-stream.')
      }

      const message = chunk.message
      if (message?.thinking) events.push({ type: 'thinking', text: message.thinking })
      if (message?.content) events.push({ type: 'text', text: message.content })

      const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : []
      for (const call of toolCalls) {
        if (typeof call !== 'object' || call === null) continue
        toolCallCount++
        if (toolCallCount > MAX_TOOL_CALLS) {
          throw new ProviderError('unknown', 'The stream declared too many tool calls.')
        }
        events.push({
          type: 'tool_call',
          id: call.id ?? crypto.randomUUID(),
          name: call.function?.name ?? '',
          input: normalizeArguments(call.function?.arguments),
        })
      }

      if (chunk.done === true) {
        events.push({
          type: 'usage',
          promptTokens: chunk.prompt_eval_count ?? 0,
          outputTokens: chunk.eval_count ?? 0,
          cachedTokens: chunk.prompt_eval_cached_count ?? 0,
        })
        events.push({
          type: 'done',
          reason: chunk.done_reason === 'length' ? 'length' : 'stop',
        })
        return { done: true, events }
      }
      return { done: false, events }
    }

    try {
      let finished = false
      while (!finished) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })

        let newline = buffer.indexOf('\n')
        while (newline !== -1) {
          const line = buffer.slice(0, newline)
          buffer = buffer.slice(newline + 1)
          newline = buffer.indexOf('\n')

          if (line.length > MAX_STREAM_LINE_CHARS) {
            throw new ProviderError('unknown', 'Stream chunk exceeded the size limit.')
          }
          const result = handleLine(line)
          for (const event of result.events) yield event
          if (result.done) {
            finished = true
            buffer = ''
            break
          }
        }

        if (!finished && buffer.length > MAX_STREAM_LINE_CHARS) {
          throw new ProviderError('unknown', 'Stream chunk exceeded the size limit.')
        }
      }

      // Ollama normally terminates each JSONL record with a newline, but a
      // server or proxy can close on the last one. Process it like OpenAI does.
      if (!finished) {
        buffer += decoder.decode()
        if (buffer.trim()) {
          if (buffer.length > MAX_STREAM_LINE_CHARS) {
            throw new ProviderError('unknown', 'Stream chunk exceeded the size limit.')
          }
          const result = handleLine(buffer)
          for (const event of result.events) yield event
        }
      }
    } finally {
      reader.releaseLock()
    }
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
      })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new ProviderError('network', `Cannot reach Ollama at ${this.baseUrl}: ${detail}`)
    }

    if (!response.ok) {
      const text = await readTextBounded(response, MAX_ERROR_BODY_BYTES).catch(() => '')
      throw new ProviderError(
        classifyStatus(response.status),
        `HTTP ${response.status}: ${text.slice(0, 400)}`,
        { retryAfterMs: parseRetryAfter(response.headers.get('retry-after')) },
      )
    }
    return response
  }
}
