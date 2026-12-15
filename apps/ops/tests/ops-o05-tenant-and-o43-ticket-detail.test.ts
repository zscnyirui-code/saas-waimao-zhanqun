// @vitest-environment happy-dom
// OPS-O05-O43-DETAILS 独立验收测试：
// 1. O05/O27 租户 360 详情页（/tenants/[tenantId]）：概览五维（身份/信任等级/钱包与额度/模型资格/风险标记）、
//    JIT 30 分钟临时只读状态机（未申请 / 审批中 / 已授权倒计时）、冻结/解冻与补账/冲正二次确认原生 <dialog>、诚实待接入提示；
// 2. O02 租户列表下钻链接（/tenants/[tenantId]）不破坏既有能力且零伪造数据；
// 3. O43 商户支持工单详情页（/tickets/[ticketId]）：待领取 / 处理中 / 已答复 / 邮件通知失败保底降级态、
//    原生 <dialog> 确认、重试邮件通知与站内保底送达提示；
// 4. 中英双语（zh-CN / en 无中文漏译）与键盘可访问性（Esc 关闭 <dialog> 并回焦触发按钮、无冗余 role/aria-modal）。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SectionPage from '@/app/[section]/page'
import TenantDetailPage from '@/app/tenants/[tenantId]/page'
import TicketDetailPage from '@/app/tickets/[ticketId]/page'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { TenantsWorkbench } from '@/components/workbench/overview-tenants'
import { TenantDetailWorkbench } from '@/components/workbench/tenant-detail'
import { TicketDetailWorkbench } from '@/components/workbench/ticket-detail'

const here = dirname(fileURLToPath(import.meta.url))

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  notFound: () => {
    throw new Error('Unexpected missing route')
  },
}))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

let activeLocale: 'zh-CN' | 'en' = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async () => () => (activeLocale === 'en' ? 'Skip to content' : '跳到正文'),
}))

