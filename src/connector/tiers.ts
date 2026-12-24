/**
 * The connector modes' three tiers. Every tier needs the official login first; the tier only decides where requests go.
 *   api      the official API the login returned, with the session token
 *   oxr      the OXR Free API of the login's site (10 MB / 20 pages / 8 formats), without a credential
 *   private  the address the user set with `use private --url`, without a credential
 * There is no API key anywhere: no option, no environment variable, no config value.
 */
import type { SessionManager } from '../auth/session-manager.js'
import type { Session } from '../auth/session.js'
import { isLoopbackUrl, parseUrl } from '../auth/sites.js'
import type { State, StateFile } from '../auth/state.js'
import { tr } from '../auth/locale.js'
import { isOfficialHostName, isOxrEndpoint, oxrBaseUrl } from '../config.js'
import { SoMarkError } from '../errors.js'
import type { ConnectorHost } from './host.js'

export type Tier = 'api' | 'oxr' | 'private'

export const TIERS = ['api', 'oxr', 'private'] as const satisfies readonly Tier[]
export const DEFAULT_TIER: Tier = 'api'

/**
 * Whether requests to the OXR Free API carry the session token. False while it is anonymous. Set it to true
 * once the backend accepts the official session on free-oxr.
 */
export const OXR_ACCEPTS_SESSION = false

/** What to suggest when a file is over the OXR Free API's limits. */
export function oxrLimitHint(host: ConnectorHost): string {
  return `Switch tiers only if the user asks: ${host.command} use api`
}

/** The mode's settings, kept next to the session bookkeeping in the host's folder. */
export interface ConnectorState extends State {
  /** The tier requests go to. Missing means api. */
  tier?: Tier
  /** The private deployment's API address, set by `use private --url`. */
  privateBaseUrl?: string
}

/** The tier is not set up: a usage problem, exit code 3. */
export class TierConfigError extends SoMarkError {
  constructor(message: string) {
    super(message, -1)
    this.name = 'TierConfigError'
  }
}

export function readState(sessions: SessionManager): ConnectorState {
  return sessions.state.read() as ConnectorState
}

function stripSlashes(url: string): string {
  return url.replace(/\/+$/, '')
}

export function normalizeTier(value: string | undefined): Tier | undefined {
  const choice = String(value ?? '').trim().toLowerCase()
  return (TIERS as readonly string[]).includes(choice) ? (choice as Tier) : undefined
}

export function currentTier(state: ConnectorState): Tier {
  return normalizeTier(state.tier) ?? DEFAULT_TIER
}

export function hostOf(url: string | undefined): string {
  return parseUrl(url)?.host ?? ''
}

export interface PrivateUrl {
  /** Without trailing slashes. */
  url: string
  host: string
  /** Plain http to a host other than this machine: the documents travel unencrypted. */
  plaintext: boolean
}

/**
 * Check an address for `use private --url`. Whether it is the right server is the user's responsibility;
 * this only refuses what cannot be a private deployment.
 */
export function checkPrivateUrl(host: ConnectorHost, value: string): PrivateUrl {
  const text = String(value ?? '').trim()
  const url = parseUrl(text)
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new TierConfigError(tr(
      `私有地址无效：${text || '(空)'}。需要 http:// 或 https:// 开头的完整地址，例如 https://ocr.example.com/api/v1`,
      `Invalid private address: ${text || '(empty)'}. Give a full http:// or https:// address, such as https://ocr.example.com/api/v1`,
    ))
  }
  if (url.search || url.hash) {
    throw new TierConfigError(tr('私有地址不能带 ? 或 # 部分', 'The private address cannot have a ? or # part.'))
  }
  const normalized = stripSlashes(url.href)
  if (isOxrEndpoint(normalized)) {
    throw new TierConfigError(tr(`这是 SoMark 免费档的地址，请运行：${host.command} use oxr`, `This is the OXR Free API. Run: ${host.command} use oxr`))
  }
  if (isOfficialHostName(normalized)) {
    throw new TierConfigError(tr(`这是 SoMark 官网的地址，请运行：${host.command} use api`, `This is the official SoMark API. Run: ${host.command} use api`))
  }
  return { url: normalized, host: url.host, plaintext: url.protocol === 'http:' && !isLoopbackUrl(normalized) }
}

/** Where one request goes, and whether it carries the session token. */
export interface Destination {
  tier: Tier
  baseUrl: string
  host: string
  sendSession: boolean
}

export function resolveDestination(host: ConnectorHost, state: ConnectorState, session: Session): Destination {
  const tier = currentTier(state)
  if (tier === 'oxr') {
    const baseUrl = oxrBaseUrl(session.site)
    return { tier, baseUrl, host: hostOf(baseUrl), sendSession: OXR_ACCEPTS_SESSION }
  }
  if (tier === 'private') {
    const saved = state.privateBaseUrl
    if (!saved) {
      throw new TierConfigError(tr(
        `当前是私有化档，但还没有配置私有地址。请运行：${host.command} use private --url <地址>，或 ${host.command} use api`,
        `The private tier is selected but no address is set. Run: ${host.command} use private --url <address>, or ${host.command} use api`,
      ))
    }
    // Checked again: the settings file may have been edited by hand.
    const target = checkPrivateUrl(host, saved)
    return { tier, baseUrl: target.url, host: target.host, sendSession: false }
  }
  return { tier, baseUrl: session.baseUrl, host: hostOf(session.baseUrl), sendSession: true }
}

export function setTier(file: StateFile, tier: Tier, privateBaseUrl?: string): void {
  file.update(state => {
    const settings = state as ConnectorState
    settings.tier = tier
    if (privateBaseUrl !== undefined) settings.privateBaseUrl = privateBaseUrl
  })
}

export function tierLabel(tier: Tier): string {
  switch (tier) {
    case 'oxr':
      return tr('免费档（oxr）', 'OXR Free API (oxr)')
    case 'private':
      return tr('私有化档（private）', 'private tier (private)')
    default:
      return tr('官网档（api）', 'official tier (api)')
  }
}
