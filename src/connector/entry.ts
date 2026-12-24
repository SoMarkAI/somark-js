/** Starts `somark --doubao` or `somark --workbuddy`. The environment is cleaned before any command of the mode runs. */
import { HOSTS, type ConnectorHost } from './host.js'

/** Variables these modes may read: the display language. Nothing that decides an address or a credential. */
const KEPT = new Set(['SOMARK_LANG'])

/**
 * Remove every SOMARK_* variable these modes must not read: API keys, base URLs, client ids, device labels and
 * the rest. Removing them here holds for shared code too, whatever it reads later. A development build also
 * keeps SOMARK_AUTH_ORIGIN, to log in against a test deployment; a release build talks to the official sites only.
 */
export function scrubEnvironment(env: NodeJS.ProcessEnv = process.env): void {
  for (const name of Object.keys(env)) {
    const upper = name.toUpperCase()
    if (!upper.startsWith('SOMARK_') || KEPT.has(upper)) continue
    if (__DEV_BUILD__ && upper === 'SOMARK_AUTH_ORIGIN') continue
    delete env[name]
  }
}

export interface ConnectorArgs {
  /** The mode the command runs in. Undefined for the general CLI. */
  host?: ConnectorHost
  /** A mode flag that stands anywhere but first: the command is refused. */
  misplaced?: ConnectorHost
  rest: string[]
}

/** Where a mode flag may stand: first, right after `somark`, and only one of them. */
export function connectorArgs(args: string[]): ConnectorArgs {
  const host = HOSTS.find(candidate => candidate.flag === args[0])
  const rest = host ? args.slice(1) : args
  return { host, misplaced: HOSTS.find(candidate => rest.includes(candidate.flag)), rest }
}

export async function runConnector(host: ConnectorHost, args: string[]): Promise<void> {
  scrubEnvironment()
  const { buildConnectorProgram } = await import('./program.js')
  await buildConnectorProgram(host).parseAsync(args, { from: 'user' })
}
