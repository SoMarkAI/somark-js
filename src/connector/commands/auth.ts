import { Command } from 'commander'
import chalk from 'chalk'
import { tr } from '../../auth/locale.js'
import type { LogoutResult, SessionManager } from '../../auth/session-manager.js'
import type { Session } from '../../auth/session.js'
import { siteFromStored } from '../../auth/sites.js'
import { examples } from '../../cli/help.js'
import { oxrBaseUrl } from '../../config.js'
import { hostSessions, openHostStore, type ConnectorHost } from '../host.js'
import { savedSession } from '../runtime.js'
import { currentTier, hostOf, OXR_ACCEPTS_SESSION, readState, tierLabel, type ConnectorState, type Tier } from '../tiers.js'
import { registerAuthWaitCommand } from './login.js'

export function registerAuthCommands(program: Command, host: ConnectorHost): void {
  const { command } = host
  const auth = program.command('auth').description('Login status, waiting for a browser approval, logout')

  for (const parent of [program, auth]) {
    parent
      .command('status')
      .description('Whether this machine is logged in, and which tier requests go to. Never prints a token')
      .option('--json', 'One line of JSON. "authorized" is true when the SoMark login is valid')
      .addHelpText('after', examples(`${command} status`, `${command} status --json`))
      .action((opts: { json?: boolean }) => showStatus(host, opts))
  }
  registerAuthWaitCommand(auth, host)
  for (const parent of [program, auth]) {
    parent
      .command('logout')
      .description('Revoke the SoMark login on the server and remove it from this machine. The tier stays')
      .action(() => logout(host))
  }
}

export interface StatusPayload {
  /** "doubao" or "workbuddy": a status line without it did not come from a connector mode. */
  mode: string
  authorized: boolean
  tier: Tier
  site: string | null
  project_id: string | null
  project_name: string | null
  /** Where requests of the current tier go. Only the host, never a full address. */
  host: string | null
  /** Whether requests of the current tier carry the login token. */
  sends_login: boolean
  session_expires_at: string | null
  pending_login: boolean
  /** Why the login or the current tier cannot be used, when it cannot. */
  problem: string | null
}

export function statusPayload(
  connector: ConnectorHost,
  state: ConnectorState,
  session: Session | undefined,
  pendingLogin: boolean,
  /** Why the login could not be read, when it could not. */
  unreadable?: string,
): StatusPayload {
  const { command } = connector
  const tier = currentTier(state)
  let host: string | null = null
  let problem: string | null = null
  let sendsLogin = false
  if (tier === 'api') {
    host = session ? hostOf(session.baseUrl) : null
    sendsLogin = true
  } else if (tier === 'oxr') {
    host = hostOf(oxrBaseUrl(session?.site))
    sendsLogin = OXR_ACCEPTS_SESSION
  } else {
    host = state.privateBaseUrl ? hostOf(state.privateBaseUrl) || null : null
    if (!host) problem = tr(`私有化档还没有配置地址：${command} use private --url <地址>`, `No private address: ${command} use private --url <address>`)
  }
  if (unreadable) problem = unreadable
  else if (!session) problem = tr(`尚未登录：${command} login`, `Not logged in: ${command} login`)
  return {
    mode: connector.mode,
    authorized: session !== undefined,
    tier,
    site: session?.site ?? null,
    project_id: session?.projectId ?? null,
    project_name: session?.projectName ?? null,
    host,
    sends_login: session !== undefined && sendsLogin,
    session_expires_at: session ? new Date(session.sessionExpiresAt * 1000).toISOString() : null,
    pending_login: pendingLogin,
    problem,
  }
}

/**
 * Local only, no network, and changes nothing: the platform runs this to decide whether to show "connected". Without a
 * login the exit code is the platform's `loggedOutStatusCode`. A login that cannot be read is an error on every
 * platform: exit code 2 and the reason on stderr. The output is complete either way.
 */
