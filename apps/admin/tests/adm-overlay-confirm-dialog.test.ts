// @vitest-environment happy-dom
// ADM-OVERLAY-CONFIRM-DIALOG（UI-OV-01，P0）独立验收测试（J2-03 测试先行）：
// 覆盖：
// 1. 原生 <dialog> 基础原语（无冗余 role/aria-modal、aria-labelledby/describedby、1440 居中/390 底部全宽、Tokens v2、Esc 精准归焦）；
// 2. ConfirmDialog（default/danger 态、不可逆摘要、可选 confirmPhrase 精确匹配、未确认绝不触发 onConfirm/fetch、异步防重入与错误回显、中英文双语）；
// 3. useUnsavedLeaveGuard（beforeunload 守卫、站内离页确认状态机、401 会话过期 /login?next= 安全相对路径防开放重定向）。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, type ComponentType, createElement as h, type ReactNode, type RefObject, StrictMode, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const uiDir = join(here, '../src/components/ui')

interface DialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  closeLabel?: string
  dismissOnBackdrop?: boolean
  preventDismiss?: boolean
  returnFocusRef?: RefObject<HTMLElement | null>
  children?: ReactNode
  footer?: ReactNode
}

interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  tone?: 'default' | 'danger'
  summaryItems?: readonly { label: string; value: string }[]
  consequences?: readonly string[]
  confirmPhrase?: string
  confirmLabel?: string
  cancelLabel?: string
  confirmingLabel?: string
  confirmDisabled?: boolean
  unavailableNotice?: string
  locale?: string
  returnFocusRef?: RefObject<HTMLElement | null>
  onConfirm: () => void | Promise<void>
  onCancel?: () => void
}

interface UnsavedLeaveGuardApi {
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

interface UnsavedLeaveGuardModule {
  sanitizeNextPath: (nextPath?: string | null) => string
  buildSessionExpiredLoginUrl: (nextPath?: string | null) => string
  useUnsavedLeaveGuard: (options: {
    dirty: boolean
    currentPath?: string
    onLeave?: (targetPath: string) => void
    onNavigateLogin?: (loginUrl: string) => void
  }) => UnsavedLeaveGuardApi
}

async function loadUiModule<T>(filename: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(uiDir, filename))) as T
}

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('Missing HTMLInputElement value setter')
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function DialogHarness({ Dialog }: { Dialog: ComponentType<DialogProps> }) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  return h(
    'div',
    null,
    h('button', { ref: triggerRef, id: 'open-dialog-btn', type: 'button', onClick: () => setOpen(true) }, 'Open'),
    h(
      Dialog,
      {
        open,
        onOpenChange: setOpen,
        title: '发布确认',
        description: '确认后立即生效',
        closeLabel: '关闭',
        returnFocusRef: triggerRef,
      },
      h('p', null, 'Body content'),
    ),
  )
}

function DangerConfirmHarness({
  ConfirmDialog,
  locale,
  onConfirm,
  onCancel,
}: {
  ConfirmDialog: ComponentType<ConfirmDialogProps>
  locale: 'zh-CN' | 'en'
  onConfirm: () => void | Promise<void>
  onCancel: () => void
}) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  return h(
    'div',
    null,
    h('button', { ref: triggerRef, id: 'danger-trigger', type: 'button', onClick: () => setOpen(true) }, 'Delete workspace'),
    h(ConfirmDialog, {
      open,
      onOpenChange: setOpen,
      locale,
      tone: 'danger',
      title: locale === 'en' ? 'Delete workspace permanently' : '永久删除工作区',
      description: locale === 'en' ? 'This action cannot be undone.' : '删除后不可撤销。',
      summaryItems: [
        { label: locale === 'en' ? 'Workspace' : '工作区', value: 'acme-lighting' },
        { label: locale === 'en' ? 'Active release' : '线上版本', value: 'v18' },
      ],
      consequences: [locale === 'en' ? 'Buyer storefront goes offline immediately.' : '买家独立站将立即下线。'],
      confirmPhrase: 'acme-lighting',
      returnFocusRef: triggerRef,
      onConfirm,
      onCancel,
    }),
  )
}

function AsyncConfirmHarness({ ConfirmDialog, onConfirm }: { ConfirmDialog: ComponentType<ConfirmDialogProps>; onConfirm: () => void | Promise<void> }) {
  const [open, setOpen] = useState(true)
  return h(ConfirmDialog, {
    open,
    onOpenChange: setOpen,
    locale: 'zh-CN',
    tone: 'default',
    title: '确认回滚到 v17',
    onConfirm,
  })
}

