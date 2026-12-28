#!/usr/bin/env node
import { connectorArgs, runConnector } from '../connector/entry.js'

// `somark --doubao ...` and `somark --workbuddy ...` are the modes those platforms' plugins run: their own login,
// settings and rules. The flag must come first, so a command is wholly one mode or another.
const { host, misplaced, rest } = connectorArgs(process.argv.slice(2))
if (misplaced) {
  const { flag, command } = misplaced
  if (host) {
    console.error(`✗ ${host.flag} and ${flag} cannot be used together, or twice`)
    console.error(`✗ ${host.flag} 和 ${flag} 不能同时使用，也不能重复`)
  } else {
    console.error(`✗ ${flag} must come right after somark, for example: ${command} login`)
    console.error(`✗ ${flag} 必须紧跟在 somark 后面，例如：${command} login`)
  }
  process.exit(3)
} else if (host) {
  // Commands report their own errors. Anything else that gets here still ends in a message, not a stack trace.
  await runConnector(host, rest).catch((err: unknown) => {
    console.error(`✗ ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  })
} else {
  const { buildSomarkProgram } = await import('./program.js')
  buildSomarkProgram().parse()
}
