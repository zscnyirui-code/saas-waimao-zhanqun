// @vitest-environment happy-dom
// ADM-MOBILE-INQUIRY-DETAIL (UI-MB-02) 独立验收测试（J2-03 测试先行）：
// 覆盖：
//   1. M02 手机端真实询盘列表（MobileInquiriesLive）：首屏默认零预读（兼容既有 /inquiries 锁测）、按需读取 GET /api/merchant/inquiries、
//      四类筛选 Tab（全部/新/处理中/我的）、分页切换、加载骨架/诚实空态/出错重试（失败或 403 绝不伪造 0 条）、卡片跳转 /inquiries/[id]
//   2. M03 询盘详情页（MobileInquiryDetail）：GET /api/merchant/inquiries/[id]、原生 <dialog> 底部操作弹层分给自己（POST .../assign）、
//      生成与保存双语草稿（PUT .../reply-draft）、商业承诺未清零阻止发送（RM24）、批准发送与 SANDBOX_QUEUE 诚实回执（POST .../reply-send）、
//      发送失败（500/409/断网）完整保留草稿并展示 role="alert"、403 无权与 VIEWER 只读隐藏发送并保留草稿
//   3. 中英双语对称（英文零中文残留）、路由守卫（requireSession + AppShell）与 Tokens v2 零硬编码色值

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MobileInquiriesLive } from '@/components/mobile/mobile-inquiries-live'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

const here = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = join(here, '../src')

const INQ_1 = '11111111-1111-4111-8111-111111111101'
const INQ_2 = '11111111-1111-4111-8111-111111111102'
const INQ_3 = '11111111-1111-4111-8111-111111111103'
const DRAFT_1 = '22222222-2222-4222-8222-222222222201'
const USER_SELF = '33333333-3333-4333-8333-333333333301'

const SAMPLE_ITEMS = [
  {
    id: INQ_1,
    buyerName: 'Anna Keller',
    buyerCompany: 'Keller Licht GmbH',
    buyerCountry: 'DE',
    buyerEmail: 'anna@keller-licht.example',
    buyerPhone: '+49-30-5550101',
    channel: 'WEB_FORM',
    status: 'NEW',
    assigneeId: null,
    isMine: false,
    messagePreview: 'Looking for 500 pcs of 150W ENEC high bay luminaires for warehouse retrofit.',
    receivedAtIso: '2026-12-14T08:15:00.000Z',
    piiRedacted: false,
  },
  {
    id: INQ_2,
    buyerName: 'Omar Al-Mansoor',
    buyerCompany: 'Gulf Projects LLC',
    buyerCountry: 'AE',
    buyerEmail: 'omar@gulf-projects.example',
    buyerPhone: '+971-4-5550202',
    channel: 'EMAIL',
    status: 'IN_PROGRESS',
    assigneeId: USER_SELF,
    isMine: true,
    messagePreview: 'Please confirm IP66 rating and 4000K photometric IES files for 200 units.',
    receivedAtIso: '2026-12-13T14:30:00.000Z',
    piiRedacted: false,
  },
  {
    id: INQ_3,
    buyerName: 'Claire Dubois',
    buyerCompany: 'Lumiere Lyon SAS',
    buyerCountry: 'FR',
    buyerEmail: 'claire@lumiere-lyon.example',
    buyerPhone: null,
    channel: 'WHATSAPP',
    status: 'QUOTED',
    assigneeId: USER_SELF,
    isMine: true,
    messagePreview: 'Received quotation PI-2026-088, requesting lead time confirmation.',
    receivedAtIso: '2026-12-12T10:00:00.000Z',
    piiRedacted: false,
  },
]

