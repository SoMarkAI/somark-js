/**
 * What parse and usage need from the CLI around them. The somark CLI and its Doubao mode (`somark --doubao`)
 * share these two commands; only what is listed here differs.
 */
import type { Command } from 'commander'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { SessionStoreError } from '../auth/errors.js'
import { tr } from '../auth/locale.js'
import { enforceOxrInputLimits, isOxrEndpoint, resolveConfig } from '../config.js'
import { InvalidParamError } from '../errors.js'
import type { DocumentParser } from '../resources/parser.js'
import type { UsageClient } from '../resources/usage.js'
import { globalOptions, isCredentialOrConnectionError, makeClient } from './runtime.js'

export type Purpose = 'parse' | 'usage'

/** The part of a client the commands use: the SDK's SoMark, or the Doubao mode's keyless client. */
export interface ApiClient {
  parser: DocumentParser
  usage: UsageClient
}

export interface CommandContext {
  /** The command as the user types it, for examples and hints: `somark` or `somark --doubao`. */
  command: string
  makeClient(cmd: Command, purpose: Purpose): Promise<ApiClient>
  /** Checks on input files before anything is sent. */
  checkFiles?(files: string[], cmd: Command): Promise<void>
  parseExitCode(err: unknown): number
  usageExitCode(err: unknown): number
  /** One more line for stderr after a failure, or undefined. */
  hintFor?(err: unknown): string | undefined
}

/** The Doubao mode keeps its login in ~/.somark-doubao. Only whether the folder exists is looked at. */
function doubaoLoginExists(): boolean {
  try {
    return fs.existsSync(path.join(os.homedir(), '.somark-doubao'))
  } catch {
    return false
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
    // A command copied from the Doubao plugin without its --doubao does not reach the Doubao login.
    if (!isCredentialOrConnectionError(err) || !doubaoLoginExists()) return undefined
    return tr(
      '如果是在豆包中使用，请在命令前加上 --doubao，例如：somark --doubao parse <文件>',
      'In Doubao, put --doubao first, for example: somark --doubao parse <file>',
    )
  },
}
