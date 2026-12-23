/** The Doubao mode's client. Built from what the tier decided, never from the general config or the environment. */
import { DEFAULT_MAX_RETRIES, DEFAULT_TIMEOUT } from '../config.js'
import { HttpClient, type SessionCredential } from '../http.js'
import { DocumentParser } from '../resources/parser.js'
import { UsageClient } from '../resources/usage.js'
import type { ApiClient } from '../cli/context.js'
import { OXR_LIMIT_HINT } from './tiers.js'

export interface DoubaoClientOptions {
  /** Decided by the tier: see resolveDestination. */
  baseUrl: string
  timeout?: number
}

export class DoubaoClient implements ApiClient {
  readonly parser: DocumentParser
  readonly usage: UsageClient
  private readonly http: HttpClient

  /** @param session The official login's token. Only the official tier passes one. */
  constructor(opts: DoubaoClientOptions, session?: SessionCredential) {
    this.http = new HttpClient({
      apiKey: undefined,
      keyless: true,
      baseUrl: opts.baseUrl,
      timeout: opts.timeout ?? DEFAULT_TIMEOUT,
      maxRetries: DEFAULT_MAX_RETRIES,
      session,
    })
    this.parser = new DocumentParser(this.http, { oxrLimitHint: OXR_LIMIT_HINT })
    this.usage = new UsageClient(this.http)
  }

  get baseUrl(): string {
    return this.http.getBaseUrl()
  }
}
