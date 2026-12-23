/**
 * The Doubao mode's identity and storage: `somark --doubao`. Nothing here is shared with the general somark
 * CLI, so the two can be logged in on one machine at the same time and never read each other's login.
 */
import * as os from 'os'
import * as path from 'path'
import type { AuthApp } from '../auth/app.js'
import { SessionManager } from '../auth/session-manager.js'

/** The first argument that selects this mode. It must come right after `somark`. */
export const DOUBAO_FLAG = '--doubao'

/** How this mode is typed. Every example and hint prints it, so a copied command keeps the flag. */
export const COMMAND = `somark ${DOUBAO_FLAG}`

/**
 * The client registered for the Doubao plugin in the backend's integration_clients. Fixed in the code: no
 * option, environment variable or config value changes it, and the plugin package never names it.
 */
export const CLIENT_ID = 'somark-doubao-cli'

/** Credential-store service. The general CLI uses 'somark-js'. */
export const SERVICE = 'somark-doubao'

/** Settings and bookkeeping. The general CLI uses ~/.somark. */
export function doubaoDir(): string {
  return path.join(os.homedir(), '.somark-doubao')
}

export function doubaoApp(): AuthApp {
  return {
    service: SERVICE,
    clientId: CLIENT_ID,
    displayName: { zh: 'SoMark 文档解析（豆包）', en: 'SoMark Document Parsing (Doubao)' },
    loginAgain: {
      zh: `请在豆包中重新连接 SoMark，或运行 ${COMMAND} login`,
      en: `Reconnect SoMark in Doubao, or run ${COMMAND} login.`,
    },
    // This mode has no API key to fall back to.
    useApiKey: { zh: '请联系 SoMark', en: 'Contact SoMark.' },
  }
}

export function doubaoSessions(): SessionManager {
  return new SessionManager(doubaoApp(), { dir: doubaoDir() })
}
