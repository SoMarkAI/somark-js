/** Builds the client a connector-mode command uses: the login first, then the tier decides the address and the credential. */
import type { Command } from 'commander'
import { AuthUnavailableError, SessionExpiredError, SessionStoreError } from '../auth/errors.js'
import { text, tr } from '../auth/locale.js'
import type { SessionManager } from '../auth/session-manager.js'
import type { Session } from '../auth/session.js'
import { siteFromStored, type Site } from '../auth/sites.js'
import type { CommandContext, Purpose } from '../cli/context.js'
import { enforceOxrInputLimits } from '../config.js'
import { AuthenticationError, ConnectionError, InvalidParamError } from '../errors.js'
import { ConnectorClient } from './client.js'
import { NotLoggedInError } from './errors.js'
import { hostSessions, type ConnectorHost } from './host.js'
import {
  currentTier,
  hostOf,
  oxrLimitHint,
  readState,
  resolveDestination,
  tierLabel,
  TierConfigError,
  type Destination,
} from './tiers.js'

export function timeoutOption(cmd: Command): number | undefined {
  const value = Number(cmd.optsWithGlobals().timeout)
  return Number.isFinite(value) && value > 0 ? value : undefined
}

export function notLoggedIn(sessions: SessionManager): NotLoggedInError {
  return new NotLoggedInError(tr(
    `尚未登录 SoMark。${text(sessions.app.loginAgain)}`,
    `Not logged in to SoMark. ${text(sessions.app.loginAgain)}`,
  ))
}

/**
 * The saved login, or undefined when there is none or it has expired. Throws SessionStoreError when there should be
 * one but the credential store cannot be read: that is not the same as "not logged in", and the user gets the reason.
 */
export async function savedSession(sessions: SessionManager): Promise<Session | undefined> {
  const session = await sessions.load()
  const site = sessions.state.read().sessions?.[sessions.app.clientId]
  if (!session && site) await sessions.requireStore(siteFromStored(site) as Site)
  return session
}

/** The saved login. Every tier needs it. */
export async function requireSession(sessions: SessionManager): Promise<Session> {
  const session = await savedSession(sessions)
  if (!session) throw notLoggedIn(sessions)
  return session
}

/**
 * A client for the current tier. The session token goes only to the official API the login returned; the
 * OXR Free API and a private deployment get no credential. One notice line goes to stderr: stdout carries the result.
 */
export async function makeClient(host: ConnectorHost, cmd: Command, purpose: Purpose): Promise<ConnectorClient> {
  const sessions = hostSessions(host)
  const session = await requireSession(sessions)
  let destination: Destination = resolveDestination(host, readState(sessions), session)
  if (purpose === 'usage' && destination.tier === 'oxr') {
    destination = { tier: 'api', baseUrl: session.baseUrl, host: hostOf(session.baseUrl), sendSession: true }
    console.error(tr(
      '当前是免费档，免费档不消耗账户余额。下面是 SoMark 账户的余额和用量。',
      'The OXR Free API is in use and does not draw on the account. Below are the SoMark account balance and usage.',
    ))
  }
  console.error(`[${host.command}] ${tierLabel(destination.tier)} · ${destination.host}`)

  const options = { baseUrl: destination.baseUrl, timeout: timeoutOption(cmd) }
  if (!destination.sendSession) return new ConnectorClient(host, options)
  return new ConnectorClient(host, options, {
    accessToken: () => sessions.accessToken(session),
    recover: rejected => sessions.recover(session, rejected),
    expiredMessage: () => sessions.expiredMessage(),
  })
}

/** Exit code 2: the login or the connection needs attention, not the document. */
export function isCredentialOrConnectionError(err: unknown): boolean {
  return (
    err instanceof AuthenticationError ||
    err instanceof ConnectionError ||
    err instanceof SessionExpiredError ||
    err instanceof SessionStoreError ||
    err instanceof AuthUnavailableError ||
    err instanceof NotLoggedInError
  )
}

/** 0 success, 1 other failure, 2 login or connection, 3 usage error (bad arguments, tier not set up). */
export function exitCodeFor(err: unknown): number {
  if (err instanceof TierConfigError) return 3
  if (isCredentialOrConnectionError(err)) return 2
  return 1
}

/** For usage: a bad date or filter is the caller's mistake. */
export function usageExitCodeFor(err: unknown): number {
  if (err instanceof InvalidParamError) return 3
  return exitCodeFor(err)
}

/** Parse and usage are the somark CLI's own commands, run with this mode's client and exit codes. */
export function connectorContext(host: ConnectorHost): CommandContext {
  return {
    command: host.command,
    makeClient: (cmd, purpose) => makeClient(host, cmd, purpose),
    // All files of a batch, before the first one is sent.
    async checkFiles(files) {
      if (currentTier(readState(hostSessions(host))) === 'oxr') await enforceOxrInputLimits(files, oxrLimitHint(host))
    },
    parseExitCode: exitCodeFor,
    usageExitCode: usageExitCodeFor,
  }
}
