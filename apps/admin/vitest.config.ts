import { defineConfig } from 'vitest/config'

export default defineConfig({
  // tsconfig 的 jsx 为 preserve（交给 Next 转译），测试里直接转 JSX
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: { tsconfigPaths: true },
  // tsconfig 里 jsx 是 preserve（交给 Next 编译）；测试直接加载 .tsx 组件时由 vite 按自动运行时转换
  oxc: { jsx: { runtime: 'automatic' } },
  test: { include: ['tests/**/*.test.ts'] },
})
