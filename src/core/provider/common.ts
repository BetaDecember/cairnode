import type { ErrorClass } from '../types.ts'

/**
 * Shared provider plumbing.
 *
 * Every adapter maps HTTP and stream failures onto the same small taxonomy so
 * the loop can decide whether a retry is worth showing, and so the UI can label
 * the failure without knowing which provider produced it.
 */

export class ProviderError extends Error {
  readonly errorClass: ErrorClass
  readonly retryable: boolean
  /** The wait the provider asked for, when it sent a `Retry-After` header. */
  readonly retryAfterMs?: number

  constructor(
    errorClass: ErrorClass,
    detail: string,
    options: { retryAfterMs?: number } = {},
  ) {
    super(detail)
    this.name = 'ProviderError'
    this.errorClass = errorClass
    this.retryable =
      errorClass === 'rate_limit' || errorClass === 'overloaded' || errorClass === 'network'
    this.retryAfterMs = options.retryAfterMs
  }
}

/**
 * Parse a `Retry-After` header.
 *
 * The header is either delta-seconds (`45`) or an HTTP date. Anything else is
 * ignored; the loop's own backoff is the fallback.
 */
export function parseRetryAfter(
  value: string | null | undefined,
  now = Date.now(),
): number | undefined {
  if (!value) return undefined
  const text = value.trim()
  if (!text) return undefined

  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1_000)
  if (text.startsWith('-') || text.startsWith('+')) return undefined

  const at = Date.parse(text)
  if (Number.isNaN(at)) return undefined
  return Math.max(0, at - now)
}

export function classifyStatus(status: number): ErrorClass {
  if (status === 401 || status === 403) return 'auth'
  if (status === 429) return 'rate_limit'
  if (status === 413) return 'context_overflow'
  if (status === 400) return 'tool_unsupported'
  if (status >= 500) return 'overloaded'
  return 'unknown'
}

/** Some models emit arguments as a JSON string rather than an object. */
export function normalizeArguments(input: unknown): unknown {
  if (typeof input !== 'string') return input ?? {}
  try {
    return JSON.parse(input)
  } catch {
    return {}
  }
}

/** Narrow an unknown JSON value to an object without trusting its shape. */
export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/** Narrow an unknown JSON value to an array of objects. */
export function asRecordArray(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter(
        (entry): entry is Record<string, unknown> =>
          typeof entry === 'object' && entry !== null && !Array.isArray(entry),
      )
    : []
}

/** A model list is small; a hostile endpoint should not be able to grow memory. */
export const MAX_MODELS_RESPONSE_BYTES = 4 * 1024 * 1024
/** Bound an error body so a server cannot stream a huge failure page into the UI. */
export const MAX_ERROR_BODY_BYTES = 8 * 1024

/**
 * Read a response body with a hard byte cap. `response.text()` and `json()`
 * buffer whatever the server sends, so a local server or proxy could exhaust
 * memory before a parse fails. Read the stream instead.
 */
export async function readTextBounded(
  response: Response,
  maxBytes = MAX_MODELS_RESPONSE_BYTES,
): Promise<string> {
  if (!response.body) {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new ProviderError('unknown', `Provider response exceeded ${Math.round(maxBytes / 1024)}KB.`)
    }
    return text
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let total = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        throw new ProviderError(
          'unknown',
          `Provider response exceeded ${Math.round(maxBytes / 1024)}KB.`,
        )
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    return text
  } catch (error) {
    // Stop the transfer instead of leaving a hostile body streaming after the
    // caller has already seen the size error.
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
}

export async function readJsonBounded(
  response: Response,
  maxBytes = MAX_MODELS_RESPONSE_BYTES,
): Promise<unknown> {
  const text = await readTextBounded(response, maxBytes)
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new ProviderError('unknown', 'The provider returned malformed JSON.')
  }
}

/** A header response should not hang forever when a server accepts a socket. */
export const LIST_TIMEOUT_MS = 15_000