function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('OPS-O05-O43-DETAILS · O05/O27 租户 360 详情页与列表下钻', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    refresh.mockReset()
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

  it('O05/O27 租户 360 详情页渲染完整五维概览、隐私隔离提示、返回租户导航高亮且无伪造数据', async () => {
    const page = await TenantDetailPage({
      params: Promise.resolve({ tenantId: 'tnt-alpha-01' }),
      searchParams: Promise.resolve({}),
    })
    await act(async () => root.render(h(StrictMode, null, page)))

    expect(host.querySelector('[data-ops-tenant-detail="tnt-alpha-01"]')).not.toBeNull()
    expect(host.querySelector('a[href="/tenants"][aria-current="page"]')).not.toBeNull()

    const text = host.textContent ?? ''
    expect(text).toContain('tnt-alpha-01')
    expect(text).toContain('身份')
    expect(text).toContain('信任等级')
    expect(text).toContain('钱包与额度')
    expect(text).toContain('模型资格')
    expect(text).toContain('风险标记')
    expect(text).toContain('待接入')
    expect(text).toContain('默认隐私隔离')
    expect(text).not.toMatch(/模拟|联调原型|prototype only|mocked/i)
  })

  it('O05/O27 JIT 30 分钟临时只读状态机覆盖未申请 / 审批中 / 已授权倒计时，且诚实提示后端待接入', async () => {
    const page = await TenantDetailPage({
      params: Promise.resolve({ tenantId: 'tnt-jit-02' }),
      searchParams: Promise.resolve({}),
    })
    await act(async () => root.render(h(StrictMode, null, page)))

    // 默认处于未申请态
    expect(host.querySelector('[data-jit-state="unrequested"]')).not.toBeNull()

    // 打开 JIT 申请弹窗并校验必填理由
    const jitTrigger = host.querySelector<HTMLButtonElement>('button[data-ops-action="jit-request"]')
    expect(jitTrigger).not.toBeNull()
    await act(async () => jitTrigger?.click())

    const jitDialog = host.querySelector<HTMLDialogElement>('dialog[data-ops-modal="jit-request"]')
    expect(jitDialog?.hasAttribute('open')).toBe(true)
    expect(jitDialog?.getAttribute('role')).toBeNull()
    expect(jitDialog?.getAttribute('aria-modal')).toBeNull()

    const submitBtn = jitDialog?.querySelector<HTMLButtonElement>('button[type="submit"]')
    await act(async () => submitBtn?.click())
    const reasonInput = jitDialog?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
    expect(reasonInput?.getAttribute('aria-invalid')).toBe('true')
    expect(jitDialog?.querySelector('[role="alert"]')).not.toBeNull()

    // 填写理由提交 → 进入审批中态并诚实声明后端接口待接入（不伪造已落库）
    await act(async () => {
      if (reasonInput) setNativeValue(reasonInput, '核查工单关联的询盘投递排障状态')
    })
    await act(async () => submitBtn?.click())
    expect(host.querySelector('[data-jit-state="pending_approval"]')).not.toBeNull()
    expect(host.querySelector('[data-jit-status-notice]')?.textContent).toContain('待接入')

    // 已授权倒计时态（30:00 倒计时 + 禁止导出提示 + 提前撤销入口）
    const authPage = await TenantDetailPage({
      params: Promise.resolve({ tenantId: 'tnt-jit-02' }),
      searchParams: Promise.resolve({ jit: 'authorized' }),
    })
    await act(async () => root.render(h(StrictMode, null, authPage)))
    expect(host.querySelector('[data-jit-state="authorized"]')).not.toBeNull()
    expect(host.querySelector('[data-jit-countdown]')?.textContent).toMatch(/30:00|29:5\d/)
    expect(host.querySelector('button[data-ops-action="jit-revoke"]')).not.toBeNull()
  })

  it('O05/O27 冻结/解冻与补账/冲正均使用原生 <dialog> 二次确认、必填原因校验与诚实待接入提示', async () => {
    const page = await TenantDetailPage({
      params: Promise.resolve({ tenantId: 'tnt-ops-03' }),
      searchParams: Promise.resolve({}),
    })
    await act(async () => root.render(h(StrictMode, null, page)))

    // 1. 冻结/解冻二次确认弹窗
    const freezeTrigger = host.querySelector<HTMLButtonElement>('button[data-ops-action="freeze-toggle"]')
    expect(freezeTrigger).not.toBeNull()
    await act(async () => freezeTrigger?.click())

    const freezeDialog = host.querySelector<HTMLDialogElement>('dialog[data-ops-modal="freeze-confirm"]')
    expect(freezeDialog?.hasAttribute('open')).toBe(true)
    expect(freezeDialog?.getAttribute('role')).toBeNull()
    expect(freezeDialog?.getAttribute('aria-modal')).toBeNull()
    expect(freezeDialog?.querySelector('button[data-safe-cancel]')).not.toBeNull()

    const freezeSubmit = freezeDialog?.querySelector<HTMLButtonElement>('button[type="submit"]')
    await act(async () => freezeSubmit?.click())
    const freezeReason = freezeDialog?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
    expect(freezeReason?.getAttribute('aria-invalid')).toBe('true')

    await act(async () => {
      if (freezeReason) setNativeValue(freezeReason, '配合风控复核临时冻结站点发布权限')
    })
    await act(async () => freezeSubmit?.click())
    expect(freezeDialog?.querySelector('[role="status"]')?.textContent).toContain('待接入')

    // 关闭冻结弹窗
    await act(async () => freezeDialog?.querySelector<HTMLButtonElement>('button[data-safe-cancel]')?.click())
    expect(freezeDialog?.hasAttribute('open')).toBe(false)

    // 2. 补账/冲正二次确认弹窗
    const ledgerTrigger = host.querySelector<HTMLButtonElement>('button[data-ops-action="ledger-adjust"]')
    expect(ledgerTrigger).not.toBeNull()
    await act(async () => ledgerTrigger?.click())

    const ledgerDialog = host.querySelector<HTMLDialogElement>('dialog[data-ops-modal="ledger-adjust"]')
    expect(ledgerDialog?.hasAttribute('open')).toBe(true)
    expect(ledgerDialog?.getAttribute('role')).toBeNull()
    expect(ledgerDialog?.getAttribute('aria-modal')).toBeNull()

    const ledgerSubmit = ledgerDialog?.querySelector<HTMLButtonElement>('button[type="submit"]')
    await act(async () => ledgerSubmit?.click())
    const amountInput = ledgerDialog?.querySelector<HTMLInputElement>('input[name="amount"]')
    const ledgerReason = ledgerDialog?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
    expect(amountInput?.getAttribute('aria-invalid')).toBe('true')
    expect(ledgerReason?.getAttribute('aria-invalid')).toBe('true')

    await act(async () => {
      if (amountInput) setNativeValue(amountInput, '50')
      if (ledgerReason) setNativeValue(ledgerReason, '账单争议核实后申请冲正流水')
    })
    await act(async () => ledgerSubmit?.click())
    expect(ledgerDialog?.querySelector('[role="status"]')?.textContent).toContain('待接入')
  })

  it('O02 租户列表页提供跳转到 /tenants/[tenantId] 的下钻链接并支持传入行数据下钻', async () => {
    const sectionPage = await SectionPage({
      params: Promise.resolve({ section: 'tenants' }),
      searchParams: Promise.resolve({}),
    })
    await act(async () => root.render(h(StrictMode, null, sectionPage)))

    const directLink = host.querySelector<HTMLAnchorElement>('a[data-ops-tenant-drilldown]')
    expect(directLink).not.toBeNull()
    expect(directLink?.getAttribute('href')).toMatch(/^\/tenants\/.+/)

    // 传入租户行时，每行包含对应 /tenants/[tenantId] 链接
    const htmlWithRows = renderToStaticMarkup(
      h(TenantsWorkbench, {
        wb: zhCN.workbench,
        tenants: [
          {
            tenantId: 'tnt-row-99',
            name: 'Demo Export Co',
            billing: '按量钱包',
            trustTier: 'T1',
            domain: 'example.test',
            wallet: '—',
            inquiries30d: '—',
            status: '正常',
          },
        ],
      }),
    )
    expect(htmlWithRows).toContain('href="/tenants/tnt-row-99"')
  })
})