function LeaveGuardHarness({
  useGuard,
  dirty,
  onLeave,
  onNavigateLogin,
  capture,
}: {
  useGuard: UnsavedLeaveGuardModule['useUnsavedLeaveGuard']
  dirty: boolean
  onLeave: (targetPath: string) => void
  onNavigateLogin: (loginUrl: string) => void
  capture: (api: UnsavedLeaveGuardApi) => void
}) {
  const api = useGuard({ dirty, currentPath: '/editor', onLeave, onNavigateLogin })
  capture(api)
  return h('div', { 'data-leave-open': String(api.leaveDialogOpen), 'data-expired-open': String(api.sessionExpiredOpen) })
}

describe('ADM-OVERLAY-CONFIRM-DIALOG · 原语文件完备性、Tokens v2 与双语字典卫生', () => {
  it('全部原语、双语字典与 index.ts 导出完整，禁止硬编码十六进制色值与内部代号泄漏', () => {
    const expectedFiles = [
      'dialog.tsx',
      'confirm-dialog.tsx',
      'confirm-dialog-messages.zh-CN.json',
      'confirm-dialog-messages.en.json',
      'use-unsaved-leave-guard.ts',
    ]
    for (const rel of expectedFiles) {
      expect(existsSync(join(uiDir, rel)), `缺少 ${rel}`).toBe(true)
    }

    const indexSrc = readFileSync(join(uiDir, 'index.ts'), 'utf8')
    expect(indexSrc).toContain("./dialog'")
    expect(indexSrc).toContain("./confirm-dialog'")
    expect(indexSrc).toContain("./use-unsaved-leave-guard'")

    for (const rel of ['dialog.tsx', 'confirm-dialog.tsx']) {
      const src = readFileSync(join(uiDir, rel), 'utf8')
      expect(src, `${rel} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }

    const zh = JSON.parse(readFileSync(join(uiDir, 'confirm-dialog-messages.zh-CN.json'), 'utf8')) as Record<string, string>
    const en = JSON.parse(readFileSync(join(uiDir, 'confirm-dialog-messages.en.json'), 'utf8')) as Record<string, string>
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    for (const [k, v] of Object.entries(zh)) {
      expect(v.trim(), `zh:${k}`).not.toBe('')
      expect(v, `zh:${k}`).not.toMatch(/OY05|OY06|OY07|OG07|OX01|原型|模拟|prototype/i)
    }
    for (const [k, v] of Object.entries(en)) {
      expect(v.trim(), `en:${k}`).not.toBe('')
      expect(v, `en:${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en:${k}`).not.toMatch(/OY05|OY06|OY07|OG07|OX01|prototype/i)
    }
  })
})

describe('ADM-OVERLAY-CONFIRM-DIALOG · 原生 <dialog> 与 ConfirmDialog 高危确认契约', () => {
  const network = vi.fn()
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    network.mockReset()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', network)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    expect(network).not.toHaveBeenCalled()
    expect(localStorage.length + sessionStorage.length).toBe(0)
  })

  it('Dialog：原生 <dialog> + showModal()、无冗余 role/aria-modal、aria-labelledby/describedby、响应式与 Esc 归焦触发器', async () => {
    const { Dialog } = await loadUiModule<{ Dialog: ComponentType<DialogProps> }>('dialog.tsx')
    await act(async () => root.render(h(StrictMode, null, h(DialogHarness, { Dialog }))))

    const trigger = host.querySelector<HTMLButtonElement>('#open-dialog-btn')
    const dialog = host.querySelector<HTMLDialogElement>('dialog')
    expect(trigger).not.toBeNull()
    expect(dialog).not.toBeNull()
    if (!trigger || !dialog) return

    expect(dialog.getAttribute('role')).toBeNull()
    expect(dialog.getAttribute('aria-modal')).toBeNull()
    expect(dialog.className).toContain('max-sm:w-full')
    expect(dialog.className).toContain('shadow-[var(--shadow-floating)]')
    expect(dialog.className).toContain('motion-safe:')

    const showModalSpy = vi.spyOn(dialog, 'showModal')
    trigger.focus()
    await act(async () => trigger.click())
    expect(showModalSpy).toHaveBeenCalledTimes(1)
    expect(dialog.open).toBe(true)

    const labelledBy = dialog.getAttribute('aria-labelledby')
    const describedBy = dialog.getAttribute('aria-describedby')
    expect(labelledBy).toBeTruthy()
    expect(describedBy).toBeTruthy()
    expect(dialog.querySelector(`#${labelledBy}`)?.textContent).toBe('发布确认')
    expect(dialog.querySelector(`#${describedBy}`)?.textContent).toBe('确认后立即生效')

    // 模拟 Esc / 原生关闭 -> 归焦触发按钮
    await act(async () => dialog.close())
    expect(dialog.open).toBe(false)
    expect(document.activeElement).toBe(trigger)
  })

  it.each(['zh-CN', 'en'] as const)('ConfirmDialog (%s)：未确认绝不触发 onConfirm，取消与 Esc 精准归焦，confirmPhrase 不匹配时禁用按钮', async (locale) => {
    const { ConfirmDialog } = await loadUiModule<{ ConfirmDialog: ComponentType<ConfirmDialogProps> }>('confirm-dialog.tsx')
    const onConfirm = vi.fn()
    const onCancel = vi.fn()

    await act(async () => root.render(h(StrictMode, null, h(DangerConfirmHarness, { ConfirmDialog, locale, onConfirm, onCancel }))))

    const trigger = host.querySelector<HTMLButtonElement>('#danger-trigger')
    const dialog = host.querySelector<HTMLDialogElement>('dialog')
    expect(trigger).not.toBeNull()
    expect(dialog).not.toBeNull()
    if (!trigger || !dialog) return

    // 1) 打开后直接点取消 -> onConfirm 调用次数 === 0，归焦触发按钮
    trigger.focus()
    await act(async () => trigger.click())
    expect(dialog.open).toBe(true)
    if (locale === 'en') {
      expect(dialog.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }

    const cancelBtn = dialog.querySelector<HTMLButtonElement>('button[data-action="cancel"]')
    const confirmBtn = dialog.querySelector<HTMLButtonElement>('button[data-action="confirm"]')
    const phraseInput = dialog.querySelector<HTMLInputElement>('input[data-field="confirm-phrase"]')
    expect(cancelBtn).not.toBeNull()
    expect(confirmBtn).not.toBeNull()
    expect(phraseInput).not.toBeNull()
    if (!cancelBtn || !confirmBtn || !phraseInput) return

    expect(cancelBtn.className).toContain('min-h-11')
    expect(confirmBtn.className).toContain('min-h-11')
    expect(confirmBtn.className).toContain('bg-danger')
    expect(confirmBtn.disabled).toBe(true)

    await act(async () => cancelBtn.click())
    expect(dialog.open).toBe(false)
    expect(onConfirm).toHaveBeenCalledTimes(0)
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(trigger)

    // 2) 再次打开，输入不匹配词时确认按钮始终禁用，Esc 关闭归焦触发按钮且 onConfirm === 0
    await act(async () => trigger.click())
    expect(dialog.open).toBe(true)
    for (const bad of ['acme', 'ACME-LIGHTING', 'acme-lighting ']) {
      await act(async () => setNativeInputValue(phraseInput, bad))
      expect(confirmBtn.disabled, `phrase=${bad}`).toBe(true)
    }
    await act(async () => dialog.close())
    expect(dialog.open).toBe(false)
    expect(onConfirm).toHaveBeenCalledTimes(0)
    expect(document.activeElement).toBe(trigger)

    // 3) 第三次打开，输入精确确认词后启用并触发一次 onConfirm
    await act(async () => trigger.click())
    expect(phraseInput.value).toBe('')
    expect(confirmBtn.disabled).toBe(true)
    await act(async () => setNativeInputValue(phraseInput, 'acme-lighting'))
    expect(confirmBtn.disabled).toBe(false)
    await act(async () => confirmBtn.click())
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(dialog.open).toBe(false)
  })

  it('ConfirmDialog：异步提交中防重入且阻止 Esc 关闭，失败时展示 role="alert" 并保持弹窗供重试', async () => {
    const { ConfirmDialog } = await loadUiModule<{ ConfirmDialog: ComponentType<ConfirmDialogProps> }>('confirm-dialog.tsx')
    let rejectConfirm: ((err: Error) => void) | null = null
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectConfirm = reject
        }),
    )

    await act(async () => root.render(h(StrictMode, null, h(AsyncConfirmHarness, { ConfirmDialog, onConfirm }))))

    const dialog = host.querySelector<HTMLDialogElement>('dialog')
    const confirmBtn = dialog?.querySelector<HTMLButtonElement>('button[data-action="confirm"]')
    expect(dialog?.open).toBe(true)
    expect(confirmBtn).not.toBeNull()
    if (!dialog || !confirmBtn) return

    await act(async () => {
      confirmBtn.click()
    })
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(confirmBtn.disabled).toBe(true)
    expect(confirmBtn.getAttribute('aria-busy')).toBe('true')

    // 重复点击与提交中 Esc 均被阻止
    await act(async () => {
      confirmBtn.click()
    })
    expect(onConfirm).toHaveBeenCalledTimes(1)

    const cancelEvent = new Event('cancel', { cancelable: true })
    await act(async () => {
      dialog.dispatchEvent(cancelEvent)
    })
    expect(cancelEvent.defaultPrevented).toBe(true)

    // 异步失败 -> 弹窗保持打开并展示 role="alert"
    await act(async () => {
      rejectConfirm?.(new Error('回滚接口暂时不可用'))
    })
    expect(dialog.open).toBe(true)
    expect(confirmBtn.disabled).toBe(false)
    const alert = dialog.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('回滚接口暂时不可用')
  })
})

describe('ADM-OVERLAY-CONFIRM-DIALOG · 未保存离页守卫与 401 防开放重定向', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('sanitizeNextPath 与 buildSessionExpiredLoginUrl 放行合法站内路径，拒绝一切外部绝对 URL 开放重定向', async () => {
    const { sanitizeNextPath, buildSessionExpiredLoginUrl } = await loadUiModule<UnsavedLeaveGuardModule>('use-unsaved-leave-guard.ts')

    expect(sanitizeNextPath('/editor')).toBe('/editor')
    expect(sanitizeNextPath('/site/releases?tab=qa#top')).toBe('/site/releases?tab=qa#top')
    expect(buildSessionExpiredLoginUrl('/editor?page=home')).toBe('/login?next=%2Feditor%3Fpage%3Dhome')

    const malicious = [
      'https://evil.example/phish',
      'http://evil.example',
      '//evil.example/steal',
      '/\\evil.example',
      '///evil.example',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'ftp://evil.example/file',
      '/login?next=/editor',
      '',
      '   ',
      null,
      undefined,
    ]
    for (const bad of malicious) {
      expect(sanitizeNextPath(bad), `bad=${String(bad)}`).toBe('/')
      expect(buildSessionExpiredLoginUrl(bad), `bad=${String(bad)}`).toBe('/login?next=%2F')
    }
  })

  it('useUnsavedLeaveGuard：dirty=true 拦截 beforeunload 与站内跳转；401 会话过期强制安全跳转', async () => {
    const { useUnsavedLeaveGuard } = await loadUiModule<UnsavedLeaveGuardModule>('use-unsaved-leave-guard.ts')
    const onLeave = vi.fn()
    const onNavigateLogin = vi.fn()
    const apiRef: { current: UnsavedLeaveGuardApi | null } = { current: null }
    const capture = (nextApi: UnsavedLeaveGuardApi) => {
      apiRef.current = nextApi
    }

    await act(async () =>
      root.render(h(StrictMode, null, h(LeaveGuardHarness, { useGuard: useUnsavedLeaveGuard, dirty: true, onLeave, onNavigateLogin, capture }))),
    )

    // 1) beforeunload 在 dirty=true 时阻止默认离页
    const unloadDirty = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadDirty)
    expect(unloadDirty.defaultPrevented).toBe(true)

    // 2) 站内跳转被拦截 -> 取消不离开 -> 确认才触发 onLeave
    let allowed = true
    await act(async () => {
      allowed = apiRef.current?.requestNavigation('/settings') ?? true
    })
    expect(allowed).toBe(false)
    expect(apiRef.current?.leaveDialogOpen).toBe(true)
    expect(onLeave).not.toHaveBeenCalled()

    await act(async () => apiRef.current?.cancelLeave())
    expect(apiRef.current?.leaveDialogOpen).toBe(false)
    expect(onLeave).not.toHaveBeenCalled()

    await act(async () => {
      apiRef.current?.requestNavigation('/site/releases')
    })
    await act(async () => apiRef.current?.confirmLeave())
    expect(apiRef.current?.leaveDialogOpen).toBe(false)
    expect(onLeave).toHaveBeenCalledWith('/site/releases')

    // 3) 401 会话过期拒绝外部 URL 并构造安全 /login?next=
    await act(async () => apiRef.current?.triggerSessionExpired('https://evil.example/hijack'))
    expect(apiRef.current?.sessionExpiredOpen).toBe(true)
    expect(apiRef.current?.loginUrl).toBe('/login?next=%2F')

    await act(async () => apiRef.current?.proceedToLogin())
    expect(onNavigateLogin).toHaveBeenCalledWith('/login?next=%2F')

    // 4) dirty=false 时不再拦截 beforeunload 与站内跳转
    await act(async () =>
      root.render(h(StrictMode, null, h(LeaveGuardHarness, { useGuard: useUnsavedLeaveGuard, dirty: false, onLeave, onNavigateLogin, capture }))),
    )
    const unloadClean = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadClean)
    expect(unloadClean.defaultPrevented).toBe(false)

    await act(async () => {
      allowed = apiRef.current?.requestNavigation('/wallet') ?? false
    })
    expect(allowed).toBe(true)
    expect(onLeave).toHaveBeenLastCalledWith('/wallet')
  })
})
