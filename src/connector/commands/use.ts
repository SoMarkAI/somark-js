import { Command } from 'commander'
import chalk from 'chalk'
import { tr } from '../../auth/locale.js'
import { examples } from '../../cli/help.js'
import { oxrBaseUrl } from '../../config.js'
import { hostSessions, type ConnectorHost } from '../host.js'
import { exitCodeFor, requireSession, savedSession } from '../runtime.js'
import {
  checkPrivateUrl,
  currentTier,
  hostOf,
  normalizeTier,
  readState,
  setTier,
  tierLabel,
  TierConfigError,
} from '../tiers.js'

export function registerUseCommand(program: Command, connector: ConnectorHost): void {
  const { command } = connector
  program
    .command('use [tier]')
    .description('Show the tier, or switch among api / oxr / private. Every tier needs the SoMark login. Switching keeps the login')
    .option('--url <address>', 'With private: the private deployment\'s API address. Documents are sent there; the address is your responsibility')
    .addHelpText('after', examples(
      `${command} use`,
      `${command} use api`,
      `${command} use oxr`,
      `${command} use private --url https://ocr.example.com/api/v1`,
      `${command} use private`,
    ))
    .action(async (requested: string | undefined, opts: { url?: string }) => {
      try {
        await use(connector, requested, opts.url)
      } catch (err) {
        console.error(chalk.red(`✗ ${(err as Error).message}`))
        process.exit(exitCodeFor(err))
      }
    })
}

async function use(connector: ConnectorHost, requested: string | undefined, url: string | undefined): Promise<void> {
  const { command } = connector
  const sessions = hostSessions(connector)
  if (requested === undefined) {
    if (url !== undefined) throw new TierConfigError(tr('--url 只能和 private 一起用', '--url goes only with private'))
    await show(connector)
    return
  }
  const tier = normalizeTier(requested)
  if (!tier) throw new TierConfigError(tr(`未知档位：${requested}。可选：api | oxr | private`, `Unknown tier '${requested}'. Use: api | oxr | private`))
  if (url !== undefined && tier !== 'private') {
    throw new TierConfigError(tr('--url 只能和 private 一起用', '--url goes only with private'))
  }
  // Every tier needs the official login: check it before changing anything.
  const session = await requireSession(sessions)

  if (tier === 'private') {
    const saved = readState(sessions).privateBaseUrl
    if (url === undefined && !saved) {
      throw new TierConfigError(tr(
        `还没有配置私有地址。请运行：${command} use private --url <地址>`,
        `No private address yet. Run: ${command} use private --url <address>`,
      ))
    }
    const target = checkPrivateUrl(connector, url ?? saved ?? '')
    setTier(sessions.state, 'private', target.url)
    console.log(chalk.green(`✓ ${tr('已切换到', 'Switched to')} ${tierLabel('private')}`))
    console.log('tier=private')
    console.log(`host=${target.host}`)
    console.log(tr(
      `解析的文件将发送到 ${target.host}。该地址是否正确、数据是否安全，由您自行负责。请求不携带 SoMark 登录凭据。`,
      `Documents will be sent to ${target.host}. Whether this address is right and the data safe is your responsibility. Requests do not carry the SoMark login.`,
    ))
    if (target.plaintext) {
      console.log(chalk.yellow(tr(
        '注意：这是 http 地址，文件会以明文传输。',
        'Warning: this is an http address. Documents travel unencrypted.',
      )))
    }
    return
  }

  setTier(sessions.state, tier)
  const host = tier === 'oxr' ? hostOf(oxrBaseUrl(session.site)) : hostOf(session.baseUrl)
  console.log(chalk.green(`✓ ${tr('已切换到', 'Switched to')} ${tierLabel(tier)}`))
  console.log(`tier=${tier}`)
  console.log(`host=${host}`)
  if (tier === 'oxr') {
    console.log(tr(
      '免费档限制：单个文件不超过 10 MB、20 页，仅支持 PDF 和常见图片（png、jpg、jpeg、bmp、tif、tiff、webp）。',
      'OXR Free API limits: up to 10 MB and 20 pages per file; PDF and images only (png, jpg, jpeg, bmp, tif, tiff, webp).',
    ))
  }
}

async function show(connector: ConnectorHost): Promise<void> {
  const { command } = connector
  const sessions = hostSessions(connector)
  const state = readState(sessions)
  const tier = currentTier(state)
  const session = await savedSession(sessions)
  let host = ''
  if (tier === 'api') host = session ? hostOf(session.baseUrl) : ''
  else if (tier === 'oxr') host = hostOf(oxrBaseUrl(session?.site))
  else host = state.privateBaseUrl ? hostOf(state.privateBaseUrl) : ''
  console.log(`tier=${tier}`)
  console.log(`host=${host || '(not set)'}`)
  console.log(tr(`当前档位：${tierLabel(tier)}`, `Tier: ${tierLabel(tier)}`))
  if (!session) console.log(chalk.yellow(tr(`尚未登录，所有档位都需要先登录：${command} login`, `Not logged in. Every tier needs the login: ${command} login`)))
}
