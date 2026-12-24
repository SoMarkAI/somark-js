import * as fs from 'fs'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dumpSession, type Session } from '../src/auth/session'

const mocks = vi.hoisted(() => ({ home: '', entries: new Map<string, string>(), open: vi.fn() }))

vi.mock('os', async importOriginal => {
  const actual = await importOriginal<typeof import('os')>()
  return { ...actual, homedir: () => mocks.home, default: { ...actual, homedir: () => mocks.home } }
})
vi.mock('open', () => ({ default: mocks.open }))
vi.mock('@napi-rs/keyring', () => {
  class Entry {
    private id: string
    constructor(service: string, user: string) {
      this.id = `${service}/${user}`
    }
    getPassword = () => mocks.entries.get(this.id) ?? null
    setPassword = (value: string) => void mocks.entries.set(this.id, value)
    deletePassword = () => mocks.entries.delete(this.id)
  }
  return { default: { Entry }, Entry }
})

/** Written out here, not read from src/connector/host.ts: these names are fixed by the backend and the platforms. */
const PLATFORMS = [
  {
    mode: 'doubao',
    command: 'somark --doubao',
    clientId: 'somark-doubao-cli',
    service: 'somark-doubao',
    title: 'SoMark Doctor (Doubao)',
    reconnect: '请在豆包中重新连接 SoMark，或运行 somark --doubao login',
    useFlag: '如果是在豆包中使用，请在命令前加上 --doubao，例如：somark --doubao parse',
  },
  {
    mode: 'workbuddy',
    command: 'somark --workbuddy',
    clientId: 'somark-workbuddy-cli',
    service: 'somark-workbuddy',
    title: 'SoMark Doctor (WorkBuddy)',
    reconnect: '请在 WorkBuddy 中重新连接 SoMark，或运行 somark --workbuddy login',
    useFlag: '如果是在 WorkBuddy 中使用，请在命令前加上 --workbuddy，例如：somark --workbuddy parse',
  },
]

/** The status regex of the Doubao plugin's cli.json, as Doubao applies it to stdout. */
const STATUS_MATCH = /"authorized"\s*:\s*true/
/** WorkBuddy's statusMatchJson: stdout must be one JSON object whose top-level values, as strings, equal these. */
const statusMatchJson = (stdout: string, expected: Record<string, string>): boolean => {
  const status = JSON.parse(stdout)
  return Object.entries(expected).every(([key, value]) => String(status[key]) === value)
}
/** The general CLI's login, in its own credential-store service. */
const GENERAL_ENTRY = 'somark-js/cn:somark-cli-js'
const now = (): number => Date.now() / 1000