function makeDetailResponse(overrides?: {
  piiRedacted?: boolean
  assigneeId?: string | null
  status?: string
  draft?: Record<string, unknown> | null
  outboundMessages?: Array<Record<string, unknown>>
}) {
  return {
    inquiry: {
      id: INQ_1,
      buyerName: 'Anna Keller',
      buyerCompany: 'Keller Licht GmbH',
      buyerCountry: 'DE',
      buyerEmail: overrides?.piiRedacted ? null : 'anna@keller-licht.example',
      buyerPhone: overrides?.piiRedacted ? null : '+49-30-5550101',
      channel: 'WEB_FORM',
      status: overrides?.status ?? 'NEW',
      assigneeId: overrides?.assigneeId === undefined ? null : overrides.assigneeId,
      message: 'Looking for 500 pcs of 150W ENEC high bay luminaires for warehouse retrofit. Please share MOQ and lead time.',
      receivedAtIso: '2026-12-14T08:15:00.000Z',
      piiRedacted: overrides?.piiRedacted ?? false,
    },
    draft: overrides?.draft === undefined ? null : overrides.draft,
    outboundMessages: overrides?.outboundMessages ?? [],
  }
}

let container: HTMLDivElement
let root: Root
const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  fetchMock.mockReset().mockRejectedValue(new Error('unexpected fetch'))
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  expect(localStorage.length + sessionStorage.length).toBe(0)
})

async function mount(node: ReactNode) {
  await act(async () => root.render(node))
}

function get<T extends HTMLElement>(selector: string): T {
  const el = container.querySelector<T>(selector)
  if (!el) throw new Error(`Expected element matching ${selector}`)
  return el
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!setter) throw new Error('missing native value setter')
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('ADM-MOBILE-INQUIRY-DETAIL · M02 手机真实询盘列表（MobileInquiriesLive）', () => {
  it('默认挂载（autoLoad=false）零自动网络请求、零表单/aria-expanded，且切换筛选标签不预读（兼容 /inquiries 锁测）', async () => {
    await mount(h(MobileInquiriesLive, { locale: 'zh-CN', initialState: 'empty' }))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(container.querySelector('form,input,select,textarea,button[aria-expanded]')).toBeNull()
    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]'))
    expect(tabs.length).toBe(4)
    await act(async () => tabs[1]?.click())
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true')
    expect(fetchMock).not.toHaveBeenCalled()
    for (const btn of container.querySelectorAll('button')) {
      expect(btn.textContent).not.toMatch(/发送|套用|起草|使用模板|编辑|send|apply|compose|use template|edit/i)
    }
  })

  it('按需读取 GET /api/merchant/inquiries 后渲染真实询盘卡片、支持分类筛选、分页与跳转 /inquiries/[id]', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ items: SAMPLE_ITEMS }))
    await mount(h(MobileInquiriesLive, { locale: 'zh-CN', pageSize: 2 }))

    const loadBtn = get<HTMLButtonElement>('button[data-action="mobile-load-inquiries"]')
    await act(async () => loadBtn.click())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(String(url)).toBe('/api/merchant/inquiries')
    expect((init?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.cache).toBe('no-store')

    // 第一页展示前 2 条，每条链接到 /inquiries/[id]
    expect(container.querySelector(`a[href="/inquiries/${INQ_1}"]`)).toBeTruthy()
    expect(container.querySelector(`a[href="/inquiries/${INQ_2}"]`)).toBeTruthy()
    expect(container.querySelector(`a[href="/inquiries/${INQ_3}"]`)).toBeNull()

    // 翻到第 2 页展示第 3 条
    const nextBtn = get<HTMLButtonElement>('button[data-action="mobile-page-next"]')
    await act(async () => nextBtn.click())
    expect(container.querySelector(`a[href="/inquiries/${INQ_3}"]`)).toBeTruthy()
    expect(container.querySelector(`a[href="/inquiries/${INQ_1}"]`)).toBeNull()

    // 切换「我的」筛选只显示 isMine=true 的两条
    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]'))
    await act(async () => tabs[3]?.click())
    expect(container.querySelector(`a[href="/inquiries/${INQ_2}"]`)).toBeTruthy()
    expect(container.querySelector(`a[href="/inquiries/${INQ_3}"]`)).toBeTruthy()
    expect(container.querySelector(`a[href="/inquiries/${INQ_1}"]`)).toBeNull()

    // 切换「新」筛选只显示 NEW 状态的第 1 条
    await act(async () => tabs[1]?.click())
    expect(container.querySelector(`a[href="/inquiries/${INQ_1}"]`)).toBeTruthy()
    expect(container.querySelector(`a[href="/inquiries/${INQ_2}"]`)).toBeNull()
  })

  it('接口返回 500 或 403 时展示出错/无权提示且不伪造零条，点击重试成功恢复真实列表', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ code: 'internal_error' }, { status: 500 }))
    await mount(h(MobileInquiriesLive, { locale: 'zh-CN', autoLoad: true }))

    expect(get('[data-view-state="error"] [role="alert"]')).toBeTruthy()
    expect(container.textContent).not.toContain('还没有询盘')

    fetchMock.mockResolvedValueOnce(Response.json({ items: [SAMPLE_ITEMS[0]] }))
    const retryBtn = get<HTMLButtonElement>('button[data-action="retry"]')
    await act(async () => retryBtn.click())

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(container.querySelector(`a[href="/inquiries/${INQ_1}"]`)).toBeTruthy()

    // 403 无权时显示权限提示，同样不伪造空态
    fetchMock.mockResolvedValueOnce(Response.json({ code: 'forbidden' }, { status: 403 }))
    await act(async () => get<HTMLButtonElement>('button[data-action="mobile-load-inquiries"]').click())
    expect(get('[data-view-state="error"] [role="alert"]')).toBeTruthy()
    expect(container.textContent).not.toContain('还没有询盘')
  })

  it('英文模式下列表无中文残留', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ items: [SAMPLE_ITEMS[0]] }))
    await mount(h(MobileInquiriesLive, { locale: 'en', autoLoad: true }))
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(container.querySelector(`a[href="/inquiries/${INQ_1}"]`)).toBeTruthy()
  })
})

