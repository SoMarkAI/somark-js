import { reasonHint } from './auth/credential-choice.js'
import { SessionExpiredError } from './auth/errors.js'
import { text } from './auth/locale.js'
import { messageOf, reasonOf } from './auth/request.js'
import { isOfficialApiHost, isOxrEndpoint } from './config.js'
import { raiseForCode, APIError, ConnectionError, CredentialRejectedError, RequestTimeoutError } from './errors.js'

const RETRY_CODES = new Set([1101, 1124])
const RETRY_HTTP_STATUSES = new Set([500, 502, 503, 504])

/** A browser-authorized session. Supplies the Bearer token that replaces the `api_key` form field. */
export interface SessionCredential {
  accessToken(): Promise<string>
  /** Renew after the API rejected this token. */
  recover(rejected: string): Promise<void>
  expiredMessage(): string
}

export interface HttpClientOptions {
  apiKey: string | undefined
  baseUrl: string
  timeout: number
  maxRetries: number
  /** Takes the place of `apiKey`: a request carries one credential, never both. */
  session?: SessionCredential
  /** Why no request may be sent, when it may not. Ignored with a session. */
  requestBlocked?: string
  activeMode?: string
  /**
   * A connector mode: the caller chose the address and whether the session goes along. No API key is ever
   * sent, nothing from the general config applies, and error hints never mention a key.
   */
  keyless?: boolean
}

/** Hints for a credential the API rejected, for a client that never sends an API key. */
const KEYLESS_REASON_HINTS: Record<string, { zh: string; en: string }> = {
  project_unavailable: {
    zh: '授权所属的项目已不可用（可能已删除），请重新登录并选择项目',
    en: "The authorization's project is no longer available. Log in again and choose a project.",
  },
  multiple_credentials: {
    zh: '一次请求只能使用一种凭证',
    en: 'A request can carry only one credential.',
  },
}

function keylessHint(reason: string): string | undefined {
  const hint = KEYLESS_REASON_HINTS[reason]
  return hint && text(hint)
}

type FormFields = Record<string, string | string[] | undefined>
type Upload = { name: string; buffer: Buffer; mimeType: string }

/** A whole answer: its body has arrived. */
interface Answer {
  ok: boolean
  status: number
  statusText: string
  body: string
}

export class HttpClient {
  private apiKey: string | undefined
  private baseUrl: string
  private timeoutMs: number
  private maxRetries: number
  private session: SessionCredential | undefined
  private requestBlocked: string | undefined
  private activeMode: string | undefined
  private keyless: boolean

  constructor(opts: HttpClientOptions) {
    this.keyless = opts.keyless === true
    this.apiKey = opts.session || this.keyless ? undefined : opts.apiKey
    this.baseUrl = opts.baseUrl.replace(/\/$/, '')
    this.timeoutMs = opts.timeout * 1000
    this.maxRetries = opts.maxRetries
    this.session = opts.session
    this.requestBlocked = opts.session || this.keyless ? undefined : opts.requestBlocked
    this.activeMode = opts.activeMode
  }

  /** A connector mode's client: never an API key, and the caller has already checked the login. */
  isKeyless(): boolean {
    return this.keyless
  }

  getApiKey(): string | undefined {
    return this.apiKey
  }

  getBaseUrl(): string {
    return this.baseUrl
  }

  getRequestBlocked(): string | undefined {
    return this.requestBlocked
  }

  getActiveMode(): string | undefined {
    return this.activeMode
  }

  hasSession(): boolean {
    return this.session !== undefined
  }

  /** The official API or the OXR Free API. A login is only ever sent to the official API, whatever its host. */
  isSomarkApi(): boolean {
    return this.hasSession() || isOfficialApiHost(this.baseUrl) || isOxrEndpoint(this.baseUrl)
  }

  get timeoutSeconds(): number {
    return this.timeoutMs / 1000
  }

