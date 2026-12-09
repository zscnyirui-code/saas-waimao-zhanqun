import { defineConfig } from 'vitest/config'

export default defineConfig({
  // tsconfig 的 jsx 为 preserve（交给 Next 转译），测试里直接转 JSX
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: { tsconfigPaths: true },
  test: { include: ['tests/**/*.test.ts'] },
})
