import { defineConfig } from 'vitest/config'

export default defineConfig({
  // tsconfig 的 jsx 为 preserve（交给 Next 转译），测试里直接转 JSX
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: { tsconfigPaths: true },
  // 随三端双语消息与锁测规模增长，共享 CI Runner 单例全仓 JSON 扫描偶发略超默认 5000ms
  test: { include: ['tests/**/*.test.ts'], setupFiles: ['tests/setup-editor-timers.ts'], testTimeout: 30_000 },
})
