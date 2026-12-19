// @vitest-environment happy-dom
// OPS-LAUNCH-POLISH 独立验收测试（运营台上线打磨）：
// 1. /login 表单无障碍校验、错误聚焦（email / totp / unavailable）、错误后保留已填邮箱与 identifier 输入提示；
// 2. 全部工作台与详情页表单校验失败时将焦点移至首个错误字段（Tenants JIT / Knowledge / TenantDetail / TicketDetail）；
// 3. 语义表格容器 keyboard-scrollable（tabIndex=0）、跳过导航目标 <main tabIndex=-1>、Tokens v2 视觉与交互一致；
// 4. 全站所有页面导出独立 generateMetadata 标题、图标 /icon.svg 与 /robots.txt 资源完备且允许未登录访问、只读抽屉支持背景轻触关闭并回焦。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as sectionPageMod from '@/app/[section]/page'
import type { OpsLoginFormState } from '@/app/login/actions'
import { OpsLoginForm } from '@/app/login/login-form'
import * as loginPageMod from '@/app/login/page'
import * as homePageMod from '@/app/page'
import * as tenantDetailPageMod from '@/app/tenants/[tenantId]/page'
import * as ticketDetailPageMod from '@/app/tickets/[ticketId]/page'
import { OpsShell } from '@/components/ops-shell'
import { OpsTriStatePanel } from '@/components/ops-tristate'
import { OpsConsoleWorkbench } from '@/components/ops-workbench'
import { TenantDetailWorkbench } from '@/components/workbench/tenant-detail'
import { TicketDetailWorkbench } from '@/components/workbench/ticket-detail'
import { isOpsPublicPath } from '@/server/staff-session'

const here = dirname(fileURLToPath(import.meta.url))
const opsRoot = join(here, '..')

const { mockSignInAction, mockLocale } = vi.hoisted(() => ({
  mockSignInAction: vi.fn<(_prev: OpsLoginFormState, formData: FormData) => Promise<OpsLoginFormState>>(),
  mockLocale: { value: 'zh-CN' as 'zh-CN' | 'en' },
}))

vi.mock('@/app/login/actions', () => ({
  signInOpsStaffAction: mockSignInAction,
  signOutOpsStaffAction: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  notFound: () => {
    throw new Error('Unexpected notFound')
  },
}))

vi.mock('next-intl/server', () => ({
  getLocale: async () => mockLocale.value,
  getTranslations: async () => (key?: string) => {
    if (key === 'ops.title' || key === 'title') return mockLocale.value === 'en' ? 'Platform Operations' : '平台运营台'
    return mockLocale.value === 'en' ? 'Skip to content' : '跳到正文'
  },
}))

vi.mock('@/components/language-switcher', () => ({
  LanguageSwitcher: () => null,
}))