describe('OPS-O05-O43-DETAILS · O43 商户支持工单详情页与邮件失败降级态', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    refresh.mockReset()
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

  it('O43 工单详情页覆盖待领取 / 处理中 / 已答复 / 邮件通知失败保底降级态四态与重试确认弹窗', async () => {
    const page = await TicketDetailPage({
      params: Promise.resolve({ ticketId: 'tkt-support-43' }),
      searchParams: Promise.resolve({ tenantId: 'tnt-alpha-01' }),
    })
    await act(async () => root.render(h(StrictMode, null, page)))

    expect(host.querySelector('[data-ops-ticket-detail="tkt-support-43"]')).not.toBeNull()
    expect(host.querySelector('[data-ticket-status="unassigned"]')).not.toBeNull()
    expect(host.querySelector('a[href="/tenants/tnt-alpha-01"]')).not.toBeNull()

    // 切换到全部四个状态检查完整覆盖
    for (const status of ['unassigned', 'in_progress', 'replied', 'email_failed_degraded'] as const) {
      const btn = host.querySelector<HTMLButtonElement>(`button[data-ticket-status-preview="${status}"]`)
      expect(btn, `缺少工单状态切换控件 ${status}`).not.toBeNull()
      await act(async () => btn?.click())
      expect(host.querySelector(`[data-ticket-status="${status}"]`)).not.toBeNull()
      expect(btn?.getAttribute('aria-pressed')).toBe('true')
    }

    // 在 email_failed_degraded 态展示站内保底降级提示与重试邮件弹窗
    const degradedAlert = host.querySelector('[data-email-degraded-alert]')
    expect(degradedAlert).not.toBeNull()
    expect(degradedAlert?.getAttribute('role')).toBe('alert')
    expect(degradedAlert?.textContent).toContain('邮件通知失败')

    const retryTrigger = host.querySelector<HTMLButtonElement>('button[data-ops-action="retry-email"]')
    expect(retryTrigger).not.toBeNull()
    await act(async () => retryTrigger?.click())

    const retryDialog = host.querySelector<HTMLDialogElement>('dialog[data-ops-modal="retry-email"]')
    expect(retryDialog?.hasAttribute('open')).toBe(true)
    expect(retryDialog?.getAttribute('role')).toBeNull()
    expect(retryDialog?.getAttribute('aria-modal')).toBeNull()

    const retryConfirm = retryDialog?.querySelector<HTMLButtonElement>('button[type="submit"]')
    await act(async () => retryConfirm?.click())
    expect(retryDialog?.querySelector('[role="status"]')?.textContent).toContain('待接入')
  })

  it('O43 工单回复表单拦截空白回复，有效回复弹出原生 <dialog> 二次确认并诚实声明待接入', async () => {
    const page = await TicketDetailPage({
      params: Promise.resolve({ ticketId: 'tkt-reply-09' }),
      searchParams: Promise.resolve({ status: 'in_progress' }),
    })
    await act(async () => root.render(h(StrictMode, null, page)))

    const replyFormSubmit = host.querySelector<HTMLButtonElement>('button[data-ops-action="reply-submit"]')
    expect(replyFormSubmit).not.toBeNull()
    await act(async () => replyFormSubmit?.click())

    const replyTextarea = host.querySelector<HTMLTextAreaElement>('textarea[name="replyBody"]')
    expect(replyTextarea?.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-reply-error]')?.getAttribute('role')).toBe('alert')

    await act(async () => {
      if (replyTextarea) setNativeValue(replyTextarea, '已收到您的域名配置咨询，请核对 DNS 记录后重试。')
    })
    await act(async () => replyFormSubmit?.click())

    const replyDialog = host.querySelector<HTMLDialogElement>('dialog[data-ops-modal="reply-confirm"]')
    expect(replyDialog?.hasAttribute('open')).toBe(true)
    const confirmSend = replyDialog?.querySelector<HTMLButtonElement>('button[type="submit"]')
    await act(async () => confirmSend?.click())
    expect(replyDialog?.querySelector('[role="status"]')?.textContent).toContain('待接入')
  })
})

