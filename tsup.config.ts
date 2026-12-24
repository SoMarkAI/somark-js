import { defineConfig } from 'tsup'

/**
 * `npm run build:dev` (tsup --env.DEV_BUILD 1) sets __DEV_BUILD__ in the CLI, so that `somark --doubao` and
 * `somark --workbuddy` also honour SOMARK_AUTH_ORIGIN for a test deployment. A release build leaves it false. Never publish a development build.
 */
export default defineConfig(options => [
  // SDK library entry — no shebang banner
  {
    entry: { index: 'src/index.ts' },
    format: ['cjs', 'esm'],
    dts: true,
    clean: true,
    external: [/vendor\//, '@hyzyla/pdfium', 'pngjs'],
    outExtension: ({ format }) => ({ js: format === 'cjs' ? '.cjs' : '.mjs' }),
    esbuildOptions(options) {
      options.logOverride = { ...options.logOverride, 'empty-import-meta': 'silent' }
    },
  },
  // CLI entry — no shebang banner here as it is already in the source file
  {
    entry: { cli: 'src/cli/index.ts' },
    format: ['esm'],
    dts: false,
    clean: false,
    external: [/vendor\//, '@hyzyla/pdfium', 'pngjs'],
    outExtension: () => ({ js: '.mjs' }),
    // One file, as before: the CLI's lazy imports stay inside it.
    splitting: false,
    // tsup hands over the 1 of --env.DEV_BUILD 1 as a number.
    define: { __DEV_BUILD__: JSON.stringify(String(options.env?.DEV_BUILD) === '1') },
  },
])