  private buildFormData(data: FormFields, file?: Upload): FormData {
    const form = new FormData()
    if (this.apiKey) form.append('api_key', this.apiKey)
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue
      if (Array.isArray(v)) {
        for (const item of v) form.append(k, item)
      } else {
        form.append(k, v)
      }
    }
    if (file) form.append('file', new Blob([file.buffer], { type: file.mimeType }), file.name)
    return form
  }

  /**
   * The timeout limits the wait for the answer to begin, and then every pause while it arrives. A long result may
   * take longer than that in total, as long as data keeps coming.
   */
  private async send(
    path: string,
    data: FormFields,
    file: Upload | undefined,
    headers: Record<string, string>,
    token: string | undefined,
  ): Promise<Answer> {
    const controller = new AbortController()
    const startTimer = () => setTimeout(() => controller.abort(), this.timeoutMs)
    let timer = startTimer()
    try {
      const response = await fetch(this.baseUrl + path, {
        method: 'POST',
        body: this.buildFormData(data, file),
        headers: token ? { ...headers, Authorization: `Bearer ${token}` } : headers,
        // The token and the document go only to the authorized address.
        redirect: token ? 'manual' : 'follow',
        signal: controller.signal,
      })
      const { ok, status, statusText } = response
      const chunks: Uint8Array[] = []
      const reader = response.body?.getReader()
      for (;;) {
        clearTimeout(timer)
        timer = startTimer()
        const part = await reader?.read()
        if (!part?.value) break
        chunks.push(part.value)
      }
      return { ok, status, statusText, body: new TextDecoder().decode(Buffer.concat(chunks)) }
    } catch (err) {
      throw controller.signal.aborted ? new RequestTimeoutError('Request timed out') : err
    } finally {
      clearTimeout(timer)
    }
  }

  async post(
    path: string,
    data: FormFields = {},
    file?: Upload,
    headers: Record<string, string> = {},
  ): Promise<Record<string, unknown>> {
    let lastError: Error | undefined
    let recovered = false

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const token = await this.session?.accessToken()
      try {
        const response = await this.send(path, data, file, headers, token)

        if (RETRY_HTTP_STATUSES.has(response.status) && attempt < this.maxRetries) {
          await sleep(Math.pow(2, attempt) * 1000)
          continue
        }

        if (!response.ok) {
          const payload = parseJson(response.body) ?? {}
          if (this.session && token && response.status === 401 && reasonOf(payload) === 'invalid_token') {
            if (recovered) throw new SessionExpiredError(this.session.expiredMessage())
            recovered = true
            await this.session.recover(token)
            attempt -= 1 // Resending with the renewed token is not a retry.
            continue
          }
          throw httpError(response, payload, this.keyless)
        }

        const result = parseJson(response.body) as Record<string, unknown> | undefined
        if (!result) throw new APIError('The API returned a response that is not JSON', -1, response.status)
        const code = (result.code as number) ?? -1
        if (code !== 0) {
          if (RETRY_CODES.has(code) && attempt < this.maxRetries) {
            await sleep(Math.pow(2, attempt) * 1000)
            continue
          }
          raiseForCode(code, ((result.message ?? result.msg) as string) || '')
        }
        return result
      } catch (err) {
        if (err instanceof RequestTimeoutError) {
          lastError = err
        } else if (err instanceof TypeError && (err.message.includes('fetch') || err.message === 'terminated')) {
          lastError = new ConnectionError(err.message)
        } else if (err instanceof Error && (err as NodeJS.ErrnoException).code === 'ECONNREFUSED') {
          lastError = new ConnectionError(err.message)
        } else {
          throw err // Don't retry on API logic errors
        }
        if (attempt < this.maxRetries) await sleep(Math.pow(2, attempt) * 1000)
      }
    }
    throw lastError ?? new APIError('Request failed after retries')
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function httpError(response: Answer, payload: unknown, keyless: boolean): Error {
  const { status } = response
  const reason = reasonOf(payload) || undefined
  const hint = reason && (keyless ? keylessHint(reason) : reasonHint(reason))
  const detail = hint || messageOf(payload) || (payload as { msg?: string } | undefined)?.msg
  const message = detail || `HTTP ${status}: ${response.statusText}`
  const payloadCode = Number((payload as { code?: unknown } | undefined)?.code ?? NaN)
  const code = Number.isInteger(payloadCode) ? payloadCode : status
  return status === 401 || status === 403
    ? new CredentialRejectedError(message, code, status, reason)
    : new APIError(message, code, status, reason)
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}
