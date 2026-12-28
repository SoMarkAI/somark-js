/**
 * Where a connector mode keeps its login: the system credential store. The one exception is Linux without a desktop
 * keyring (Secret Service), such as a server or a container. There @napi-rs/keyring would quietly use kernel memory,
 * which a restart clears, so the login goes into files in the mode's own folder that only this user can read.
 */
import { randomUUID } from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import { SessionStoreError } from '../auth/errors.js'
import { tr } from '../auth/locale.js'
import type { KeyringBackend } from '../auth/session.js'

export interface LoginStore {
  backend: KeyringBackend
  /** The folder with the login's files. Undefined when the system credential store holds the login. */
  folder?: string
}

export async function openLoginStore(service: string, dir: string): Promise<LoginStore> {
  const linux = process.platform === 'linux'
  let Entry: typeof import('@napi-rs/keyring').Entry | undefined
  let reason = ''
  try {
    Entry = (await import('@napi-rs/keyring')).default.Entry
  } catch (err) {
    reason = (err as Error).message
  }
  if (!Entry && !linux) {
    throw new SessionStoreError(tr(`系统凭据库组件无法加载：${reason}`, `The system credential store could not be loaded: ${reason}`))
  }

  const files = fileBackend(path.join(dir, 'credentials'))
  if (!Entry || (linux && !hasSecretService(Entry, service))) return files
  const system = systemBackend(Entry)
  if (!linux) return { backend: system }
  // A keyring may have been installed since the login: files are still read, and go when the login is next written.
  return {
    backend: {
      getPassword: (name, user) => files.backend.getPassword(name, user) ?? system.getPassword(name, user),
      setPassword(name, user, password) {
        system.setPassword(name, user, password)
        files.backend.deletePassword(name, user)
      },
      deletePassword(name, user) {
        files.backend.deletePassword(name, user)
        system.deletePassword(name, user)
      },
    },
  }
}

/** The same store for a command that must not change anything: what it would clean up stays. */
export function readOnly(backend: KeyringBackend): KeyringBackend {
  return { ...backend, deletePassword: () => undefined }
}

type EntryClass = typeof import('@napi-rs/keyring').Entry

/** Pinned to the Secret Service on Linux, so that nothing ends up in kernel memory. Ignored elsewhere. */
function open(Entry: EntryClass, service: string, user: string): InstanceType<EntryClass> {
  return new Entry(service, user, { linux: { store: 'secret-service' } })
}

/** Opening an entry connects to the service, and throws at once when there is none. Nothing is read or written. */
function hasSecretService(Entry: EntryClass, service: string): boolean {
  try {
    open(Entry, service, 'probe')
    return true
  } catch {
    return false
  }
}

function systemBackend(Entry: EntryClass): KeyringBackend {
  return {
    getPassword: (service, user) => open(Entry, service, user).getPassword(),
    setPassword: (service, user, password) => open(Entry, service, user).setPassword(password),
    deletePassword(service, user) {
      open(Entry, service, user).deletePassword()
    },
  }
}

/** One file per entry, so that two processes writing different entries never undo each other's change. */
function fileBackend(folder: string): Required<LoginStore> {
  const fileOf = (user: string): string => path.join(folder, `${user.replace(/[^\w.-]/g, '-')}.json`)
  return {
    folder,
    backend: {
      getPassword(_service, user) {
        try {
          return fs.readFileSync(fileOf(user), 'utf-8')
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
          throw err
        }
      },
      setPassword(_service, user, password) {
        fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
        const temporary = `${fileOf(user)}.${randomUUID()}.tmp`
        try {
          fs.writeFileSync(temporary, password, { encoding: 'utf-8', mode: 0o600, flag: 'wx' })
          fs.renameSync(temporary, fileOf(user))
        } catch (err) {
          fs.rmSync(temporary, { force: true })
          throw err
        }
      },
      deletePassword: (_service, user) => fs.rmSync(fileOf(user), { force: true }),
    },
  }
}
