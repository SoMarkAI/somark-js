import { Command } from 'commander'
import chalk from 'chalk'
import { tr } from '../../auth/locale.js'
import type { Session } from '../../auth/session.js'
import { examples } from '../../cli/help.js'
import { printWarning } from '../../cli/output.js'
import { oxrBaseUrl } from '../../config.js'
import { hostDir, hostSessions, openHostStore, type ConnectorHost } from '../host.js'
import { savedSession } from '../runtime.js'
import { openLoginStore } from '../store.js'
import { currentTier, hostOf, readState, tierLabel } from '../tiers.js'

export function registerDoctorCommand(program: Command, host: ConnectorHost): void {
  program
    .command('doctor')
    .description('Check Node.js, the credential store, the login, the tier and the network')
    .addHelpText('after', examples(`${host.command} doctor`))
    .action(() => runChecks(host))
}

async function runChecks(host: ConnectorHost): Promise<void> {
  const { command } = host
  console.log(chalk.bold(`SoMark Doctor (${host.name})\n`))
  let ok = true

  const [major] = process.versions.node.split('.').map(Number)
  if (major >= 18) {
    console.log(chalk.green(`✓ Node.js ${process.versions.node}`))
  } else {
    ok = false
    console.error(chalk.red(`✗ Node.js ${process.versions.node} (>=18 required)`))
  }

  try {
    await import('@hyzyla/pdfium')
    console.log(chalk.green(`✓ ${tr('PDF 页数检查可用（免费档需要）', 'PDF page counting available (needed by the OXR Free API)')}`))
  } catch {
    printWarning(tr('@hyzyla/pdfium 不可用，免费档无法检查 PDF 页数', '@hyzyla/pdfium is unavailable: PDF pages cannot be counted for the OXR Free API'))
  }

  const sessions = hostSessions(host, { readOnly: true })
  let session: Session | undefined
  let readable = true
  try {
    const { folder } = await openLoginStore(host.service, hostDir(host))
    ;(await openHostStore(host, { readOnly: true })).load('cn', host.clientId)
    session = await savedSession(sessions)
    console.log(chalk.green(`✓ ${folder
      ? tr(`没有桌面密钥服务，登录保存在仅本人可读的文件中：${folder}`, `No desktop keyring: the login is kept in files that only you can read: ${folder}`)
      : tr('系统凭据库可用', 'System credential store available')}`))
  } catch (err) {
    ok = readable = false
    console.error(chalk.red(`✗ ${(err as Error).message}`))
  }

  if (session) {
    console.log(chalk.green(`✓ ${tr(`已登录（站点 ${session.site}，项目 ${session.projectName}）`, `Logged in (site ${session.site}, project ${session.projectName})`)}`))
  } else if (readable) {
    ok = false
    printWarning(tr(`尚未登录：${command} login`, `Not logged in: ${command} login`))
  }

  const state = readState(sessions)
  const tier = currentTier(state)
  const target = tier === 'api'
    ? session?.baseUrl
    : tier === 'oxr'
      ? oxrBaseUrl(session?.site)
      : state.privateBaseUrl
  console.log(tr(`档位：${tierLabel(tier)}`, `Tier: ${tierLabel(tier)}`) + (target ? ` · ${hostOf(target)}` : ''))
  if (target) {
    // Reachability only: no credential, no document.
    try {
      const origin = new URL(target).origin
      const res = await fetch(origin, { method: 'HEAD', signal: AbortSignal.timeout(5000) })
      console.log(chalk.green(`✓ ${hostOf(target)} ${tr('可连接', 'reachable')} (${res.status})`))
    } catch (e) {
      ok = false
      console.error(chalk.red(`✗ ${hostOf(target)} ${tr('无法连接', 'unreachable')}: ${(e as Error).message}`))
    }
  } else if (tier === 'private') {
    ok = false
    printWarning(tr(`私有化档还没有配置地址：${command} use private --url <地址>`, `No private address: ${command} use private --url <address>`))
  }

  if (!ok) process.exitCode = 1
}
