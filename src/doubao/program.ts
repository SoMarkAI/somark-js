/**
 * `somark --doubao`: the somark CLI as the Doubao Work plugin runs it. Browser login only, the same login for
 * every tier, a fixed client id, its own credential-store entries and settings folder, and no API key anywhere.
 * Parse and usage are the somark CLI's own commands; login, status, tiers and doctor follow this mode's rules.
 */
import { Command } from 'commander'
import pkg from '../../package.json' with { type: 'json' }
import { registerParseCommand } from '../cli/commands/parse.js'
import { registerUsageCommand } from '../cli/commands/usage.js'
import { examples } from '../cli/help.js'
import { setWarningsSuppressed } from '../warnings.js'
import { COMMAND } from './app.js'
import { registerAuthCommands } from './commands/auth.js'
import { registerDoctorCommand } from './commands/doctor.js'
import { registerLoginCommand } from './commands/login.js'
import { registerUseCommand } from './commands/use.js'
import { doubaoContext } from './runtime.js'

export function buildDoubaoProgram(): Command {
  const program = new Command()

  program
    .name(COMMAND)
    .description(
      'SoMark document parsing for the Doubao Work plugin. Log in once in the browser, then parse on the official ' +
        'tier (api), the free tier (oxr) or your private deployment (private).',
    )
    .version(pkg.version)
    .helpOption('-h, --help', 'display help for command')
    .option('--timeout <seconds>', 'Request timeout in seconds', '60')
    .option('--no-warnings', 'Suppress SoMark warnings')
    .addHelpText('after', examples(
      `${COMMAND} login`,
      `${COMMAND} status --json`,
      `${COMMAND} parse document.pdf --formats md,json --out parsed/`,
      `${COMMAND} use oxr`,
      `${COMMAND} usage`,
    ))

  registerLoginCommand(program)
  registerAuthCommands(program)
  registerUseCommand(program)
  registerParseCommand(program, doubaoContext)
  registerUsageCommand(program, doubaoContext)
  registerDoctorCommand(program)

  program.hook('preAction', (_thisCommand, actionCommand) => {
    const optsWithGlobals = actionCommand.optsWithGlobals?.() ?? program.opts()
    setWarningsSuppressed(Boolean(optsWithGlobals.warnings === false))
  })
  return program
}
