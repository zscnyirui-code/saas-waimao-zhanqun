// 纯函数视图状态解析模块（无 'use client'，供 Server Components 与 Client Components 共用）

export type MobileViewState = 'loading' | 'empty' | 'error'

export function parseMobileViewState(raw?: string | string[]): MobileViewState {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (value === 'loading' || value === 'error') return value
  return 'empty'
}
