// Opt-in real-browser leg for the editor drag regression.
// Not wired into CI: @playwright/test is not a dependency of this repo yet
// and no browser is installed on the test server. See e2e/README.md.
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL,
    storageState: process.env.E2E_STORAGE_STATE || undefined,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
})
