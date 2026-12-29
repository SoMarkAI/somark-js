/**
 * The platforms that run this CLI as their connector: `somark --doubao` and `somark --workbuddy`. They follow the
 * same rules; what differs is listed here. No storage is shared, neither between platforms nor with the general
 * somark CLI, so all of them can be logged in on one machine at the same time and never read each other's login.
 */
import * as os from 'os'
import * as path from 'path'
import type { AuthApp, Text } from '../auth/app.js'
import { postJson, type PostJson } from '../auth/request.js'
import { SessionManager } from '../auth/session-manager.js'
import { SessionStore } from '../auth/session.js'
import { openLoginStore, readOnly } from './store.js'

export interface ConnectorHost {
  /** Goes into `status --json` as "mode", so a status line without it did not come from this mode. */
  mode: string
  /** The first argument that selects this mode. It must come right after `somark`. */
  flag: string
  /** How this mode is typed. Every example and hint prints it, so a copied command keeps the flag. */
  command: string
  /** The platform's name, and what runs the CLI there, for English text. */
  name: string
  runner: string
  /** "In this platform", written per language: Chinese spaces it differently for a Latin name. */
  inPlatform: Text
  /**
   * The client registered for this platform in the backend's integration_clients. Fixed in the code: no option,
   * environment variable or config value changes it, and the plugin package never names it.
   */
  clientId: string
  /** Credential-store service. The general CLI uses 'somark-js'. */
  service: string
  /** Settings and bookkeeping, in the home folder. The general CLI uses ~/.somark. */
  dirName: string
  displayName: Text
  /**
   * Exit code of `status` when nobody is logged in. The WorkBuddy connector rules ask for a non-zero one; 2 is what
   * every other command here returns without a login. The Doubao plugin reads only the JSON and keeps 0.
   */
  loggedOutStatusCode: 0 | 2
}

export const DOUBAO: ConnectorHost = {
  mode: 'doubao',
  flag: '--doubao',
  command: 'somark --doubao',
  name: 'Doubao',
  runner: 'the Doubao Work plugin',
  inPlatform: { zh: '在豆包中', en: 'in Doubao' },
  clientId: 'somark-doubao-cli',
  service: 'somark-doubao',
  dirName: '.somark-doubao',
  displayName: { zh: 'SoMark 文档解析（豆包）', en: 'SoMark Document Parsing (Doubao)' },
  loggedOutStatusCode: 0,
}

export const WORKBUDDY: ConnectorHost = {
  mode: 'workbuddy',
  flag: '--workbuddy',
  command: 'somark --workbuddy',
  name: 'WorkBuddy',
  runner: 'the WorkBuddy connector',
  inPlatform: { zh: '在 WorkBuddy 中', en: 'in WorkBuddy' },
  clientId: 'somark-workbuddy-cli',
  service: 'somark-workbuddy',
  dirName: '.somark-workbuddy',
  displayName: { zh: 'SoMark 文档解析（WorkBuddy）', en: 'SoMark Document Parsing (WorkBuddy)' },
  loggedOutStatusCode: 2,
}

export const HOSTS: readonly ConnectorHost[] = [DOUBAO, WORKBUDDY]

export function hostDir(host: ConnectorHost): string {
  return path.join(os.homedir(), host.dirName)
}

export function hostApp(host: ConnectorHost): AuthApp {
  return {
    service: host.service,
    clientId: host.clientId,
    displayName: host.displayName,
    loginAgain: {
      zh: `请${host.inPlatform.zh}重新连接 SoMark，或运行 ${host.command} login`,
      en: `Reconnect SoMark ${host.inPlatform.en}, or run ${host.command} login.`,
    },
    // These modes have no API key to fall back to.
    useApiKey: { zh: '请联系 SoMark', en: 'Contact SoMark.' },
  }
}

/** A logout has to be over within 30 seconds, or WorkBuddy stops it. The server gets part of that to confirm. */
const REVOKE_TIMEOUT_MS = 8_000

const post: PostJson = (url, body, signal) =>
  postJson(url, body, url.endsWith('/revoke') ? AbortSignal.timeout(REVOKE_TIMEOUT_MS) : signal)

/** @param opts.readOnly For a command that only looks: expired or damaged records stay where they are. */
export async function openHostStore(host: ConnectorHost, opts: { readOnly?: boolean } = {}): Promise<SessionStore> {
  const { backend } = await openLoginStore(host.service, hostDir(host))
  return new SessionStore(host.service, opts.readOnly ? readOnly(backend) : backend)
}

export function hostSessions(host: ConnectorHost, opts: { readOnly?: boolean } = {}): SessionManager {
  return new SessionManager(hostApp(host), { dir: hostDir(host), post, openStore: () => openHostStore(host, opts) })
}
