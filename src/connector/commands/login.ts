import { Command } from 'commander'
import chalk from 'chalk'
import { PendingAuthorization, startAuthorization, waitForApproval } from '../../auth/browser-auth.js'
import { deviceLabel } from '../../auth/device.js'
import { BrowserAuthError } from '../../auth/errors.js'
import { tr } from '../../auth/locale.js'
import type { SessionManager } from '../../auth/session-manager.js'
import type { Session } from '../../auth/session.js'
import { normalizeSite, resolveAuthOrigin, siteForUrl, type Site } from '../../auth/sites.js'
import { examples } from '../../cli/help.js'
import { hostDir, hostSessions, type ConnectorHost } from '../host.js'
import { exitCodeFor } from '../runtime.js'
import { openLoginStore } from '../store.js'
import { currentTier, readState, setTier, tierLabel, TierConfigError } from '../tiers.js'

interface LoginOptions {
  region?: string
  open: boolean
  wait: boolean
  force?: boolean
  deviceLabel?: string
}

export function registerLoginCommand(program: Command, host: ConnectorHost): void {
  const { command } = host
  program
    .command('login')
    .description('Log in to SoMark in the browser. Every tier needs this login')
    .option('--region <site>', 'Official site: cn (somark.cn, mainland China; default) or global (somark.ai, outside mainland China)')
    .option('--no-open', "Don't open the authorization page")
    .option('--no-wait', `Print the link and code, then return. Finish with: ${command} auth wait`)
    .option('--force', 'Log in again even when already logged in (for example, to choose another project)')
    .option('--device-label <name>', "Name shown in the authorization list. Defaults to this machine's name")
    .addHelpText('after', examples(
      `${command} login`,
      `${command} login --region global`,
      `${command} login --no-wait   # then: ${command} auth wait --timeout 5m`,
      `${command} login --force`,
    ))
    .action(async (opts: LoginOptions) => {
      try {
        await login(host, opts)
      } catch (err) {
        console.error(chalk.red(`✗ ${(err as Error).message}`))
        process.exit(err instanceof TierConfigError ? 3 : Math.max(2, exitCodeFor(err)))
      }
    })
}

export function registerAuthWaitCommand(auth: Command, host: ConnectorHost): void {
  const { command } = host
  auth
    .command('wait')
    .description(`Wait for the browser approval of a login started with: ${command} login --no-wait`)
    .option('--timeout <duration>', 'How long to wait: 300, 300s or 5m. At most until the request expires', '5m')
    .addHelpText('after', examples(`${command} auth wait`, `${command} auth wait --timeout 10m`))
    .action(async (opts: { timeout: string }, cmd: Command) => {
      try {
        // The program has its own --timeout, and commander gives it the value even when it follows "auth wait".
        const given = cmd.getOptionValueSourceWithGlobals('timeout') === 'cli'
        await waitForPending(host, given ? String(cmd.optsWithGlobals().timeout) : opts.timeout)
      } catch (err) {
        console.error(chalk.red(`✗ ${(err as Error).message}`))
        process.exit(err instanceof TierConfigError ? 3 : Math.max(2, exitCodeFor(err)))
      }
    })
}

async function login(host: ConnectorHost, opts: LoginOptions): Promise<void> {
  const { command } = host
  const sessions = hostSessions(host)
  const existing = await sessions.load()
  // Without --region, stay on the site of the current login.
  const site = resolveSite(opts.region, existing?.site)
  if (existing && existing.site === site && !opts.force) {
    console.log(chalk.green(`✓ ${tr('已登录，无需重复登录', 'Already logged in')}`))
    printSession(sessions, existing)
    console.log(tr(`要重新登录（例如换项目），请运行：${command} login --force`, `To log in again (for example, to change project), run: ${command} login --force`))
    return
  }

  const origin = resolveAuthOrigin(site)
  await requireCredentialStore(sessions, siteForUrl(origin))
  const label = deviceLabel(opts.deviceLabel, sessions.state.read().deviceLabel)
  if (opts.deviceLabel && label) {
    sessions.state.update(state => {
      state.deviceLabel = label
    })
  }
  const pending = await startAuthorization({
    app: sessions.app,
    origin,
    deviceLabel: label,
    deviceId: sessions.state.deviceId(),
  })

  if (!opts.wait) {
    await sessions.savePending(pending)
    await showAuthorization(pending, opts.open)
    console.log('status=authorization_required')
    console.log(tr(
      `请在浏览器中核对验证码并确认授权，然后运行：${command} auth wait`,
      `Check the code in the browser and approve, then run: ${command} auth wait`,
    ))
    return
  }

  await sessions.clearPending()
  await showAuthorization(pending, opts.open)
  console.log('waiting for browser approval')
  await finish(host, sessions, pending, await waitForApproval(pending))
}

