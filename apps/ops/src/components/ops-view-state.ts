// 纯函数视图状态解析模块（无 'use client'，供 Server Components 与 Client Components 共用）

export type OpsViewState = 'loading' | 'empty' | 'error'

export function parseOpsViewState(raw?: string | string[]): OpsViewState {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (value === 'loading' || value === 'error') return value
  return 'empty'
}

export function parseExplicitOpsViewState(raw?: string | string[]): OpsViewState | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (value === 'loading' || value === 'empty' || value === 'error') return value
  return null
}
