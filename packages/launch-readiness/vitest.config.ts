import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // 方案 §8.4 九项上线前检查含 PGlite 真实 SQL RLS 与多轮基准评估，在 CI 共享 runner 上偶发略超 5s 默认超时
    testTimeout: 15000,
  },
})