async function waitForPending(host: ConnectorHost, timeoutText: string): Promise<void> {
  const { command } = host
  const seconds = parseDuration(timeoutText)
  const sessions = hostSessions(host)
  const pending = await sessions.loadPending()
  if (!pending) {
    const session = await sessions.load()
    if (session) {
      console.log(chalk.green(`✓ ${tr('已登录', 'Logged in')}`))
      printSession(sessions, session)
      return
    }
    throw new BrowserAuthError(tr(
      `没有等待中的登录，或它已过期。请运行：${command} login`,
      `No login is waiting, or it has expired. Run: ${command} login`,
    ))
  }

  printAuthorization(pending)
  console.log('waiting for browser approval')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), seconds * 1000)
  try {
    const draft = await waitForApproval(pending, { signal: controller.signal })
    await finish(host, sessions, pending, draft)
  } catch (err) {
    if (controller.signal.aborted && Date.now() < pending.expiresAt) {
      throw new BrowserAuthError(tr(
        `还没有完成授权。请在浏览器中确认后再运行：${command} auth wait`,
        `Not approved yet. Approve in the browser, then run again: ${command} auth wait`,
      ))
    }
    // Cancelled, expired or refused: this request is finished.
    await sessions.clearPending()
    throw err
  } finally {
    clearTimeout(timer)
  }
}

async function finish(
  host: ConnectorHost,
  sessions: SessionManager,
  pending: PendingAuthorization,
  draft: Awaited<ReturnType<typeof waitForApproval>>,
): Promise<void> {
  const site = siteForUrl(pending.origin)
  const { session, previousRevoked } = await sessions.complete(draft, site)
  await sessions.clearPending()
  // The first login starts on the official tier. A tier the user chose before stays.
  if (!readState(sessions).tier) setTier(sessions.state, 'api')

  console.log(chalk.green(`✓ ${tr('已登录', 'Logged in')}`))
  printSession(sessions, session)
  const { folder } = await openLoginStore(host.service, hostDir(host))
  if (folder) {
    console.log(tr(
      `本机没有桌面密钥服务，登录保存在仅本人可读的文件中：${folder}`,
      `This machine has no desktop keyring. The login is kept in files that only you can read: ${folder}`,
    ))
  }
  if (!previousRevoked) {
    console.log(tr(
      '无法确认原应用授权是否已撤销。请在工作台检查并撤销原授权',
      'The previous application authorization could not be revoked on the server. Revoke it in the workbench.',
    ))
  }
}

function printSession(sessions: SessionManager, session: Session): void {
  const tier = currentTier(readState(sessions))
  console.log(tr(`站点：${session.site}`, `Site: ${session.site}`))
  console.log(tr(`账号：${session.accountLabel}`, `Account: ${session.accountLabel}`))
  console.log(tr(`项目：${session.projectName}（${session.projectId}）`, `Project: ${session.projectName} (${session.projectId})`))
  console.log(tr(`当前档位：${tierLabel(tier)}`, `Tier: ${tierLabel(tier)}`))
}

/** The connector platforms serve Chinese users first: the China site unless --region or the current login says otherwise. */
function resolveSite(region: string | undefined, current: string | undefined): Site {
  if (!region?.trim()) return current === 'global' ? 'global' : 'cn'
  const site = normalizeSite(region)
  if (!site) throw new TierConfigError('Invalid region. Use --region cn or --region global')
  return site
}

/** 300, 300s or 5m. */
export function parseDuration(value: string): number {
  const match = /^\s*(\d+)\s*([sm]?)\s*$/i.exec(value ?? '')
  const amount = match ? Number(match[1]) * (match[2].toLowerCase() === 'm' ? 60 : 1) : NaN
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new TierConfigError(tr(`无效的等待时间：${value}。例如 300、300s 或 5m`, `Invalid duration: ${value}. Use 300, 300s or 5m.`))
  }
  return amount
}

async function requireCredentialStore(sessions: SessionManager, site: Site): Promise<void> {
  try {
    await sessions.requireStore(site)
  } catch (err) {
    const reason = (err as Error).message
    throw new BrowserAuthError(tr(
      `无法保存登录。${reason}。请检查 Windows 凭据管理器、macOS 钥匙串或 Linux 桌面密钥服务后重试`,
      `The login cannot be saved. ${reason}. Check Windows Credential Manager, the macOS Keychain or the Linux desktop keyring, then retry.`,
    ))
  }
}

/** The link also stands alone on a line: the platforms ask for white space on both sides of it. */
function printAuthorization(pending: PendingAuthorization): void {
  console.log(`verification_code=${pending.verificationCode}`)
  console.log(`verification_uri=${pending.verificationUri}`)
  console.log(pending.verificationUri)
}

async function showAuthorization(pending: PendingAuthorization, openBrowser: boolean): Promise<void> {
  printAuthorization(pending)
  if (!openBrowser) return
  try {
    const { default: open } = await import('open')
    await open(pending.verificationUri)
  } catch {
    // The link above still works in any browser.
  }
}