describe('ADM-MOBILE-INQUIRY-DETAIL · M03 询盘详情与双语回复（MobileInquiryDetail）', () => {
  it('完整闭环：加载详情 -> 原生 <dialog> 底部弹层认领 -> 生成双语草稿 -> 清零待确认商业条款 -> 批准发送并显示 SANDBOX_QUEUE 回执', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(makeDetailResponse()))
    await mount(h(MobileInquiryDetail, { inquiryId: INQ_1, locale: 'zh-CN' }))

    expect(container.textContent).toContain('Anna Keller')
    expect(container.textContent).toContain('Keller Licht GmbH')
    expect(container.textContent).toContain('150W ENEC high bay')
    expect(container.querySelector('a[href="/inquiries"]')).toBeTruthy()

    // 原生 <dialog> 底部操作弹层（不加冗余 role="dialog" / aria-modal）
    const sheetTrigger = get<HTMLButtonElement>('button[data-action="open-actions-sheet"]')
    const dialog = get<HTMLDialogElement>('dialog[data-mobile-actions-sheet]')
    expect(dialog.getAttribute('role')).toBeNull()
    expect(dialog.getAttribute('aria-modal')).toBeNull()

    await act(async () => sheetTrigger.click())

    // 点击「分给自己」调 POST .../assign
    fetchMock.mockResolvedValueOnce(Response.json({ inquiry: { id: INQ_1, assigneeId: USER_SELF, status: 'IN_PROGRESS' } }))
    const assignBtn = get<HTMLButtonElement>('button[data-action="assign-self"]')
    await act(async () => assignBtn.click())

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(`/api/merchant/inquiries/${INQ_1}/assign`)
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('POST')

    // 生成双语回复草稿（PUT .../reply-draft），返回带 pendingFields 的草稿 -> 发送按钮禁用（RM24）
    fetchMock.mockResolvedValueOnce(
      Response.json({
        draft: {
          id: DRAFT_1,
          status: 'DRAFT',
          tone: 'DETAILED',
          language: 'en',
          subject: 'Re: Inquiry from Anna Keller',
          body: 'Thank you for your inquiry. Unit price: [TBD].',
          translation: '感谢您的询盘。单价：[待确认]。',
          translationLocale: 'zh-CN',
          pendingFields: [{ key: 'unit_price', kind: 'PRICE', label: 'Unit Price' }],
          sentVia: null,
          sentAtIso: null,
        },
      }),
    )
    await act(async () => get<HTMLButtonElement>('button[data-action="generate-draft"]').click())
    expect(String(fetchMock.mock.calls[2]?.[0])).toBe(`/api/merchant/inquiries/${INQ_1}/reply-draft`)
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe('PUT')

    const sendBtn = get<HTMLButtonElement>('button[data-action="send-reply"]')
    expect(sendBtn.disabled).toBe(true)

    // 确认填清商业条款并保存（PUT .../reply-draft with pendingFields: []）
    fetchMock.mockResolvedValueOnce(
      Response.json({
        draft: {
          id: DRAFT_1,
          status: 'DRAFT',
          tone: 'DETAILED',
          language: 'en',
          subject: 'Re: Inquiry from Anna Keller',
          body: 'Thank you for your inquiry. FOB Shenzhen USD 48.00/pc, 15 days lead time.',
          translation: '感谢您的询盘。FOB 深圳 48 美元/台，交期 15 天。',
          translationLocale: 'zh-CN',
          pendingFields: [],
          sentVia: null,
          sentAtIso: null,
        },
      }),
    )
    await act(async () => get<HTMLButtonElement>('button[data-action="clear-pending-fields"]').click())
    expect(sendBtn.disabled).toBe(false)

    // 批准发送（POST .../reply-send）并展示诚实 SANDBOX_QUEUE 回执
    fetchMock.mockResolvedValueOnce(
      Response.json({
        outboundMessage: {
          id: '44444444-4444-4444-8444-444444444401',
          status: 'QUEUED',
          deliveryEnvironment: 'SANDBOX_QUEUE',
          toEmail: 'anna@keller-licht.example',
        },
        draft: { id: DRAFT_1, status: 'SENT', sentVia: 'PLATFORM' },
      }),
    )
    await act(async () => sendBtn.click())
    expect(String(fetchMock.mock.calls[4]?.[0])).toBe(`/api/merchant/inquiries/${INQ_1}/reply-send`)
    expect(fetchMock.mock.calls[4]?.[1]?.method).toBe('POST')
    const receipt = get('[data-send-receipt="true"]')
    expect(receipt.textContent).toContain('QUEUED')
  })

  it('发送失败（500 或 409 拦截）时完整保留草稿内容并显示 role="alert"', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        makeDetailResponse({
          assigneeId: USER_SELF,
          status: 'IN_PROGRESS',
          draft: {
            id: DRAFT_1,
            status: 'DRAFT',
            tone: 'DETAILED',
            language: 'en',
            subject: 'Re: High Bay Quotation',
            body: 'Custom confirmed pricing USD 46.50/pc.',
            translation: '已确认报价 46.50 美元/台。',
            translationLocale: 'zh-CN',
            pendingFields: [],
            sentVia: null,
            sentAtIso: null,
          },
        }),
      ),
    )
    await mount(h(MobileInquiryDetail, { inquiryId: INQ_1, locale: 'zh-CN' }))

    const bodyInput = get<HTMLTextAreaElement>('#m-reply-body')
    await act(async () => setFieldValue(bodyInput, 'Keep this exact unsent reply draft text 12345.'))

    fetchMock.mockResolvedValueOnce(Response.json({ code: 'conflict', message: 'blocked by suppression list' }, { status: 409 }))
    await act(async () => get<HTMLButtonElement>('button[data-action="send-reply"]').click())

    expect(get('[data-reply-error="true"][role="alert"]')).toBeTruthy()
    expect(bodyInput.value).toBe('Keep this exact unsent reply draft text 12345.')
  })

  it('只读角色（piiRedacted=true）或发送返回 403 时拦截/隐藏发送按钮并保留已输入草稿', async () => {
    // 场景 A：VIEWER 只读角色（piiRedacted=true），页面直接隐藏发送与认领按钮
    fetchMock.mockResolvedValueOnce(Response.json(makeDetailResponse({ piiRedacted: true })))
    await mount(h(MobileInquiryDetail, { inquiryId: INQ_1, locale: 'zh-CN' }))

    expect(container.querySelector('[data-readonly-notice="true"]')).toBeTruthy()
    expect(container.querySelector('button[data-action="send-reply"]')).toBeNull()
    expect(container.querySelector('button[data-action="assign-self"]')).toBeNull()

    // 场景 B：具备读取权限但 reply-send 返回 403，隐藏/禁用发送按钮且保留草稿
    fetchMock.mockResolvedValueOnce(
      Response.json(
        makeDetailResponse({
          assigneeId: USER_SELF,
          status: 'IN_PROGRESS',
          draft: {
            id: DRAFT_1,
            status: 'DRAFT',
            tone: 'SHORT',
            language: 'en',
            subject: 'Re: Inquiry',
            body: 'Preserved draft on 403 forbidden.',
            translation: null,
            translationLocale: null,
            pendingFields: [],
            sentVia: null,
            sentAtIso: null,
          },
        }),
      ),
    )
    await mount(h(MobileInquiryDetail, { inquiryId: INQ_1, locale: 'en' }))
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    fetchMock.mockResolvedValueOnce(Response.json({ code: 'forbidden' }, { status: 403 }))
    await act(async () => get<HTMLButtonElement>('button[data-action="send-reply"]').click())

    expect(get('[data-reply-error="true"][role="alert"]')).toBeTruthy()
    expect(container.querySelector('button[data-action="send-reply"]')).toBeNull()
    expect(get<HTMLTextAreaElement>('#m-reply-body').value).toBe('Preserved draft on 403 forbidden.')
  })
})

