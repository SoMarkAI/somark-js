/** Starts `somark --doubao`. The environment is cleaned before any module of this mode runs. */
import { DOUBAO_FLAG } from './app.js'

/** Variables this mode may read: the display language. Nothing that decides an address or a credential. */
const KEPT = new Set(['SOMARK_LANG'])

/**
 * Remove every SOMARK_* variable this mode must not read: API keys, base URLs, client ids, device labels and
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

/** Where --doubao may stand: first, right after `somark`. Anywhere else the command is refused. */
export function doubaoArgs(args: string[]): { doubao: boolean; misplaced: boolean; rest: string[] } {
  if (args[0] === DOUBAO_FLAG) return { doubao: true, misplaced: false, rest: args.slice(1) }
  return { doubao: false, misplaced: args.includes(DOUBAO_FLAG), rest: args }
}

export async function runDoubao(args: string[]): Promise<void> {
  scrubEnvironment()
  const { buildDoubaoProgram } = await import('./program.js')
  await buildDoubaoProgram().parseAsync(args, { from: 'user' })
}
