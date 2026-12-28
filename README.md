# somark-js

[![Node >=18](https://img.shields.io/badge/node-%3E%3D18-brightgreen)](https://nodejs.org/)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue)](./LICENSE)
[![npm version](https://img.shields.io/npm/v/somark-js)](https://www.npmjs.com/package/somark-js)

The official JavaScript/TypeScript SDK and CLI for [SoMark](https://somark.ai).

This repository is the JavaScript/TypeScript implementation of the shared SoMark SDK + CLI contract. The Python implementation lives in [`somark-py`](https://github.com/SoMarkAI/somark-py). Same product, different runtime.

## Install

```bash
npm install somark-js
```

## Log in

```bash
somark login                    # authorize in the browser
somark login --region global    # choose the site: cn (somark.cn) or global (somark.ai)
somark login --api-key sk-...   # import an API key instead
somark login --url <private-base> --api-key <key>   # a private deployment
somark use api                  # or oxr (OXR Free API), private
somark auth status
somark logout
```

`login` opens the browser. After you confirm a project, the CLI stores that session in the system credential store (Windows Credential Manager, macOS Keychain, Linux Secret Service) and never in a file. When a session and an API key are both present, the one configured later is used. `SOMARK_LANG=zh|en` overrides the detected language, which also decides the default site. `use` switches `api` (official API), `oxr`, or `private`. `login` switches back to `api`. `auth status` reports whether the active tier is ready.

The session belongs to the CLI. In code, pass a key: `new SoMark({ apiKey })`.

## Optional parsing features

Both are off by default. Most documents need neither.

| Option | Turn it on when | What changes |
| --- | --- | --- |
| `--page-rotate` | Scanned or photographed pages are sideways or upside down, or the parsed text comes out garbled or in the wrong order | Page rotation: pages are turned upright before parsing. Coordinates still refer to the original page |
| `--word-tracing` | You need the position of individual characters, for example to highlight a word in the original or jump to it | Word tracing: text blocks in the JSON output get `chars`. The JSON becomes several times larger |

```bash
somark parse scan.pdf --page-rotate
somark parse report.pdf --word-tracing --formats json --out report.json
```

Each item in `chars` is `[start, end, x1, y1, x2, y2]`: `content.slice(start, end)` is the text and the box in `page_size` pixels. A block without `chars` has no character positions; use its `bbox` instead. `--word-tracing` always requests JSON. In code, set `enablePageRotate` and `enableWordTracing` in `extractConfig`. A private deployment has to support these features itself.

## Documentation

Read the official documentation at [docs.somark.tech/documentation](https://docs.somark.tech/open-source-tools).

The docs cover authentication, CLI usage, SDK examples, async tasks, local preview, PDF utilities, API parameters, and error handling. This README stays intentionally short so it does not become a second, worse documentation site.

## Requirements

- Node.js 18+
- A browser login (CLI) or a SoMark API key for remote parsing and usage queries. `somark usage` reports remaining pages for the whole account, plus successful pages used by each project. Dates and `--project-id` filter only the usage, not the remaining pages
- No login required for local PDF utilities or SoMarkDown preview
- Docker/Ubuntu Python PDF rendering may require system libraries: `apt-get install -y --no-install-recommends libxcb1 libgl1 libglib2.0-0`

## License

Apache-2.0
