import { defineConfig } from 'vitest/config'

// Live contract test against the real Steve SANDBOX (never prod): `pnpm contract:sandbox`.
// Needs STEVE_SANDBOX_CLIENT_ID, STEVE_SANDBOX_CLIENT_SECRET and STEVE_SANDBOX_SHOP_CODE.
// Kept out of `pnpm test` (that suite only collects test/**/*.test.ts).
export default defineConfig({
  test: {
    include: ['test/sandbox/**/*.contract.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
})