type MetadataFn = (args?: unknown) => Promise<{ title?: unknown }>

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function submitForm(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

describe('OPS-LAUNCH-POLISH · /login 表单校验、2FA 交互、错误聚焦与无障碍', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    mockLocale.value = 'zh-CN'
    mockSignInAction.mockReset()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('登录表单支持 noValidate 无障碍校验：非法邮箱或 6 位 TOTP 拦截提交、标红 aria-invalid、关联 aria-describedby 并将焦点移至首个错误字段', async () => {
    await act(async () => root.render(h(StrictMode, null, h(OpsLoginForm, { locale: 'zh-CN', nextPath: '/tenants', localDevTotpHint: '246810' }))))

    const form = host.querySelector<HTMLFormElement>('form')
    const email = host.querySelector<HTMLInputElement>('input[name="email"]')
    const totp = host.querySelector<HTMLInputElement>('input[name="totp"]')
    const submitBtn = host.querySelector<HTMLButtonElement>('button[type="submit"]')

    expect(form?.noValidate).toBe(true)
    expect(email?.getAttribute('aria-invalid')).toBe('false')
    expect(totp?.getAttribute('aria-invalid')).toBe('false')
    expect(email?.getAttribute('autocorrect')).toBe('off')
    expect(email?.getAttribute('autocapitalize')).toBe('none')
    expect(email?.getAttribute('enterkeyhint')).toBe('next')
    expect(totp?.getAttribute('enterkeyhint')).toBe('done')
    expect(submitBtn?.className).toContain('ui-press-primary')

    // 1. 空白提交 -> 聚焦邮箱、标红并展示 alert，不触发服务端 action
    await act(async () => {
      submitBtn?.focus()
      if (form) submitForm(form)
    })
    expect(mockSignInAction).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(email)
    expect(email?.getAttribute('aria-invalid')).toBe('true')
    const emailAlert = host.querySelector<HTMLElement>('[role="alert"]')
    expect(emailAlert?.id).toBeTruthy()
    expect(email?.getAttribute('aria-describedby') ?? '').toContain(emailAlert?.id ?? '')

    // 2. 填有效邮箱但 TOTP 非 6 位数字 -> 清除邮箱错误，聚焦 TOTP 并关联错误提示（同时保留提示语 ID）
    await act(async () => {
      if (email) setInputValue(email, 'ops.admin@platform.local')
      if (totp) setInputValue(totp, '12a')
    })
    expect(email?.getAttribute('aria-invalid')).toBe('false')

    await act(async () => {
      submitBtn?.focus()
      if (form) submitForm(form)
    })
    expect(mockSignInAction).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(totp)
    expect(totp?.getAttribute('aria-invalid')).toBe('true')
    const totpAlert = host.querySelector<HTMLElement>('[role="alert"]')
    expect(totpAlert?.id).toBeTruthy()
    expect(totp?.getAttribute('aria-describedby') ?? '').toContain(totpAlert?.id ?? '')
  })

  it('服务端返回 totp_mismatch 时保留已填邮箱、将焦点移至 TOTP 输入框并设置 aria-invalid；返回 unavailable 时聚焦错误提示框', async () => {
    mockSignInAction.mockResolvedValueOnce({ errorCode: 'totp_mismatch' })

    await act(async () => root.render(h(StrictMode, null, h(OpsLoginForm, { locale: 'en', nextPath: '/', localDevTotpHint: '246810' }))))

    const email = host.querySelector<HTMLInputElement>('input[name="email"]')
    const totp = host.querySelector<HTMLInputElement>('input[name="totp"]')
    const submitBtn = host.querySelector<HTMLButtonElement>('button[type="submit"]')

    await act(async () => {
      if (email) setInputValue(email, 'ops.admin@platform.local')
      if (totp) setInputValue(totp, '000000')
    })
    await act(async () => {
      submitBtn?.click()
    })

    expect(mockSignInAction).toHaveBeenCalledTimes(1)
    expect(email?.value).toBe('ops.admin@platform.local')
    expect(totp?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(totp)

    // 再次提交返回 unavailable -> 焦点移至错误提示框
    mockSignInAction.mockResolvedValueOnce({ errorCode: 'unavailable' })
    await act(async () => {
      if (totp) setInputValue(totp, '246810')
    })
    await act(async () => {
      submitBtn?.click()
    })
    const unavailableAlert = host.querySelector<HTMLElement>('[role="alert"]')
    expect(unavailableAlert).not.toBeNull()
    expect(document.activeElement).toBe(unavailableAlert)
  })
})

describe('OPS-LAUNCH-POLISH · 工作台与详情页表单错误聚焦、表格键盘滚动、只读抽屉轻触关闭与外壳可访问性', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    mockLocale.value = 'zh-CN'
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('O02 租户 JIT 抽屉与 O42 知识库新建抽屉：空字段提交时将焦点精确移至首个错误字段，且表格容器具备 tabIndex=0 键盘滚动能力', async () => {
    // 1. O02 Tenants JIT drawer
    await act(async () => root.render(h(StrictMode, null, h(OpsConsoleWorkbench, { section: 'tenants', locale: 'zh-CN' }))))
    const tableSection = host.querySelector('table')?.closest('section')
    expect(tableSection?.getAttribute('tabindex')).toBe('0')

    const jitTrigger = host.querySelector<HTMLButtonElement>('button[data-ops-drawer-trigger="jit-readonly"]')
    await act(async () => jitTrigger?.click())
    const jitDialog = host.querySelector<HTMLDialogElement>('dialog[data-ops-drawer="jit-readonly"][open]')
    const jitSubmit = jitDialog?.querySelector<HTMLButtonElement>('button[type="submit"]')
    const jitReason = jitDialog?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')

    await act(async () => {
      jitSubmit?.focus()
      jitSubmit?.click()
    })
    expect(jitReason?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(jitReason)

    // 2. O42 Knowledge drawer
    await act(async () => root.render(h(StrictMode, null, h(OpsConsoleWorkbench, { section: 'knowledge', locale: 'zh-CN' }))))
    const kbTrigger = host.querySelector<HTMLButtonElement>('button[data-ops-drawer-trigger="knowledge-new-entry"]')
    await act(async () => kbTrigger?.click())
    const kbDialog = host.querySelector<HTMLDialogElement>('dialog[data-ops-drawer="knowledge-new-entry"][open]')
    const kbInputs = kbDialog ? Array.from(kbDialog.querySelectorAll<HTMLInputElement>('input[required]')) : []
    const kbSubmit = kbDialog?.querySelector<HTMLButtonElement>('button[type="submit"]')
    expect(kbInputs).toHaveLength(2)

    await act(async () => {
      kbSubmit?.focus()
      kbSubmit?.click()
    })
    expect(document.activeElement).toBe(kbInputs[0])

    await act(async () => {
      if (kbInputs[0]) setInputValue(kbInputs[0], '欧盟 CE 适用规范')
    })
    await act(async () => {
      kbSubmit?.focus()
      kbSubmit?.click()
    })
    expect(document.activeElement).toBe(kbInputs[1])
  })

  it('O05 租户详情（JIT/冻结/补账弹窗）与 O43 工单回复表单：校验失败立即将焦点移至首个错误字段', async () => {
    // TenantDetailWorkbench
    await act(async () =>
      root.render(h(StrictMode, null, h(TenantDetailWorkbench, { tenantId: 'tnt-focus-01', locale: 'zh-CN', initialJitState: 'unrequested' }))),
    )

    // JIT request modal
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-ops-action="jit-request"]')?.click())
    const jitDialog = host.querySelector<HTMLDialogElement>('dialog[data-ops-modal="jit-request"][open]')
    const jitReason = jitDialog?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
    await act(async () => jitDialog?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click())
    expect(document.activeElement).toBe(jitReason)
    await act(async () => jitDialog?.querySelector<HTMLButtonElement>('[data-safe-cancel]')?.click())

    // Freeze confirm modal
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-ops-action="freeze-toggle"]')?.click())
    const freezeDialog = host.querySelector<HTMLDialogElement>('dialog[data-ops-modal="freeze-confirm"][open]')
    const freezeReason = freezeDialog?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
    await act(async () => freezeDialog?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click())
    expect(document.activeElement).toBe(freezeReason)
    await act(async () => freezeDialog?.querySelector<HTMLButtonElement>('[data-safe-cancel]')?.click())

    // Ledger adjust modal: amount first, then reason
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-ops-action="ledger-adjust"]')?.click())
    const ledgerDialog = host.querySelector<HTMLDialogElement>('dialog[data-ops-modal="ledger-adjust"][open]')
    const amountInput = ledgerDialog?.querySelector<HTMLInputElement>('input[name="amount"]')
    const ledgerReason = ledgerDialog?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
    await act(async () => ledgerDialog?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click())
    expect(document.activeElement).toBe(amountInput)

    await act(async () => {
      if (amountInput) setInputValue(amountInput, '88.5')
    })
    await act(async () => ledgerDialog?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click())
    expect(document.activeElement).toBe(ledgerReason)
    await act(async () => ledgerDialog?.querySelector<HTMLButtonElement>('[data-safe-cancel]')?.click())

    // TicketDetailWorkbench reply validation focus
    await act(async () =>
      root.render(h(StrictMode, null, h(TicketDetailWorkbench, { ticketId: 'tkt-focus-43', locale: 'zh-CN', initialStatus: 'in_progress' }))),
    )
    const replyTextarea = host.querySelector<HTMLTextAreaElement>('textarea[name="replyBody"]')
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-ops-action="reply-submit"]')?.click())
    expect(replyTextarea?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(replyTextarea)
  })

  it('只读说明抽屉支持点击遮罩轻触关闭并回焦原触发按钮；OpsShell main 支持跳过导航聚焦且重试按钮具备按压反馈', async () => {
    await act(async () => root.render(h(StrictMode, null, h(OpsConsoleWorkbench, { section: 'kyb', locale: 'zh-CN' }))))
    const trigger = host.querySelector<HTMLButtonElement>('button[data-ops-drawer-trigger="kyb-checklist"]')
    await act(async () => {
      trigger?.focus()
      trigger?.click()
    })
    const drawer = host.querySelector<HTMLDialogElement>('dialog[data-ops-drawer="kyb-checklist"][open]')
    expect(drawer).not.toBeNull()
    if (drawer) {
      vi.spyOn(drawer, 'getBoundingClientRect').mockReturnValue(new DOMRect(992, 0, 448, 900))
      await act(async () => {
        drawer.dispatchEvent(new PointerEvent('pointerdown', { clientX: 120, clientY: 200, bubbles: true }))
        drawer.dispatchEvent(new PointerEvent('pointerup', { clientX: 120, clientY: 200, bubbles: true }))
      })
    }
    expect(drawer?.hasAttribute('open')).toBe(false)
    expect(document.activeElement).toBe(trigger)

    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(
            OpsShell,
            { current: '/', locale: 'zh-CN', title: '运营总览', skipToContentLabel: '跳到正文', languageSwitcher: null },
            h(OpsTriStatePanel, { section: 'overview', locale: 'zh-CN', initialState: 'error' }),
          ),
        ),
      ),
    )
    const main = host.querySelector('main#main')
    expect(main?.getAttribute('tabindex')).toBe('-1')
    const retryBtn = host.querySelector('button[data-ops-action="retry"]')
    expect(retryBtn?.className).toContain('ui-press-outline')
  })
})

