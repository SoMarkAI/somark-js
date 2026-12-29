# somark-js Agent Guide

## Project Boundary

This repository contains the JavaScript/TypeScript implementation of the SoMark SDK and `somark` CLI. It is developed in parallel with the Python implementation, but it is its own package and release unit.

Keep behavior aligned with `somark-py` wherever the public CLI or SDK capability is intended to be shared. Language-specific naming is fine; surprise behavior is not.

When work is initiated from the parent `somark-cli` workspace, always consider the matching `somark-py` repository before finishing. Public CLI and SDK behavior changes usually require synchronized changes in both repositories. If no Python change is needed, verify that explicitly rather than assuming it.

## What Must Stay Aligned

- Parse endpoints: `/parse/sync`, `/parse/async`, `/parse/async_check`
- Usage endpoint: `/usage`
- Parse request fields: `output_formats`, `element_formats`, `feature_config`
- CLI command shape, exit codes, and local-tool behavior
- Error categories exposed to users

## Useful Commands

```bash
npm test
npm run build
node dist/cli.js --help
node dist/cli.js parse --help
```

After changes, run the relevant JavaScript tests in this repository and commit the JavaScript changes here separately from any `somark-py` commit.

## Maintenance Rules

- Keep README short. Product usage belongs in the official docs at `https://docs.somark.tech/documentation`.
- Do not duplicate long API tables in README or agent files.
- Public timeout values are in seconds; convert internally only where the runtime API needs milliseconds.
- Local PDF and preview features must not require a credential.
- Remote parse and usage features must fail clearly when there is no session and no API key.
- Prefer explicit validation errors over silently dropping unsupported parameters.

## Browser Login

`somark login` gets a project session through the browser. The code is in `src/auth/`, which is kept byte-identical with `somark_mcp/src/auth/`: change both. It may only import Node built-ins and `@napi-rs/keyring`, and must never write to stdout (an MCP server's stdout is its protocol).

- Tokens go only into the system credential store. Never into `config.toml`, environment variables, logs or process arguments. Without a credential store `somark login` fails and points to `--api-key`; nothing falls back to plaintext.
- The device code stays in the memory of the login process. The one exception is `login --no-wait` in a connector mode (`somark --doubao`, `somark --workbuddy`): the pending login, device code included, goes into the system credential store until `auth wait` finishes it or it expires. Never into a file, a log or stdout.
- A request carries one credential: `Authorization: Bearer` or the `api_key` form field, never both.
- The Bearer token goes only to the API origin the login returned. Redirects are not followed.
- The authorization page must be on the host the login started from, over https. `SOMARK_AUTH_ORIGIN` may be https, or http on loopback.
- The session belongs to the CLI. `new SoMark({ apiKey })` sends only `api_key`.
- The session is separate from the Python CLI's: the two share no lock, and refreshing one refresh token twice makes the server revoke it.

## Connector Modes: Doubao and WorkBuddy

`somark --doubao <command>` and `somark --workbuddy <command>` are the CLI as the Doubao Work plugin and the WorkBuddy connector run it (`src/connector/`). Both follow the same rules; everything that differs between them is in `src/connector/host.ts`. They are JavaScript-only: somark-py has no such flag, and its `--profile workbuddy` is a config profile with looser rules. Each plugin's `cli.json` calls only its own form, so what a mode allows is what the platform's store review sees.

- The flag counts only as the first argument, and only one may be given. Otherwise the command fails with exit code 3, so a command is wholly one mode or another.
- Browser login only, and every tier (api, oxr, private) needs it. No API key in any form: no option, no environment variable, no config value, no wording in help. A private deployment that needs a key cannot be used in these modes.
- The client id is fixed in code: `somark-doubao-cli`, `somark-workbuddy-cli`. Each mode has its own credential-store service (`somark-doubao`, `somark-workbuddy`) and settings folder (`~/.somark-doubao/`, `~/.somark-workbuddy/`). A mode never reads or writes the other's, `~/.somark/` or the general CLI's credential-store entries, and the general CLI never reads theirs.
- At startup they remove every `SOMARK_*` environment variable except `SOMARK_LANG`. A development build (`npm run build:dev`, and tests) also keeps `SOMARK_AUTH_ORIGIN` for a test deployment; with a release build, `login` always calls the live site. Never publish a development build.
- The private tier sends documents to the address the user set, with no credential; choosing that address is the user's responsibility.
- The login goes into the system credential store. The one exception is Linux without a desktop keyring (Secret Service), such as a server or a container: there it goes into files with mode 0600 in `<settings folder>/credentials/` (`src/connector/store.ts`), because the only other choice, the kernel keyring, forgets it on a restart. The general CLI and the shared `src/auth/` have no such exception.
- A logout is over within 30 seconds, WorkBuddy's limit, and removes the local login even when the server does not answer.
- Exit codes: 0 success, 1 the file or the parse failed, 2 login or connection, 3 usage error, also for an unknown option, command or format. Each comes with a message on stderr, never a stack trace.
- `status --json` reads only local state, changes nothing, and prints one JSON object with `"mode":"doubao"` or `"mode":"workbuddy"`. Not logged in: exit code 0 for Doubao, 2 for WorkBuddy. A login that cannot be read: exit code 2 for both, with the reason in `problem` and on stderr. Doubao decides "connected" by matching `"authorized"\s*:\s*true`; WorkBuddy by `"statusMatchJson": {"mode": "workbuddy", "authorized": "true"}`, which needs exit code 0 and nothing else on stdout.
- Parse and usage are the general CLI's commands, run with a `CommandContext` (`src/cli/context.ts`). A change to them must keep `tests/connector-cli.test.ts` passing; it runs every case for both platforms.