async function showStatus(host: ConnectorHost, opts: { json?: boolean }): Promise<void> {
  const { command } = host
  const sessions = hostSessions(host, { readOnly: true })
  let session: Session | undefined
  let unreadable: string | undefined
  try {
    session = await savedSession(sessions)
  } catch (err) {
    unreadable = (err as Error).message
  }
  let pending = false
  try {
    pending = !session && (await sessions.loadPending()) !== undefined
  } catch {
    pending = false
  }
  const payload = statusPayload(host, readState(sessions), session, pending, unreadable)
  if (unreadable) {
    console.error(chalk.red(`✗ ${unreadable}`))
    process.exitCode = 2
  } else if (!session) {
    process.exitCode = host.loggedOutStatusCode
  }

  if (opts.json) {
    console.log(JSON.stringify(payload))
    return
  }
  console.log(`mode=${payload.mode}`)
  console.log(`authorized=${payload.authorized}`)
  console.log(`tier=${payload.tier}`)
  if (session) {
    console.log(tr(`已登录 · 站点 ${session.site} · 账号 ${session.accountLabel}`, `Logged in · site ${session.site} · account ${session.accountLabel}`))
    console.log(tr(`项目：${session.projectName}（${session.projectId}）`, `Project: ${session.projectName} (${session.projectId})`))
    console.log(tr(`登录有效期至：${payload.session_expires_at}`, `Login valid until: ${payload.session_expires_at}`))
  } else if (pending) {
    console.log(tr(`有一个登录在等待浏览器确认：${command} auth wait`, `A login is waiting for browser approval: ${command} auth wait`))
  }
  console.log(tr(`档位：${tierLabel(payload.tier)}`, `Tier: ${tierLabel(payload.tier)}`) + (payload.host ? ` · ${payload.host}` : ''))
  if (payload.problem) console.log(chalk.yellow(payload.problem))
}

/** WorkBuddy stops a logout after 30 seconds. */
const LOGOUT_LIMIT_MS = 20_000

/** Only this mode's login. Another mode's login, and the general somark CLI's login and config file, are not touched. */
async function logout(host: ConnectorHost): Promise<void> {
  const sessions = hostSessions(host)
  await sessions.clearPending()
  const finished = await Promise.race([
    sessions.logout(),
    new Promise<undefined>(resolve => setTimeout(resolve, LOGOUT_LIMIT_MS, undefined).unref()),
  ])
  report(finished ?? (await removeLogin(host, sessions)))
  // The attempt that ran out of time is still waiting and would keep this process running.
  if (!finished) process.exit()
}

/**
 * The login is gone from this machine even when the server does not answer. `SessionManager.logout` waits its turn
 * while another command renews the login, and with a silent server that takes longer than a logout may.
 */
async function removeLogin(host: ConnectorHost, sessions: SessionManager): Promise<LogoutResult> {
  const { clientId } = host
  const site = sessions.state.read().sessions?.[clientId]
  let removed = true
  try {
    if (site) (await openHostStore(host)).delete(siteFromStored(site), clientId)
  } catch {
    removed = false
  }
  sessions.state.update(state => {
    delete state.sessions?.[clientId]
  })
  return { hadSession: true, revoked: false, removed }
}

function report({ hadSession, revoked, removed }: LogoutResult): void {
  if (!hadSession) {
    console.log(tr('本机没有 SoMark 登录', 'No SoMark login on this machine'))
    return
  }
  if (removed) {
    console.log(chalk.green(`✓ ${tr('已退出 SoMark 登录。档位设置保留，重新登录后继续使用', 'Logged out of SoMark. The tier setting stays for the next login')}`))
  } else {
    process.exitCode = 1
    console.error(chalk.red(`✗ ${tr(
      '无法删除系统凭据库中的登录记录。已停用该记录',
      'The session could not be removed from the system credential store. The CLI will not use it again.',
    )}`))
  }
  if (!revoked) {
    console.log(tr('无法确认服务端是否已撤销授权。请在工作台检查授权状态，必要时手动撤销', 'Server-side revocation was not confirmed. Revoke it in the workbench.'))
  }
}