function savedSession(clientId: string, changes: Partial<Session> = {}): Session {
  return {
    site: 'cn',
    clientId,
    sessionId: 7,
    accountLabel: '账号',
    projectId: 'prj_1',
    projectName: '项目',
    baseUrl: 'https://somark.cn/api/v1',
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    accessExpiresAt: now() + 900,
    sessionExpiresAt: now() + 86400,
    configuredAt: now(),
    ...changes,
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

class Exit extends Error {
  constructor(readonly code: unknown) {
    super(`exit ${String(code)}`)
  }
}

describe.each(PLATFORMS)('$command', ({ mode, command, clientId: CLIENT_ID, service, title, reconnect, useFlag }) => {
  const ENTRY = `${service}/cn:${CLIENT_ID}`
  const PENDING = `${service}/pending:${CLIENT_ID}`
  const other = PLATFORMS.find(platform => platform.mode !== mode)!
  const session = (changes: Partial<Session> = {}): Session => savedSession(CLIENT_ID, changes)
  let out: string[]
  let err: string[]
  let stdout: string[]
  let requests: Array<{ url: string; headers: Record<string, string>; body: unknown }>
  let answer: (url: string, body: unknown) => Response

  beforeEach(async () => {
    vi.resetModules()
    const os = await vi.importActual<typeof import('os')>('os')
    mocks.home = fs.mkdtempSync(path.join(os.tmpdir(), 'somark-connector-'))
    mocks.entries.clear()
    mocks.open.mockReset()
    // Stubbed, so that what the mode removes from the environment comes back after each test.
    for (const name of ['SOMARK_AUTH_ORIGIN', 'SOMARK_DEVICE_LABEL', 'SOMARK_API_KEY', 'SOMARK_BASE_URL', 'SOMARK_CLIENT_ID']) {
      vi.stubEnv(name, '')
    }
    vi.stubEnv('SOMARK_LANG', 'zh')
    out = []
    err = []
    stdout = []
    requests = []
    vi.spyOn(console, 'log').mockImplementation(line => void out.push(String(line)))
    vi.spyOn(console, 'error').mockImplementation(line => void err.push(String(line)))
    vi.spyOn(process, 'emitWarning').mockImplementation(warning => void err.push(String(warning)))
    vi.spyOn(process.stdout, 'write').mockImplementation(chunk => {
      stdout.push(String(chunk))
      return true
    })
    vi.spyOn(process.stderr, 'write').mockImplementation(chunk => {
      err.push(String(chunk))
      return true
    })
    vi.spyOn(process, 'exit').mockImplementation(code => {
      throw new Exit(code)
    })
    answer = () => json({ code: 0, data: {} })
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
      requests.push({ url, headers: (init.headers ?? {}) as Record<string, string>, body })
      return answer(url, body)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    fs.rmSync(mocks.home, { recursive: true, force: true })
    process.exitCode = undefined
  })

  /** `somark --<mode> <args>`, through the same entry the installed CLI uses. */
  async function runAs(platform: string, ...args: string[]): Promise<void> {
    const { connectorArgs, runConnector } = await import('../src/connector/entry')
    const { host, rest } = connectorArgs([`--${platform}`, ...args])
    await runConnector(host!, rest)
  }
  const run = (...args: string[]): Promise<void> => runAs(mode, ...args)
  /** The general `somark <args>`. */
  async function runGeneral(...args: string[]): Promise<void> {
    const { buildSomarkProgram } = await import('../src/cli/program')
    await buildSomarkProgram().exitOverride().parseAsync(['node', 'somark', ...args])
  }

  const dir = (): string => path.join(mocks.home, `.${service}`)
  const generalDir = (): string => path.join(mocks.home, '.somark')
  const stateFile = (): string => path.join(dir(), `${service}.json`)
  const config = (): Record<string, unknown> =>
    fs.existsSync(stateFile()) ? JSON.parse(fs.readFileSync(stateFile(), 'utf-8')) : {}
  const writeConfig = (changes: Record<string, unknown>): void => {
    fs.mkdirSync(dir(), { recursive: true })
    fs.writeFileSync(stateFile(), JSON.stringify({ ...config(), ...changes }))
  }
  /** As after `somark --<mode> login`: the session in the credential store, its site in the state file. */
  const signIn = (value = session(), tier = 'api'): void => {
    mocks.entries.set(ENTRY, dumpSession(value))
    writeConfig({ sessions: { [CLIENT_ID]: value.site }, tier })
  }
  const lastJson = (): Record<string, unknown> => JSON.parse(out[out.length - 1])
  const answerLogin = (): void => {
    answer = url => {
      if (url.endsWith('/requests')) {
        return json({
          code: 0,
          data: {
            request_id: 'r1',
            verification_uri: 'https://somark.cn/authorize?code=ABCD',
            verification_code: 'ABCD-EFGH',
            device_code: 'secret-device-code',
            expires_in: 600,
            interval: 1,
          },
        })
      }
      return json({
        code: 0,
        data: {
          status: 'approved',
          access_token: 'access-9',
          refresh_token: 'refresh-9',
          expires_in: 900,
          session_expires_at: '2099-01-01T00:00:00',
          session_id: 9,
          account_label: '我的账号',
          project: { id: 'prj_9', name: '新项目' },
          base_url: 'https://somark.cn/api/v1',
        },
      })
    }
  }
  const parsed = (): Response =>
    json({ code: 0, data: { task_id: 't1', metadata: { page_num: 1 }, result: { outputs: { markdown: '# ok\n' } } } })
  const file = (name = 'a.pdf', content = '%PDF-1.4\n'): string => {
    const target = path.join(mocks.home, name)
    fs.writeFileSync(target, content)
    return target
  }
  const sent = (index: number) => ({
    url: requests[index].url,
    bearer: requests[index].headers.Authorization,
    apiKey: (requests[index].body as FormData).get('api_key'),
  })

  describe('login and status', () => {
    it('reports not authorized, as JSON the platform can match, with exit code 0', async () => {
      await run('status', '--json')
      expect(lastJson()).toMatchObject({ mode, authorized: false, tier: 'api', site: null })
      expect(out).toHaveLength(1)
      expect(out[0]).not.toMatch(STATUS_MATCH)
      expect(statusMatchJson(out[0], { mode, authorized: 'true' })).toBe(false)
      expect(process.exitCode).toBeUndefined()
      expect(requests).toHaveLength(0)
      await run('auth', 'status', '--json')
      expect(lastJson()).toMatchObject({ mode, authorized: false })
    })

    it('logs in with its own client id and keeps tokens only in the credential store', async () => {
      answerLogin()
      await run('login', '--device-label', '我的电脑')
      expect(requests[0].url).toBe('https://somark.cn/api/v2/integration_auth/requests')
      expect(requests[0].body).toEqual({
        client_id: CLIENT_ID,
        authorization_mode: 'project',
        device_label: '我的电脑',
        device_id: expect.stringMatching(/^[A-Za-z0-9_-]{16,64}$/),
      })
      expect(mocks.open).toHaveBeenCalledWith('https://somark.cn/authorize?code=ABCD')
      expect(out).toContain('verification_code=ABCD-EFGH')
      expect(out.join('\n')).toContain('项目：新项目（prj_9）')
      expect(out.join('\n')).toContain('当前档位：官网档（api）')
      expect([...mocks.entries.keys()]).toEqual([ENTRY])
      expect(config()).toMatchObject({ tier: 'api', sessions: { [CLIENT_ID]: 'cn' } })

      const files = fs.readdirSync(dir()).map(name => fs.readFileSync(path.join(dir(), name), 'utf-8'))
      const everything = [...out, ...err, ...files].join('\n')
      for (const secret of ['access-9', 'refresh-9', 'secret-device-code']) expect(everything).not.toContain(secret)
      expect(fs.existsSync(generalDir())).toBe(false)

      await run('status', '--json')
      expect(out[out.length - 1]).toMatch(STATUS_MATCH)
      expect(statusMatchJson(out[out.length - 1], { mode, authorized: 'true' })).toBe(true)
      expect(statusMatchJson(out[out.length - 1], { mode: other.mode, authorized: 'true' })).toBe(false)
      expect(lastJson()).toMatchObject({ authorized: true, tier: 'api', site: 'cn', project_id: 'prj_9', host: 'somark.cn', sends_login: true })
      expect(out[out.length - 1]).not.toContain('access-9')
    })

    it('does not start a second login when already logged in, unless --force', async () => {
      signIn()
      await run('login')
      expect(requests).toHaveLength(0)
      expect(out.join('\n')).toContain('已登录，无需重复登录')

      answerLogin()
      await run('login', '--force', '--no-open')
      expect(requests.map(r => r.url)).toContain('https://somark.cn/api/v2/integration_auth/token')
    })

    it('starts a login with --no-wait and finishes it with auth wait', async () => {
      answerLogin()
      await run('login', '--no-wait', '--no-open')
      expect(out).toContain('status=authorization_required')
      expect(requests).toHaveLength(1)
      expect(mocks.entries.get(PENDING)).toContain('secret-device-code')
      expect(out.join('\n')).not.toContain('secret-device-code')
      await run('status', '--json')
      expect(lastJson()).toMatchObject({ authorized: false, pending_login: true })

      await run('auth', 'wait', '--timeout', '30s')
      expect(requests[1].body).toEqual({ client_id: CLIENT_ID, device_code: 'secret-device-code' })
      expect(mocks.entries.has(PENDING)).toBe(false)
      await run('status', '--json')
      expect(lastJson()).toMatchObject({ authorized: true, pending_login: false })
    })

    it('stops auth wait after its --timeout, and keeps the login for the next auth wait', async () => {
      answerLogin()
      await run('login', '--no-wait', '--no-open')
      const approved = answer
      answer = () => json({ code: 0, data: { status: 'pending' } })
      const started = Date.now()
      await expect(run('auth', 'wait', '--timeout', '1s')).rejects.toThrow('exit 2')
      expect(Date.now() - started).toBeLessThan(4000)
      expect(err.join('\n')).toContain('还没有完成授权')
      await expect(run('auth', 'wait', '--timeout', 'soon')).rejects.toThrow('exit 3')

      answer = approved
      await run('auth', 'wait')
      await run('status', '--json')
      expect(lastJson()).toMatchObject({ authorized: true, pending_login: false })
    })

    it('says so when auth wait has nothing to wait for', async () => {
      await expect(run('auth', 'wait')).rejects.toThrow('exit 2')
      expect(err.join('\n')).toContain('没有等待中的登录')
    })

    it('logs out on the server and keeps the tier', async () => {
      signIn(session(), 'oxr')
      await run('logout')
      expect(requests.map(r => r.url)).toEqual(['https://somark.cn/api/v2/integration_auth/revoke'])
      expect(mocks.entries.size).toBe(0)
      expect(config()).toMatchObject({ tier: 'oxr' })
      await run('status', '--json')
      expect(lastJson()).toMatchObject({ authorized: false, tier: 'oxr' })
    })

    it('has no API key option, and its help never mentions one', async () => {
      await expect(run('--api-key', 'sk-x', 'status')).rejects.toThrow('exit 1')
      await expect(run('login', '--api-key', 'sk-x')).rejects.toThrow('exit 1')
      await expect(run('parse', file(), '--api-key', 'sk-x')).rejects.toThrow('exit 1')
      expect(requests).toHaveLength(0)

      const commands = [[], ['login'], ['status'], ['logout'], ['auth'], ['auth', 'status'], ['auth', 'wait'], ['use'], ['parse'], ['usage'], ['doctor']]
      for (const words of commands) {
        stdout = []
        await expect(run(...words, '--help')).rejects.toThrow('exit 0')
        const help = stdout.join('')
        expect(help).toContain(command)
        expect(help).not.toContain(other.command)
        expect(help).not.toMatch(/api[ _-]?key|SOMARK_/i)
      }
      stdout = []
      await expect(run('--help')).rejects.toThrow('exit 0')
      for (const hidden of ['config', 'pdf', 'preview']) expect(stdout.join('')).not.toMatch(new RegExp(`^\\s+${hidden}\\b`, 'm'))
    })
  })

  describe('every tier needs the login', () => {
    it('parses nothing and switches nothing without it', async () => {
      await expect(run('parse', file())).rejects.toThrow('exit 2')
      expect(err.join('\n')).toContain('尚未登录 SoMark')
      await expect(run('use', 'oxr')).rejects.toThrow('exit 2')
      await expect(run('use', 'private', '--url', 'https://private.example/api/v1')).rejects.toThrow('exit 2')
      expect(requests).toHaveLength(0)
      expect(config().tier).toBeUndefined()
    })

    it('shows the tier without the login', async () => {
      await run('use')
      expect(out).toContain('tier=api')
      expect(out.join('\n')).toContain('尚未登录')
    })
  })

  describe('official tier', () => {
    it('sends the session as Bearer to the login address only, never an API key', async () => {
      signIn()
      answer = parsed
      await run('parse', file())
      expect(sent(0)).toEqual({ url: 'https://somark.cn/api/v1/parse/sync', bearer: 'Bearer access-1', apiKey: null })
      expect(stdout.join('')).toContain('# ok')
      expect(err.join('\n')).toContain('官网档（api） · somark.cn')
    })

    it('turns page rotation and word tracing on only when asked', async () => {
      signIn()
      answer = () => json({ code: 0, data: { task_id: 't1', metadata: { page_num: 1 }, result: { outputs: { markdown: '# ok\n', json: { pages: [] } } } } })
      const features = (index: number) => JSON.parse((requests[index].body as FormData).get('feature_config') as string)
      await run('parse', file())
      expect(features(0).enable_page_rotate).toBe(false)
      expect(features(0)).not.toHaveProperty('enable_word_tracing')
      await run('parse', file(), '--page-rotate', '--word-tracing')
      expect(features(1)).toMatchObject({ enable_page_rotate: true, enable_word_tracing: true })
      expect((requests[1].body as FormData).getAll('output_formats')).toContain('json')
    })

    it('prints a command that gets the result of an async task in the formats it was submitted with', async () => {
      signIn()
      answer = () => json({ code: 0, data: { task_id: 't1' } })
      const printed = async (...args: string[]) => {
        out.length = 0
        await run('parse', file(), '--async', ...args)
        return out.join('\n').split('\n').at(-1)!.trim()
      }
      expect(await printed()).toBe(`${command} parse --task-id t1 --wait`)
      expect(await printed('--word-tracing')).toBe(`${command} parse --task-id t1 --wait --formats json`)
      expect(await printed('--formats', 'json', '--out', 'my result.json')).toBe(`${command} parse --task-id t1 --wait --formats json --out "my result.json"`)
      expect(await printed('--formats', 'md,json')).toBe(`${command} parse --task-id t1 --wait --formats md,json --out <existing-folder>`)
    })

    it('refuses a format the async task does not have, instead of printing nothing', async () => {
      signIn()
      const task = (outputs: object) => () => json({ code: 0, data: { task_id: 't1', status: 'SUCCESS', metadata: { page_num: 1 }, result: { outputs } } })
      const written = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      try {
        answer = task({ json: { pages: [] } })
        await expect(run('parse', '--task-id', 't1', '--wait')).rejects.toThrow('exit 1')
        expect(err.join('\n')).toContain('--formats json')
        expect(written).not.toHaveBeenCalled()
        await run('parse', '--task-id', 't1', '--wait', '--formats', 'json')
        expect(written.mock.calls.join('')).toContain('"pages"')
        // An empty page is a result.
        answer = task({ markdown: '' })
        await run('parse', '--task-id', 't1', '--wait')
        expect(written).toHaveBeenLastCalledWith('')
      } finally {
        written.mockRestore()
      }
    }, 20_000)

    it('reports a login that can no longer be renewed', async () => {
      signIn(session({ accessExpiresAt: 0 }))
      answer = () => json({ code: 401, message: '', data: { reason: 'session_revoked' } }, 401)
      await expect(run('usage')).rejects.toThrow('exit 2')
      expect(err.join('\n')).toContain(reconnect)
      expect(mocks.entries.has(ENTRY)).toBe(false)
    })
  })

  describe('OXR Free API', () => {
    it('switches with the login kept, and parses on free-oxr without a credential', async () => {
      signIn()
      await run('use', 'oxr')
      expect(out).toContain('tier=oxr')
      expect(out).toContain('host=free-oxr.somark.cn')
      expect(mocks.entries.has(ENTRY)).toBe(true)

      answer = parsed
      await run('parse', file('a.png', 'png'))
      expect(sent(0)).toEqual({ url: 'https://free-oxr.somark.cn/api/v1/parse/sync', bearer: undefined, apiKey: null })
      await run('status', '--json')
      expect(lastJson()).toMatchObject({ authorized: true, tier: 'oxr', host: 'free-oxr.somark.cn', sends_login: false })
    })

    it('uses the OXR Free API of the login site, also for a login that says ai', async () => {
      signIn(session({ site: 'ai', baseUrl: 'https://somark.ai/api/v1' }), 'oxr')
      mocks.entries.set(`${service}/ai:${CLIENT_ID}`, mocks.entries.get(ENTRY)!)
      writeConfig({ sessions: { [CLIENT_ID]: 'ai' } })
      answer = parsed
      await run('parse', file('a.png', 'png'))
      expect(sent(0).url).toBe('https://free-oxr.somark.ai/api/v1/parse/sync')
      await run('status', '--json')
      expect(lastJson()).toMatchObject({ authorized: true, site: 'global' })
    })

    it('refuses a format the OXR Free API does not take, and does not switch tiers', async () => {
      signIn(session(), 'oxr')
      await expect(run('parse', file('a.docx', 'x'))).rejects.toThrow('exit 1')
      expect(requests).toHaveLength(0)
      expect(config().tier).toBe('oxr')
      expect(err.join('\n')).toContain(`${command} use api`)
    })

    it('reports the official account for usage', async () => {
      signIn(session(), 'oxr')
      await run('usage', '--format', 'json')
      expect(requests[0].url).toBe('https://somark.cn/api/v1/usage')
      expect(requests[0].headers.Authorization).toBe('Bearer access-1')
      expect(err.join('\n')).toContain('免费档不消耗账户余额')
    })
  })

  describe('private tier', () => {
    it('sends documents to the address the user set, with no credential, after a risk notice', async () => {
      signIn()
      await run('use', 'private', '--url', 'https://ocr.example.com/api/v1/')
      expect(out).toContain('tier=private')
      expect(out).toContain('host=ocr.example.com')
      expect(out.join('\n')).toContain('由您自行负责')
      expect(config()).toMatchObject({ tier: 'private', privateBaseUrl: 'https://ocr.example.com/api/v1' })

      answer = parsed
      await run('parse', file())
      expect(sent(0)).toEqual({ url: 'https://ocr.example.com/api/v1/parse/sync', bearer: undefined, apiKey: null })
      expect(err.join('\n')).toContain('私有化档（private） · ocr.example.com')

      await run('status', '--json')
      expect(lastJson()).toMatchObject({ authorized: true, tier: 'private', host: 'ocr.example.com', sends_login: false })
      expect(out[out.length - 1]).not.toContain('https://ocr.example.com')
    })

    it('goes back to the saved address with use private', async () => {
      signIn()
      writeConfig({ privateBaseUrl: 'https://ocr.example.com/api/v1' })
      await run('use', 'private')
      expect(config().tier).toBe('private')
      await run('use', 'api')
      expect(config()).toMatchObject({ tier: 'api', privateBaseUrl: 'https://ocr.example.com/api/v1' })
    })

    it('warns about plain http, and refuses official, free-tier and malformed addresses', async () => {
      signIn()
      await run('use', 'private', '--url', 'http://10.0.0.8:8090/api/v1')
      expect(out.join('\n')).toContain('明文传输')
      await run('use', 'private', '--url', 'http://127.0.0.1:8090/api/v1')
      expect(out.filter(line => line.includes('明文传输'))).toHaveLength(1)

      for (const bad of ['https://somark.cn/api/v1', 'https://free-oxr.somark.cn/api/v1', 'ftp://x', 'not a url', 'https://u:p@host/api']) {
        await expect(run('use', 'private', '--url', bad)).rejects.toThrow('exit 3')
      }
      await expect(run('use', 'private')).resolves.toBeUndefined()
      await expect(run('use', 'oxr', '--url', 'https://ocr.example.com')).rejects.toThrow('exit 3')
    })

    it('asks for an address when none is set', async () => {
      signIn(session(), 'private')
      await expect(run('use', 'private')).rejects.toThrow('exit 3')
      await expect(run('parse', file())).rejects.toThrow('exit 3')
      expect(requests).toHaveLength(0)
      await run('status', '--json')
      expect(lastJson()).toMatchObject({ authorized: true, tier: 'private', host: null })
      expect(String(lastJson().problem)).toContain('use private --url')
    })
  })

  describe('kept apart from the general somark CLI', () => {
    it('ignores SOMARK_* variables: API key, base URL, client id, device label', async () => {
      vi.stubEnv('SOMARK_API_KEY', 'sk-from-env')
      vi.stubEnv('SOMARK_BASE_URL', 'https://elsewhere.example/api/v1')
      vi.stubEnv('SOMARK_CLIENT_ID', 'somark-cli-js')
      vi.stubEnv('SOMARK_DEVICE_LABEL', 'from-env')
      await run('status', '--json')
      expect(lastJson()).toMatchObject({ authorized: false })

      await expect(run('parse', file())).rejects.toThrow('exit 2')
      expect(requests).toHaveLength(0)

      vi.stubEnv('SOMARK_API_KEY', 'sk-from-env')
      vi.stubEnv('SOMARK_CLIENT_ID', 'somark-cli-js')
      answerLogin()
      await run('login', '--no-open')
      expect(requests[0].body).toMatchObject({ client_id: CLIENT_ID })
      expect((requests[0].body as Record<string, unknown>).device_label).not.toBe('from-env')

      vi.stubEnv('SOMARK_API_KEY', 'sk-from-env')
      vi.stubEnv('SOMARK_BASE_URL', 'https://elsewhere.example/api/v1')
      answer = parsed
      await run('parse', file())
      expect(sent(requests.length - 1)).toEqual({ url: 'https://somark.cn/api/v1/parse/sync', bearer: 'Bearer access-9', apiKey: null })
    })

    it('keeps the display language and drops everything else', async () => {
      const { scrubEnvironment } = await import('../src/connector/entry')
      const env: NodeJS.ProcessEnv = {
        SOMARK_LANG: 'en',
        SOMARK_API_KEY: 'k',
        somark_base_url: 'u',
        SOMARK_CLIENT_ID: 'c',
        SOMARK_PARSE_MAX_CONCURRENCY: '9',
        PATH: '/bin',
      }
      scrubEnvironment(env)
      // Tests run as a development build, which keeps SOMARK_AUTH_ORIGIN for a test deployment.
      expect(env).toEqual({ SOMARK_LANG: 'en', PATH: '/bin' })
    })

    it('ignores the general config file and the general login', async () => {
      await runGeneral('config', 'set', 'api_key', 'sk-file')
      await runGeneral('config', 'set', 'base_url', 'https://elsewhere.example/api/v1')
      mocks.entries.set(GENERAL_ENTRY, dumpSession(session({ clientId: 'somark-cli-js', accessToken: 'general-token' })))
      fs.mkdirSync(generalDir(), { recursive: true })
      fs.writeFileSync(path.join(generalDir(), 'somark-js.json'), JSON.stringify({ sessions: { 'somark-cli-js': 'cn' } }))

      await run('status', '--json')
      expect(lastJson()).toMatchObject({ authorized: false })
      await expect(run('parse', file())).rejects.toThrow('exit 2')
      expect(requests).toHaveLength(0)

      signIn()
      answer = parsed
      await run('parse', file())
      expect(sent(0)).toEqual({ url: 'https://somark.cn/api/v1/parse/sync', bearer: 'Bearer access-1', apiKey: null })
    })

    it('a logout leaves the general login and config alone, and the other way round', async () => {
      await runGeneral('config', 'set', 'api_key', 'sk-file')
      const generalConfig = fs.readFileSync(path.join(generalDir(), 'config.toml'), 'utf-8')
      mocks.entries.set(GENERAL_ENTRY, 'general-session')
      signIn()

      await run('logout')
      expect(mocks.entries.has(ENTRY)).toBe(false)
      expect(mocks.entries.get(GENERAL_ENTRY)).toBe('general-session')
      expect(fs.readFileSync(path.join(generalDir(), 'config.toml'), 'utf-8')).toBe(generalConfig)

      signIn()
      mocks.entries.delete(GENERAL_ENTRY)
      await runGeneral('logout')
      expect(mocks.entries.has(ENTRY)).toBe(true)
      expect(config()).toMatchObject({ tier: 'api', sessions: { [CLIENT_ID]: 'cn' } })
    })

    it('the general CLI does not see this login', async () => {
      signIn()
      await runGeneral('auth', 'status', '--output', 'json')
      expect(lastJson()).toMatchObject({ logged_in: false })
    })

    it('a failed general command points to the mode only when it is in use on this machine', async () => {
      await expect(runGeneral('parse', file())).rejects.toThrow('exit 2')
      expect(err.join('\n')).not.toContain(`--${mode}`)

      signIn()
      err = []
      await expect(runGeneral('parse', file())).rejects.toThrow('exit 2')
      expect(err.join('\n')).toContain(useFlag)
      expect(err.join('\n')).not.toContain(`--${other.mode}`)
      expect(requests).toHaveLength(0)
    })
  })

  describe('kept apart from the other platform', () => {
    const OTHER_ENTRY = `${other.service}/cn:${other.clientId}`
    const otherState = (): string => path.join(mocks.home, `.${other.service}`, `${other.service}.json`)
    const signInOther = (): void => {
      mocks.entries.set(OTHER_ENTRY, dumpSession(savedSession(other.clientId, { accessToken: 'other-token' })))
      fs.mkdirSync(path.dirname(otherState()), { recursive: true })
      fs.writeFileSync(otherState(), JSON.stringify({ sessions: { [other.clientId]: 'cn' }, tier: 'oxr' }))
    }

    it("does not use the other platform's login or tier", async () => {
      signInOther()
      await run('status', '--json')
      expect(lastJson()).toMatchObject({ mode, authorized: false, tier: 'api' })
      await expect(run('parse', file())).rejects.toThrow('exit 2')
      expect(requests).toHaveLength(0)

      signIn()
      answer = parsed
      await run('parse', file())
      expect(sent(0)).toEqual({ url: 'https://somark.cn/api/v1/parse/sync', bearer: 'Bearer access-1', apiKey: null })
    })

    it("changes nothing of the other platform's when it logs in, switches tiers and logs out", async () => {
      signInOther()
      const entry = mocks.entries.get(OTHER_ENTRY)
      const state = fs.readFileSync(otherState(), 'utf-8')

      answerLogin()
      await run('login', '--no-open')
      await run('use', 'private', '--url', 'https://ocr.example.com/api/v1')
      await run('logout')
      expect(mocks.entries.has(ENTRY)).toBe(false)
      expect(mocks.entries.get(OTHER_ENTRY)).toBe(entry)
      expect(fs.readFileSync(otherState(), 'utf-8')).toBe(state)

      await runAs(other.mode, 'status', '--json')
      expect(lastJson()).toMatchObject({ mode: other.mode, authorized: true, tier: 'oxr' })
    })

    it('a failed general command names both platforms when both are in use', async () => {
      signIn()
      signInOther()
      await expect(runGeneral('parse', file())).rejects.toThrow('exit 2')
      expect(err.join('\n')).toContain(useFlag)
      expect(err.join('\n')).toContain(other.useFlag)
    })
  })

  it('doctor names the platform and how to log in', async () => {
    await run('doctor')
    expect(out.join('\n')).toContain(title)
    expect([...out, ...err].join('\n')).toContain(`${command} login`)
    expect(process.exitCode).toBe(1)
  })
})

describe('the mode flag', () => {
  it('counts only as the first argument, and only once', async () => {
    const { connectorArgs } = await import('../src/connector/entry')
    const { DOUBAO, WORKBUDDY } = await import('../src/connector/host')
    expect(connectorArgs(['login'])).toEqual({ host: undefined, misplaced: undefined, rest: ['login'] })
    for (const [host, flag] of [[DOUBAO, '--doubao'], [WORKBUDDY, '--workbuddy']] as const) {
      expect(connectorArgs([flag, 'login'])).toEqual({ host, misplaced: undefined, rest: ['login'] })
      expect(connectorArgs(['login', flag])).toMatchObject({ host: undefined, misplaced: host })
      expect(connectorArgs(['--timeout', '5', flag, 'parse'])).toMatchObject({ host: undefined, misplaced: host })
      expect(connectorArgs([`${flag}=1`, 'login'])).toMatchObject({ host: undefined, misplaced: undefined })
      expect(connectorArgs([flag, flag, 'login'])).toMatchObject({ host, misplaced: host })
    }
    expect(connectorArgs(['--doubao', '--workbuddy', 'login'])).toMatchObject({ host: DOUBAO, misplaced: WORKBUDDY })
    expect(connectorArgs(['--workbuddy', 'login', '--doubao'])).toMatchObject({ host: WORKBUDDY, misplaced: DOUBAO })
  })
})