describe('OPS-O05-O43-DETAILS · 中英双语与键盘 Esc 回焦可访问性', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'en'
    refresh.mockReset()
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

  it('英文模式下 O05/O27 租户 360 与 O43 工单详情页完全无中文漏译且 zh-CN/en 键集对称', () => {
    const tenantEnHtml = renderToStaticMarkup(h(TenantDetailWorkbench, { tenantId: 'tnt-en-01', locale: 'en', initialJitState: 'authorized' }))
    expect(tenantEnHtml).toContain('Pending connection')
    expect(tenantEnHtml).toContain('30:00')
    expect(tenantEnHtml).not.toMatch(/[\u4e00-\u9fff]/)

    const ticketEnHtml = renderToStaticMarkup(h(TicketDetailWorkbench, { ticketId: 'tkt-en-43', locale: 'en', initialStatus: 'email_failed_degraded' }))
    expect(ticketEnHtml).toContain('Pending connection')
    expect(ticketEnHtml).toContain('Email delivery failed')
    expect(ticketEnHtml).not.toMatch(/[\u4e00-\u9fff]/)

    const dir = join(here, '../src/components/messages')
    const zhFile = JSON.parse(readFileSync(join(dir, 'zh-CN.json'), 'utf8')) as Record<string, unknown>
    const enFile = JSON.parse(readFileSync(join(dir, 'en.json'), 'utf8')) as Record<string, unknown>
    const flatten = (obj: Record<string, unknown>, prefix = ''): string[] => {
      const out: string[] = []
      for (const [k, v] of Object.entries(obj)) {
        const key = prefix ? `${prefix}.${k}` : k
        if (typeof v === 'string') out.push(key)
        else if (v && typeof v === 'object') out.push(...flatten(v as Record<string, unknown>, key))
      }
      return out
    }
    expect(flatten(zhFile).sort()).toEqual(flatten(enFile).sort())
    expect(en.workbench.common.pendingBadge).toBe('Pending connection')
  })

  it('键盘 Esc 关闭原生 <dialog> 后关闭浮层并将焦点回焦至触发按钮', async () => {
    const page = await TenantDetailPage({
      params: Promise.resolve({ tenantId: 'tnt-a11y-01' }),
      searchParams: Promise.resolve({}),
    })
    await act(async () => root.render(h(StrictMode, null, page)))

    const freezeTrigger = host.querySelector<HTMLButtonElement>('button[data-ops-action="freeze-toggle"]')
    expect(freezeTrigger).not.toBeNull()
    await act(async () => {
      freezeTrigger?.focus()
      freezeTrigger?.click()
    })

    const freezeDialog = host.querySelector<HTMLDialogElement>('dialog[data-ops-modal="freeze-confirm"]')
    expect(freezeDialog?.hasAttribute('open')).toBe(true)

    const labelledBy = freezeDialog?.getAttribute('aria-labelledby')
    expect(labelledBy).toBeTruthy()
    expect(labelledBy ? host.querySelector(`#${CSS.escape(labelledBy)}`) : null).not.toBeNull()

    await act(async () => {
      freezeDialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })

    expect(freezeDialog?.hasAttribute('open')).toBe(false)
    expect(document.activeElement).toBe(freezeTrigger)
  })
})
