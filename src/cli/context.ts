/**
 * What parse and usage need from the CLI around them. The somark CLI and its connector modes (`somark --doubao`,
 * `somark --workbuddy`) share these two commands; only what is listed here differs.
 */
import type { Command } from 'commander'
import * as fs from 'fs'
import { SessionStoreError } from '../auth/errors.js'
import { tr } from '../auth/locale.js'
import { HOSTS, hostDir, type ConnectorHost } from '../connector/host.js'
import { enforceOxrInputLimits, isOxrEndpoint, resolveConfig } from '../config.js'
import { InvalidParamError } from '../errors.js'
import type { DocumentParser } from '../resources/parser.js'
import type { UsageClient } from '../resources/usage.js'
import { globalOptions, isCredentialOrConnectionError, makeClient } from './runtime.js'

export type Purpose = 'parse' | 'usage'

/** The part of a client the commands use: the SDK's SoMark, or a connector mode's keyless client. */
export interface ApiClient {
  parser: DocumentParser
  usage: UsageClient
}

export interface CommandContext {
  /** The command as the user types it, for examples and hints: `somark`, `somark --doubao` or `somark --workbuddy`. */
  command: string
  makeClient(cmd: Command, purpose: Purpose): Promise<ApiClient>
  /** Checks on input files before anything is sent. */
  checkFiles?(files: string[], cmd: Command): Promise<void>
  parseExitCode(err: unknown): number
  usageExitCode(err: unknown): number
  /** One more line for stderr after a failure, or undefined. */
  hintFor?(err: unknown): string | undefined
}

/** The connector modes in use on this machine. Only whether their settings folder exists is looked at. */
function hostsInUse(): ConnectorHost[] {
  try {
    return HOSTS.filter(host => fs.existsSync(hostDir(host)))
  } catch {
    return []
  }
}

export const somarkContext: CommandContext = {
  command: 'somark',
  makeClient: cmd => makeClient(cmd),
  async checkFiles(files, cmd) {
    const { apiKey, baseUrl } = globalOptions(cmd)
    if (isOxrEndpoint(resolveConfig({ apiKey, baseUrl }).baseUrl)) await enforceOxrInputLimits(files)
  },
  parseExitCode: err => (isCredentialOrConnectionError(err) ? 2 : 1),
  usageExitCode: err => (err instanceof SessionStoreError ? 1 : err instanceof InvalidParamError ? 3 : 2),
  hintFor(err) {
    // A command copied from a platform's plugin without its flag does not reach that platform's login.
    if (!isCredentialOrConnectionError(err)) return undefined
    const hints = hostsInUse().map(({ inPlatform, name, flag, command }) => tr(
      `如果是${inPlatform.zh}使用，请在命令前加上 ${flag}，例如：${command} parse <文件>`,
      `In ${name}, put ${flag} first, for example: ${command} parse <file>`,
    ))
    return hints.length ? hints.join('\n') : undefined
  },
}
