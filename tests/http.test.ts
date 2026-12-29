import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionExpiredError } from '../src/auth/errors'
import { HttpClient } from '../src/http'
import { APIError, AuthenticationError, CredentialRejectedError, RequestTimeoutError } from '../src/errors'

describe('HttpClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses API message when raising service errors', async () => {
    vi.stubGlobal('fetch', async () => json(200, { code: 1107, message: 'bad key from message' }))

    const client = new HttpClient({
      apiKey: 'sk-test',
      baseUrl: 'https://somark.tech/api/v1',
      timeout: 60,
      maxRetries: 0,
    })

    await expect(client.post('/usage')).rejects.toThrow(AuthenticationError)
    await expect(client.post('/usage')).rejects.toThrow('bad key from message')
  })

  const json = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  function sessionClient(...replies: Response[]) {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => replies.shift()!)
    vi.stubGlobal('fetch', fetchMock)
    const tokens = ['access-1', 'access-2']
    const session = {
      accessToken: vi.fn(async () => tokens[0]),
      recover: vi.fn(async () => {
        tokens.shift()
      }),
      expiredMessage: () => 'expired',
    }
    const client = new HttpClient({
      apiKey: 'sk-test',
      baseUrl: 'https://somark.cn/api/v1',
      timeout: 60,
      maxRetries: 0,
      session,
    })
    const sent = (index: number) => {
      const init = fetchMock.mock.calls[index][1]
      return { init, headers: init.headers as Record<string, string>, form: init.body as FormData }
    }
    return { client, session, fetchMock, sent }
  }

  it('sends the API key in the form and no Authorization header', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => json(200, { code: 0 }))
    vi.stubGlobal('fetch', fetchMock)
    const client = new HttpClient({ apiKey: 'sk-test', baseUrl: 'https://somark.cn/api/v1', timeout: 60, maxRetries: 0 })
    await client.post('/usage', {}, undefined, { 'Idempotency-Key': 'k' })
    const init = fetchMock.mock.calls[0][1]
    expect((init.body as FormData).get('api_key')).toBe('sk-test')
    expect(init.headers).toEqual({ 'Idempotency-Key': 'k' })
  })

  it('sends a session as Bearer only, and does not follow redirects', async () => {
    const { client, sent } = sessionClient(json(200, { code: 0 }))
    await client.post('/usage')
    expect(sent(0).headers.Authorization).toBe('Bearer access-1')
    expect(sent(0).form.has('api_key')).toBe(false)
    expect(sent(0).init.redirect).toBe('manual')
    expect(client.getApiKey()).toBeUndefined()
  })

  it('renews a rejected token once and resends the same request', async () => {
    const { client, session, sent } = sessionClient(
      json(401, { code: 401, data: { reason: 'invalid_token' } }),
      json(200, { code: 0, data: {} }),
    )
    await client.post('/parse/sync', {}, { name: 'a.pdf', buffer: Buffer.from('x'), mimeType: 'application/pdf' }, { 'Idempotency-Key': 'k' })
    expect(session.recover).toHaveBeenCalledWith('access-1')
    expect(sent(1).headers).toEqual({ 'Idempotency-Key': 'k', Authorization: 'Bearer access-2' })
    expect(sent(1).form.has('file')).toBe(true)
  })

  it('gives up when the renewed token is rejected too', async () => {
    const reject = () => json(401, { code: 401, data: { reason: 'invalid_token' } })
    const { client, session } = sessionClient(reject(), reject())
    await expect(client.post('/usage')).rejects.toThrow(SessionExpiredError)
    expect(session.recover).toHaveBeenCalledTimes(1)
  })

  it('does not renew for other rejections and explains them', async () => {
    vi.stubEnv('SOMARK_LANG', 'zh')
    const { client, session } = sessionClient(json(403, { code: 403, message: 'x', data: { reason: 'project_unavailable' } }))
    const error = await client.post('/usage').catch((err: Error) => err)
    vi.unstubAllEnvs()
    expect(error).toBeInstanceOf(CredentialRejectedError)
    expect(error).toMatchObject({ statusCode: 403, reason: 'project_unavailable' })
    expect((error as Error).message).toContain('当前凭据所属项目不可用')
    expect(session.recover).not.toHaveBeenCalled()
  })

  it('reports the API message for other HTTP errors', async () => {
    const { client } = sessionClient(json(400, { code: 1105, message: '参数错误' }))
    await expect(client.post('/usage')).rejects.toMatchObject({ name: 'APIError', message: '参数错误', code: 1105, statusCode: 400 })
  })

  /** An answer whose body arrives in parts, with a pause before each; `undefined` means the rest never comes. */
  function answerInParts(pauseMs: number, parts: Array<string | undefined>): void {
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const queue = [...parts]
      return new Response(new ReadableStream({
        start: controller => init.signal!.addEventListener('abort', () => controller.error(new TypeError('terminated'))),
        async pull(controller) {
          if (!queue.length) return controller.close()
          const part = queue.shift()
          if (part === undefined) return new Promise(() => undefined)
          await new Promise(resolve => setTimeout(resolve, pauseMs))
          controller.enqueue(new TextEncoder().encode(part))
        },
      }))
    })
  }
  const timed = (timeout: number) => new HttpClient({ apiKey: 'k', baseUrl: 'https://somark.cn/api/v1', timeout, maxRetries: 0 })

  it('times out when an answer stops half way', async () => {
    answerInParts(0, ['{"code":0,', undefined])
    await expect(timed(0.2).post('/parse/sync')).rejects.toThrow(RequestTimeoutError)
  })

  it('lets a long answer finish as long as data keeps coming', async () => {
    answerInParts(100, ['{"code":0,', '"message":"', '页', '面', '"}'])
    await expect(timed(0.3).post('/parse/sync')).resolves.toEqual({ code: 0, message: '页面' })
  })

  it('treats a redirect or a non-JSON answer as an error', async () => {
    const { client } = sessionClient(new Response(null, { status: 302 }), new Response('<html>', { status: 200 }))
    await expect(client.post('/usage')).rejects.toThrow(APIError)
    await expect(client.post('/usage')).rejects.toThrow('not JSON')
  })
})