describe('OPS-LAUNCH-POLISH · 全站唯一页面标题、静态图标与公共路径白名单', () => {
  it('全部页面路由导出独立 generateMetadata 标题（WCAG 2.4.2），中英文均有明确页面标识', async () => {
    mockLocale.value = 'zh-CN'
    const loginMeta = (loginPageMod as { generateMetadata?: MetadataFn }).generateMetadata
    const homeMeta = (homePageMod as { generateMetadata?: MetadataFn }).generateMetadata
    const sectionMeta = (sectionPageMod as { generateMetadata?: MetadataFn }).generateMetadata
    const tenantMeta = (tenantDetailPageMod as { generateMetadata?: MetadataFn }).generateMetadata
    const ticketMeta = (ticketDetailPageMod as { generateMetadata?: MetadataFn }).generateMetadata

    expect(typeof loginMeta).toBe('function')
    expect(typeof homeMeta).toBe('function')
    expect(typeof sectionMeta).toBe('function')
    expect(typeof tenantMeta).toBe('function')
    expect(typeof ticketMeta).toBe('function')

    const titles = [
      (await loginMeta?.())?.title,
      (await homeMeta?.())?.title,
      (await sectionMeta?.({ params: Promise.resolve({ section: 'knowledge' }) }))?.title,
      (await tenantMeta?.({ params: Promise.resolve({ tenantId: 'tnt-01' }) }))?.title,
      (await ticketMeta?.({ params: Promise.resolve({ ticketId: 'tkt-43' }) }))?.title,
    ]
    for (const title of titles) {
      expect(typeof title).toBe('string')
      expect(String(title).trim().length).toBeGreaterThan(0)
    }
    expect(new Set(titles).size).toBe(titles.length)

    mockLocale.value = 'en'
    const enLoginTitle = (await loginMeta?.())?.title
    expect(String(enLoginTitle)).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('提供 /icon.svg 与 /robots.txt 静态资源并放行公开路径，globals.css 为 aria-invalid 控件提供 Tokens v2 错误边框', () => {
    const iconPath = join(opsRoot, 'public/icon.svg')
    const robotsPath = join(opsRoot, 'public/robots.txt')
    const cssPath = join(opsRoot, 'src/app/globals.css')

    expect(existsSync(iconPath), '缺少 apps/ops/public/icon.svg').toBe(true)
    expect(readFileSync(iconPath, 'utf8')).toContain('<svg')
    expect(existsSync(robotsPath), '缺少 apps/ops/public/robots.txt').toBe(true)
    expect(readFileSync(robotsPath, 'utf8')).toContain('Disallow: /')
    expect(isOpsPublicPath('/icon.svg')).toBe(true)
    expect(readFileSync(cssPath, 'utf8')).toContain('aria-invalid="true"')
  })
})
