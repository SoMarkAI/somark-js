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
- The device code stays in the memory of the login process. The one exception is `somark --doubao login --no-wait`: the pending login, device code included, goes into the system credential store until `somark --doubao auth wait` finishes it or it expires. Never into a file, a log or stdout.
- A request carries one credential: `Authorization: Bearer` or the `api_key` form field, never both.
- The Bearer token goes only to the API origin the login returned. Redirects are not followed.
- The authorization page must be on the host the login started from, over https. `SOMARK_AUTH_ORIGIN` may be https, or http on loopback.
- The session belongs to the CLI. `new SoMark({ apiKey })` sends only `api_key`.
- The session is separate from the Python CLI's: the two share no lock, and refreshing one refresh token twice makes the server revoke it.

## Doubao Mode

`somark --doubao <command>` is the CLI as the Doubao Work plugin runs it (`src/doubao/`). It is JavaScript-only: somark-py has no counterpart. The plugin's `cli.json` calls only this form, so what it allows is what Doubao's store review sees.

- `--doubao` counts only as the first argument. Anywhere else the command fails with exit code 3, so a command is wholly one mode or the other.
- Browser login only, and every tier (api, oxr, private) needs it. No API key in any form: no option, no environment variable, no config value, no wording in help.
- Client id `somark-doubao-cli`, fixed in code. Credential-store service `somark-doubao`; settings in `~/.somark-doubao/`. It never reads or writes `~/.somark/` or the general CLI's credential-store entries, and the general CLI never reads this mode's.
- At startup it removes every `SOMARK_*` environment variable except `SOMARK_LANG`. A development build (`npm run build:dev`, and tests) also keeps `SOMARK_AUTH_ORIGIN` for a test deployment. Never publish a development build.
- The private tier sends documents to the address the user set, with no credential; choosing that address is the user's responsibility.
- `status --json` reads only local state, always exits 0, and carries `"mode":"doubao"`. Doubao decides "connected" by matching `"authorized"\s*:\s*true`.
- Parse and usage are the general CLI's commands, run with a `CommandContext` (`src/cli/context.ts`). A change to them must keep `tests/doubao-cli.test.ts` passing.
