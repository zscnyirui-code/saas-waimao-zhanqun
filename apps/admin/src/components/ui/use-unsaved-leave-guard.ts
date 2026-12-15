'use client'

import { useCallback, useEffect, useState } from 'react'

const SAFE_ORIGIN = 'https://admin.local.invalid'

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

/**
 * 严格白名单校验站内相对路径，彻底杜绝开放重定向（Open Redirect）：
 * 仅允许单斜杠开头的站内相对路径（可含合法 query / hash），拒绝一切外部协议、双斜杠、反斜杠、控制字符与 `/login` 循环。
 */
export function sanitizeNextPath(nextPath?: string | null): string {
  if (typeof nextPath !== 'string') return '/'
  const trimmed = nextPath.trim()
  if (!trimmed) return '/'
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\') || hasControlChar(trimmed)) {
    return '/'
  }
  try {
    const parsed = new URL(trimmed, SAFE_ORIGIN)
    if (parsed.origin !== SAFE_ORIGIN) return '/'
    if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) return '/'
    if (/^\/login(?:\/|$)/i.test(parsed.pathname)) return '/'
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return '/'
  }
}

/** 构造 401 会话过期重登目标地址 `/login?next=<encoded>`，内置开放重定向防护。 */
export function buildSessionExpiredLoginUrl(nextPath?: string | null): string {
  const safePath = sanitizeNextPath(nextPath)
  return `/login?next=${encodeURIComponent(safePath)}`
}

export interface UseUnsavedLeaveGuardOptions {
  dirty: boolean
  currentPath?: string
  onLeave?: (targetPath: string) => void
  onNavigateLogin?: (loginUrl: string) => void
}

export interface UnsavedLeaveGuardState {
  leaveDialogOpen: boolean
  pendingTarget: string | null
  sessionExpiredOpen: boolean
  loginUrl: string
  requestNavigation: (targetPath: string) => boolean
  cancelLeave: () => void
  confirmLeave: () => void
  triggerSessionExpired: (returnPath?: string) => void
  dismissSessionExpired: () => void
  proceedToLogin: () => void
}

/**
 * 未保存修改离页守卫与 401 会话过期跳转状态机：
 * - `dirty=true` 时自动注册 `beforeunload` 守卫并在站内跳转前弹确认弹窗；
 * - 收到 401 会话失效时展示会话过期提示，并强制使用经 `sanitizeNextPath` 过滤的 `/login?next=` 安全路径。
 */
export function useUnsavedLeaveGuard({ dirty, currentPath = '/', onLeave, onNavigateLogin }: UseUnsavedLeaveGuardOptions): UnsavedLeaveGuardState {
  const [leaveDialogOpen, setLeaveDialogOpen] = useState(false)
  const [pendingTarget, setPendingTarget] = useState<string | null>(null)
  const [sessionExpiredOpen, setSessionExpiredOpen] = useState(false)
  const [loginUrl, setLoginUrl] = useState(() => buildSessionExpiredLoginUrl(currentPath))

  useEffect(() => {
    if (!dirty) return
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [dirty])

  const requestNavigation = useCallback(
    (targetPath: string): boolean => {
      if (!dirty) {
        onLeave?.(targetPath)
        return true
      }
      setPendingTarget(targetPath)
      setLeaveDialogOpen(true)
      return false
    },
    [dirty, onLeave],
  )

  const cancelLeave = useCallback(() => {
    setLeaveDialogOpen(false)
    setPendingTarget(null)
  }, [])

  const confirmLeave = useCallback(() => {
    const target = pendingTarget
    setLeaveDialogOpen(false)
    setPendingTarget(null)
    if (target !== null) {
      onLeave?.(target)
    }
  }, [pendingTarget, onLeave])

  const triggerSessionExpired = useCallback(
    (returnPath?: string) => {
      const resolvedPath =
        returnPath ?? (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}${window.location.hash}` : currentPath)
      setLoginUrl(buildSessionExpiredLoginUrl(resolvedPath))
      setSessionExpiredOpen(true)
    },
    [currentPath],
  )

  const dismissSessionExpired = useCallback(() => {
    setSessionExpiredOpen(false)
  }, [])

  const proceedToLogin = useCallback(() => {
    setSessionExpiredOpen(false)
    if (onNavigateLogin) {
      onNavigateLogin(loginUrl)
    } else if (typeof window !== 'undefined') {
      window.location.assign(loginUrl)
    }
  }, [loginUrl, onNavigateLogin])

  return {
    leaveDialogOpen,
    pendingTarget,
    sessionExpiredOpen,
    loginUrl,
    requestNavigation,
    cancelLeave,
    confirmLeave,
    triggerSessionExpired,
    dismissSessionExpired,
    proceedToLogin,
  }
}
