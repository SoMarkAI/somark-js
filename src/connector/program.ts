/**
 * `somark --doubao` and `somark --workbuddy`: the somark CLI as those platforms run it. Browser login only, the same
 * login for every tier, a fixed client id, its own credential-store entries and settings folder, and no API key anywhere.
 * Parse and usage are the somark CLI's own commands; login, status, tiers and doctor follow these modes' rules.
 */
import { Command } from 'commander'
import pkg from '../../package.json' with { type: 'json' }
import { registerParseCommand } from '../cli/commands/parse.js'
import { registerUsageCommand } from '../cli/commands/usage.js'
import { examples } from '../cli/help.js'
import { setWarningsSuppressed } from '../warnings.js'
import { registerAuthCommands } from './commands/auth.js'
import { registerDoctorCommand } from './commands/doctor.js'
import { registerLoginCommand } from './commands/login.js'
import { registerUseCommand } from './commands/use.js'
import type { ConnectorHost } from './host.js'
import { connectorContext } from './runtime.js'

export function buildConnectorProgram(host: ConnectorHost): Command {
  const { command } = host
  const context = connectorContext(host)
  const program = new Command()
  // Before the commands are added, which inherit it. An unknown option or command is a usage error: 3, like the others.
  program.exitOverride(({ exitCode }) => process.exit(exitCode === 0 ? 0 : 3))

  program
    .name(command)
    .description(
      `SoMark document parsing for ${host.runner}. Log in once in the browser, then parse on the official ` +
        'tier (api), the OXR Free API (oxr) or your private deployment (private).',
    )
    .version(pkg.version)
    .helpOption('-h, --help', 'display help for command')
    .option('--timeout <seconds>', 'Request timeout in seconds', '60')
    .option('--no-warnings', 'Suppress SoMark warnings')
    .addHelpText('after', examples(
      `${command} login`,
      `${command} status --json`,
      `${command} parse document.pdf --formats md,json --out parsed/`,
      `${command} use oxr`,
      `${command} usage`,
    ))

  registerLoginCommand(program, host)
  registerAuthCommands(program, host)
  registerUseCommand(program, host)
  registerParseCommand(program, context)
  registerUsageCommand(program, context)
  registerDoctorCommand(program, host)

  program.hook('preAction', (_thisCommand, actionCommand) => {
    const optsWithGlobals = actionCommand.optsWithGlobals?.() ?? program.opts()
    setWarningsSuppressed(Boolean(optsWithGlobals.warnings === false))
  })
  return program
}
