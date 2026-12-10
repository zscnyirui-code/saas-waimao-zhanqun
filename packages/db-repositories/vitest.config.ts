import { configDefaults, defineConfig } from 'vitest/config'

// The package tests retain their legacy schema. Only this suite exercises the channel and member policies added by 0154.
const telegramBinding = 'tests/a6-telegram-binding-pg.test.ts'

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'repository-baseline', exclude: [...configDefaults.exclude, telegramBinding] } },
      { test: { name: 'a6-notification-schema', include: [telegramBinding], env: { PLATFORM_DB_ONLY_RANGE: '0001-0154' } } },
    ],
  },
})
