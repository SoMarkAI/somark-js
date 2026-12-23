#!/usr/bin/env node
import { doubaoArgs, runDoubao } from '../doubao/entry.js'

// `somark --doubao ...` is the Doubao Work plugin's mode: its own login, settings and rules. The flag must come
// first, so a command is wholly one mode or the other.
const { doubao, misplaced, rest } = doubaoArgs(process.argv.slice(2))
if (doubao) {
  await runDoubao(rest)
} else if (misplaced) {
  console.error('✗ --doubao must come right after somark, for example: somark --doubao login')
  console.error('✗ --doubao 必须紧跟在 somark 后面，例如：somark --doubao login')
  process.exit(3)
} else {
  const { buildSomarkProgram } = await import('./program.js')
  buildSomarkProgram().parse()
}
