import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Tests may point `somark --doubao` and `somark --workbuddy` at a local fake backend through SOMARK_AUTH_ORIGIN.
  define: { __DEV_BUILD__: 'true' },
})