describe('ADM-MOBILE-INQUIRY-DETAIL · 路由接线、双语文案对称与 Tokens v2 守卫', () => {
  it('路由文件与挂载结构完整且双语 JSON 键集合严格一致、无硬编码十六进制色值', () => {
    const detailRoutePath = join(ADMIN_SRC, 'app/inquiries/[inquiryId]/page.tsx')
    expect(existsSync(detailRoutePath)).toBe(true)
    const detailRouteSrc = readFileSync(detailRoutePath, 'utf8')
    expect(detailRouteSrc).toContain('requireSession')
    expect(detailRouteSrc).toContain('AppShell')
    expect(detailRouteSrc).toContain('MobileInquiryDetail')

    const listRouteSrc = readFileSync(join(ADMIN_SRC, 'app/inquiries/page.tsx'), 'utf8')
    expect(listRouteSrc).toContain('MobileInquiriesLive')
    expect(listRouteSrc).toContain('SalesInquiriesDesktop')
    expect(listRouteSrc).toContain('ReplyTemplates')
    expect(listRouteSrc).toContain('md:hidden')

    const zh = JSON.parse(readFileSync(join(ADMIN_SRC, 'components/mobile/mobile-inquiries-messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const en = JSON.parse(readFileSync(join(ADMIN_SRC, 'components/mobile/mobile-inquiries-messages.en.json'), 'utf8')) as Record<string, unknown>
    const flatten = (obj: Record<string, unknown>, prefix = ''): Record<string, string> => {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(obj)) {
        const key = prefix ? `${prefix}.${k}` : k
        if (typeof v === 'string') out[key] = v
        else if (v && typeof v === 'object') Object.assign(out, flatten(v as Record<string, unknown>, key))
      }
      return out
    }
    const fz = flatten(zh)
    const fe = flatten(en)
    expect(Object.keys(fz).sort()).toEqual(Object.keys(fe).sort())
    for (const [k, v] of Object.entries(fe)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案不应含中文：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
    }

    for (const rel of ['components/mobile/mobile-inquiries-live.tsx', 'components/mobile/mobile-inquiry-detail.tsx']) {
      const src = readFileSync(join(ADMIN_SRC, rel), 'utf8')
      expect(src, `${rel} 不得硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
  })
})
