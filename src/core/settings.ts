/**
 * Provider settings shared by main and the renderer.
 *
 * The renderer sees everything here except the API key; main keeps the key and
 * reports only whether one is stored.
 */

export interface OllamaSettings {
  baseUrl: string
  /** Requested context window for Ollama runs. */
  numCtx: number
}

export interface OpenAISettings {
  enabled: boolean
  /** Base URL including the version segment, e.g. `http://127.0.0.1:1234/v1`. */
  baseUrl: string
  /** Model ids offered in the picker. */
  models: string[]
  /** Chat Completions does not report a window, so this is the effective one. */
  numCtx: number
  /** True when a key is stored. The key itself never crosses IPC. */
  apiKeySet: boolean
  /** Origin the stored key is bound to; null when no key is stored. */
  apiKeyOrigin: string | null
}

export interface Settings {
  ollama: OllamaSettings
  openai: OpenAISettings
}

export type ProviderId = 'ollama' | 'openai'

export interface StoredSettings {
  ollama: OllamaSettings
  openai: Omit<OpenAISettings, 'apiKeySet' | 'apiKeyOrigin'>
}

export interface SettingsPatch {
  ollama?: Partial<Pick<OllamaSettings, 'baseUrl' | 'numCtx'>>
  openai?: Partial<Pick<OpenAISettings, 'enabled' | 'baseUrl' | 'models' | 'numCtx'>> & {
    /** A new key. `null` clears it; omitting it leaves the stored key alone. */
    apiKey?: string | null
  }
}

export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434'
export const DEFAULT_OPENAI_BASE_URL = 'http://127.0.0.1:1234/v1'
export const DEFAULT_NUM_CTX = 8192
export const MIN_NUM_CTX = 2048
export const MAX_NUM_CTX = 262_144

export const DEFAULT_SETTINGS: Settings = {
  ollama: { baseUrl: DEFAULT_OLLAMA_BASE_URL, numCtx: DEFAULT_NUM_CTX },
  openai: {
    enabled: false,
    baseUrl: DEFAULT_OPENAI_BASE_URL,
    models: [],
    numCtx: DEFAULT_NUM_CTX,
    apiKeySet: false,
    apiKeyOrigin: null,
  },
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Canonical `http(s)://host[:port][/path]`, with no trailing slash.
 *
 * Credentials, query strings, and fragments are dropped: the adapters only
 * need the origin and path, and a secret pasted into a URL must not reach a
 * request log or the diagnostics bundle.
 */
export function normalizeBaseUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null

  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    const pathname = url.pathname.replace(/\/+$/, '')
    return `${url.origin}${pathname}`
  } catch {
    return null
  }
}

export function normalizeNumCtx(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.min(MAX_NUM_CTX, Math.max(MIN_NUM_CTX, Math.round(value)))
}

/** Scheme, host, and port. A path change alone keeps the same origin. */
export function originOf(value: string): string | null {
  try {
    return new URL(value).origin
  } catch {
    return null
  }
}

/**
 * Loopback names and addresses are safe enough for plain HTTP on a laptop.
 * RFC 6761 reserves `localhost` and every `*.localhost` name for loopback, so
 * those names are allowed alongside the literal 127.0.0.0/8 range.
 */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host === '::1') return true

  // Only a literal 127.0.0.0/8 address counts. A name such as
  // `127.0.0.1.evil.com` resolves wherever its owner wants it to.
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return false
  const octets = match.slice(1).map(Number)
  if (octets.some((octet) => octet > 255)) return false
  return octets[0] === 127
}

/**
 * A key must not cross a plaintext network hop. Loopback is the exception:
 * local servers commonly run HTTP and the traffic never leaves the machine.
 */
export function keyEndpointError(baseUrl: string): string | null {
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    return 'The base URL is not valid.'
  }
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    return 'Refusing to send an API key over plain HTTP to a non-local host. Use HTTPS or a loopback address.'
  }
  return null
}

/**
 * Validate a settings update that would store or keep a key.
 *
 * `null` explicitly clears the key, so it is always allowed. A new key, or an
 * existing one that survives the patch, must use an endpoint that can carry it
 * safely. An endpoint change without a new key drops the old secret, so that
 * update stays legal even on plain HTTP. Checking here closes the direct-IPC
 * path that bypasses the Settings dialog's own guard.
 */
export function keySaveError(
  existingKeySurvives: boolean,
  nextBaseUrl: string,
  suppliedKey: string | null | undefined,
): string | null {
  if (suppliedKey === null) return null
  const supplyingKey = Boolean(suppliedKey?.trim())
  if (!supplyingKey && !existingKeySurvives) return null
  return keyEndpointError(nextBaseUrl)
}

/** Bounded history of secrets that may still appear in retained diagnostics. */
export class SecretHistory {
  private readonly values: string[] = []
  private static readonly LIMIT = 8

  add(value: string | null | undefined): void {
    const secret = value?.trim()
    if (!secret || secret.length < 6) return

    const existing = this.values.indexOf(secret)
    if (existing !== -1) this.values.splice(existing, 1)
    this.values.push(secret)
    if (this.values.length > SecretHistory.LIMIT) {
      this.values.splice(0, this.values.length - SecretHistory.LIMIT)
    }
  }

  list(): string[] {
    return [...this.values]
  }
}

/**
 * Decide whether a stored key may survive a settings update.
 *
 * A key is bound to the origin it was entered for. Changing the endpoint
 * without supplying a new key clears it instead of forwarding the secret to a
 * different host.
 */
export function keySurvivesUpdate(
  current: { hasKey: boolean; origin: string | null; baseUrl: string },
  nextBaseUrl: string,
): boolean {
  if (!current.hasKey) return false
  const nextOrigin = originOf(nextBaseUrl)
  if (!nextOrigin) return false
  const currentOrigin = current.origin ?? originOf(current.baseUrl)
  return currentOrigin === nextOrigin
}

export function normalizeModels(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const id = entry.trim()
    if (!id || id.length > 200) continue
    seen.add(id)
  }
  return [...seen]
}

/**
 * Turn whatever is on disk into settings that are safe to use.
 *
 * The file is user-editable and may predate a field, so every value is checked
 * independently: one bad number must not discard the rest of the preferences.
 */
export function normalizeSettings(raw: unknown): StoredSettings {
  const record = isRecord(raw) ? raw : {}
  const ollama = isRecord(record['ollama']) ? record['ollama'] : {}
  const openai = isRecord(record['openai']) ? record['openai'] : {}

  return {
    ollama: {
      baseUrl: normalizeBaseUrl(ollama['baseUrl']) ?? DEFAULT_OLLAMA_BASE_URL,
      numCtx: normalizeNumCtx(ollama['numCtx']) ?? DEFAULT_NUM_CTX,
    },
    openai: {
      enabled: openai['enabled'] === true,
      baseUrl: normalizeBaseUrl(openai['baseUrl']) ?? DEFAULT_OPENAI_BASE_URL,
      models: normalizeModels(openai['models']),
      numCtx: normalizeNumCtx(openai['numCtx']) ?? DEFAULT_NUM_CTX,
    },
  }
}

/** The window a run will actually request, and the one the meter divides by. */
export function effectiveNumCtx(settings: Settings, providerId: string): number {
  return providerId === 'openai' ? settings.openai.numCtx : settings.ollama.numCtx
}
