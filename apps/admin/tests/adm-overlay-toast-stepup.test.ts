import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  enqueueToast,
  MAX_VISIBLE_TOASTS,
  removeToast,
  validateStepUpTotpCode,
} from '../src/components/ui/toast-store'

const ADMIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('ADM-OVERLAY-TOAST-STEPUP · OG05 全局 Toast 与 OX01 高敏操作二次验证弹窗', () => {
  it('toast-store 不声明 use client，队列限流、去重消隐与 6 位 TOTP 校验准确', () => {
    const storeSrc = readFileSync(path.join(ADMIN_ROOT, 'src/components/ui/toast-store.ts'), 'utf8').trimStart()
    expect(storeSrc.startsWith("'use client'") || storeSrc.startsWith('"use client"')).toBe(false)

    let queue = enqueueToast([], { id: 't1', tone: 'info', message: 'Saved' })
    queue = enqueueToast(queue, { id: 't2', tone: 'success', message: 'Published' })
    queue = enqueueToast(queue, { id: 't3', tone: 'warn', message: 'Check DNS' })
    queue = enqueueToast(queue, { id: 't4', tone: 'danger', message: 'Failed' })
    queue = enqueueToast(queue, { id: 't5', tone: 'info', message: 'Overflow' })

    expect(queue.length).toBe(MAX_VISIBLE_TOASTS)
    expect(queue.map((t) => t.id)).toEqual(['t2', 't3', 't4', 't5'])
    expect(removeToast(queue, 't3').map((t) => t.id)).toEqual(['t2', 't4', 't5'])

    expect(validateStepUpTotpCode('123456')).toBe(true)
    expect(validateStepUpTotpCode(' 654321 ')).toBe(true)
    expect(validateStepUpTotpCode('12345')).toBe(false)
    expect(validateStepUpTotpCode('1234567')).toBe(false)
    expect(validateStepUpTotpCode('12a456')).toBe(false)
    expect(validateStepUpTotpCode('')).toBe(false)
  })

  it('ToastProvider 已挂载到 RootLayout，且 ToastViewport 与 StepUpDialog 遵循无障碍与原生 dialog 规范', () => {
    const layoutSrc = readFileSync(path.join(ADMIN_ROOT, 'src/app/layout.tsx'), 'utf8')
    const toastSrc = readFileSync(path.join(ADMIN_ROOT, 'src/components/ui/toast-viewport.tsx'), 'utf8')
    const stepUpSrc = readFileSync(path.join(ADMIN_ROOT, 'src/components/ui/step-up-dialog.tsx'), 'utf8')

    expect(layoutSrc).toContain('ToastProvider')
    expect(toastSrc).toContain('aria-live="polite"')
    expect(toastSrc).toContain('role="status"')
    expect(toastSrc).toContain('role="alert"')
    expect(toastSrc).toContain('min-h-11')

    expect(stepUpSrc).toContain('<dialog')
    expect(stepUpSrc).toContain('showModal')
    expect(stepUpSrc).toContain('one-time-code')
    expect(stepUpSrc).toContain('role="alert"')
    expect(stepUpSrc).toContain('min-h-11')
  })
})
