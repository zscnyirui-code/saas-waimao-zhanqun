// Real-browser leg for the editor drag regression.
// @playwright/test is a root devDependency; the editor-drag-e2e workflow
// runs this on the test server's self-hosted runners against the deployed
// admin (push to main on editor paths + manual dispatch, never on PRs).
// See e2e/README.md.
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
