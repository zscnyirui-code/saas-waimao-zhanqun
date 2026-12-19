// @vitest-environment happy-dom
// ADM-CUSTOMERS-CRM-LIVE（UI-DK-03 / P1）独立验收测试（J2-03 测试先行）：
// 1. 独占路径边界、Tokens v2 零硬编码色值、全交互控件 min-h-11（>=44px）、中英双语字典对称零混排且零内部研发代号泄漏；
// 2. 受控实时模式（liveCrm）：挂载与手动刷新直连 GET /api/crm/deals/due-followups 与 GET /api/crm/deals/edit-baselines（cache: 'no-store'），
//    覆盖加载骨架屏、BigInt 精确汇总就绪态、真实空态、401/403/500 诚实告警与一键重试恢复（且默认离线模式零请求）；
// 3. 客户详情抽屉与深链入口（/customers/follow-ups、/customers/open-deals、/customers/import、/customers/reschedule）；
// 4. 原生 <dialog> 隐私数据导出（结构化 JSON 预览、未确认零触发、Esc 仅关弹窗保留抽屉、确认生成可核验导出回执）；
// 5. 原生 <dialog> 隐私删除二次确认（严格匹配客户名称/确认短语，空值/错词/大小写不符 100% 拦截零触发，后端删除未接入时诚实降级并记录可核验审计回执，绝不伪造已永久擦除数据库）。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CustomersPage from '@/app/customers/page'
import { AppShell } from '@/components/app-shell'
import { SalesCustomersDesktop } from '@/components/desktop/sales-customers'
import type { DesktopCustomerRow } from '@/components/desktop/sales-view-state'

const { readSession } = vi.hoisted(() => ({ readSession: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/server/auth', () => ({ readSession, SESSION_COOKIE: 'admin_session' }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

let activeLocale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')
const MODEL_FILE = resolve(ADMIN_SRC, 'app/customers/customers-crm-model.ts')
const COMPONENT_FILE = resolve(ADMIN_SRC, 'components/desktop/sales-customers.tsx')
const PAGE_FILE = resolve(ADMIN_SRC, 'app/customers/page.tsx')

const DEAL_ID_1 = 'd4030000-0000-4000-8000-000000000101'
const DEAL_ID_2 = 'd4030000-0000-4000-8000-000000000102'
const DEAL_ID_3 = 'd4030000-0000-4000-8000-000000000103'

const SAMPLE_CUSTOMER: DesktopCustomerRow = {
  id: 'cust-live-1',
  company: 'Zeta Industrial GmbH',
  contact: 'Clara Hoffmann',
  email: 'clara@zeta-industrial.example',
  country: 'DE',
  domain: 'zeta-industrial.example',
  inquiriesCount: 3,
  revenueAmount: 18500,
  revenueDisplay: '18,500 USD',
  lastInteraction: '2026-12-10',
  stage: 'active',
  tag: 'VIP',
  source: 'Web',
  owner: 'Alex',
}

interface CrmModelModule {
  CUSTOMERS_CRM_LIVE_COPY: {
    readonly 'zh-CN': Record<string, unknown>
    readonly en: Record<string, unknown>
  }
  CRM_DRAWER_DEEP_LINKS: readonly string[]
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (v && typeof v === 'object') Object.assign(out, flattenStrings(v, key))
  }
  return out
}

function setViewport(width: number, height = 900) {
  const win = window as unknown as { happyDOM?: { setViewport: (size: { width: number; height: number }) => void } }
  win.happyDOM?.setViewport({ width, height })
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('Missing HTMLInputElement value setter')
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flushUi() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('ADM-CUSTOMERS-CRM-LIVE · 客户工作台直连 CRM 随访与商机基线、详情抽屉与隐私导出删除确认闭环', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchSpy = vi.fn<typeof fetch>()

  beforeEach(() => {
    activeLocale = 'zh-CN'
    setViewport(1440, 900)
    window.history.replaceState(null, '', '/')
    readSession.mockReset().mockResolvedValue({
      tenantId: 'd4030000-0000-4000-8000-000000000001',
      userId: 'd4030000-0000-4000-8000-000000000011',
    })
    fetchSpy.mockReset().mockRejectedValue(new Error('Unexpected fetch request'))
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    window.history.replaceState(null, '', '/')
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mount(node: ReactNode) {
    await act(async () => root.render(node))
    await flushUi()
  }

  it('1. 独占模块规范、Tokens v2 零硬编码色值、page.tsx 默认开启 liveCrm 且双语词典对称零混排零代号', async () => {
    expect(existsSync(MODEL_FILE), '缺少 customers-crm-model.ts 领域模块').toBe(true)
    expect(existsSync(COMPONENT_FILE)).toBe(true)
    expect(existsSync(PAGE_FILE)).toBe(true)

    const modelSrc = readFileSync(MODEL_FILE, 'utf8')
    const compSrc = readFileSync(COMPONENT_FILE, 'utf8')
    const pageSrc = readFileSync(PAGE_FILE, 'utf8')

    expect(modelSrc).not.toMatch(/^['"]use client['"]/m)
    for (const [label, src] of [
      ['customers-crm-model.ts', modelSrc],
      ['sales-customers.tsx', compSrc],
      ['customers/page.tsx', pageSrc],
    ] as const) {
      expect(src, `${label} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }

    expect(pageSrc, 'customers/page.tsx 应默认开启 liveCrm').toMatch(/liveCrm/)

    const model = (await import(/* @vite-ignore */ MODEL_FILE)) as CrmModelModule
    expect(model.CRM_DRAWER_DEEP_LINKS).toEqual(['/customers/follow-ups', '/customers/open-deals', '/customers/import', '/customers/reschedule'])

    const zhFlat = flattenStrings(model.CUSTOMERS_CRM_LIVE_COPY['zh-CN'])
    const enFlat = flattenStrings(model.CUSTOMERS_CRM_LIVE_COPY.en)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThanOrEqual(20)

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en.${key}`).not.toBe('')
      expect(val, `en.${key} 不得混入中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en.${key} 不得泄露内部编号`).not.toMatch(/\b(UI-DK-03|ADM-CUSTOMERS-CRM-LIVE|D03|D25|OX01|RD02|RD08|RD09|RD25|B-011)\b/)
    }
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN.${key}`).not.toBe('')
      expect(val, `zh-CN.${key} 不得混入英文单词`).not.toMatch(/[A-Za-z]{2,}/)
      expect(val, `zh-CN.${key} 不得泄露内部编号`).not.toMatch(/\b(UI-DK-03|ADM-CUSTOMERS-CRM-LIVE|D03|D25|OX01|RD02|RD08|RD09|RD25|B-011)\b/)
    }
  })

  it('2. 实时模式（含 /customers 路由挂载）直连 due-followups 与 edit-baselines（no-store）：加载骨架、BigInt 汇总、全控件 min-h-11 与手动刷新', async () => {
    let resolveDue!: (res: Response) => void
    let resolveBase!: (res: Response) => void

    fetchSpy.mockImplementation((input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), window.location.href)
      expect(init?.cache).toBe('no-store')
      expect((init?.method ?? 'GET').toUpperCase()).toBe('GET')
      if (url.pathname === '/api/crm/deals/due-followups') {
        return new Promise<Response>((resolve) => {
          resolveDue = resolve
        })
      }
      if (url.pathname === '/api/crm/deals/edit-baselines') {
        return new Promise<Response>((resolve) => {
          resolveBase = resolve
        })
      }
      return Promise.reject(new Error(`Unexpected URL ${url.pathname}`))
    })

    const liveProps = {
      locale: 'zh-CN',
      importHref: '/customers/import',
      importLabel: '导入联系人',
      followUpsHref: '/customers/follow-ups',
      followUpsLabel: '到期跟进',
      openDealsLabel: '未关闭商机',
      rescheduleDealsLabel: '商机跟进改期',
      liveCrm: true,
      throughOn: '2026-12-15',
    } as Record<string, unknown>

    await act(async () => {
      root.render(h(SalesCustomersDesktop, liveProps as unknown as Parameters<typeof SalesCustomersDesktop>[0]))
    })

    // 加载中必须呈现骨架屏且发出双接口请求
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    const loadingSection = host.querySelector('[data-desktop-view-state="loading"]')
    expect(loadingSection).not.toBeNull()
    expect(loadingSection?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('[data-slot="skeleton-table"]')).not.toBeNull()

    await act(async () => {
      resolveDue(
        Response.json({
          items: [{ id: DEAL_ID_1, expectedNextFollowUpOn: '2026-12-14' }],
        }),
      )
      resolveBase(
        Response.json({
          items: [
            { id: DEAL_ID_1, expectedNextFollowUpOn: '2026-12-14', expected: { amountMinor: '9007199254740993', currency: 'USD' } },
            { id: DEAL_ID_2, expectedNextFollowUpOn: '2026-12-28', expected: { amountMinor: '125000', currency: 'USD' } },
            { id: DEAL_ID_3, expectedNextFollowUpOn: null, expected: null },
          ],
          nextCursor: null,
        }),
      )
    })
    await flushUi()

    const summary = host.querySelector('[data-crm-live-summary]')
    expect(summary).not.toBeNull()
    expect(summary?.getAttribute('data-due-count')).toBe('1')
    expect(summary?.getAttribute('data-open-deals-count')).toBe('3')
    expect(summary?.textContent).toContain('9007199254865993')
    expect(summary?.textContent).toContain('USD')
    expect(summary?.textContent).toContain('2026-12-14')

    // 表格由真实商机基线派生跟进行，无虚构公司名
    const tableRows = host.querySelectorAll('tbody tr')
    expect(tableRows).toHaveLength(3)

    // 全交互控件满足 min-h-11（>=44px）
    for (const el of host.querySelectorAll<HTMLElement>('button, a[href], input')) {
      expect(el.className, `控件缺少 min-h-11: ${el.tagName} ${el.textContent?.trim()}`).toMatch(/\b(min-h-11|size-11)\b/)
    }

    // 点击手动刷新再次请求双接口
    fetchSpy.mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), window.location.href)
      expect(init?.cache).toBe('no-store')
      if (url.pathname === '/api/crm/deals/due-followups') {
        return Response.json({ items: [] })
      }
      return Response.json({ items: [], nextCursor: null })
    })

    const refreshBtn = host.querySelector<HTMLButtonElement>('[data-action="crm-live-refresh"]')
    expect(refreshBtn).not.toBeNull()
    await act(async () => refreshBtn?.click())
    await flushUi()

    expect(fetchSpy).toHaveBeenCalledTimes(4)
    expect(host.querySelector('[data-crm-live-state="empty"]')).not.toBeNull()

    // 验证 /customers 真实页面路由在 /customers URL 下自动拉取双接口
    window.history.replaceState(null, '', '/customers')
    const shell = await CustomersPage({ searchParams: Promise.resolve({}) })
    const children = await AppShell(shell.props)
    await mount(h(NextIntlClientProvider, { locale: 'zh-CN', messages: MESSAGES['zh-CN'], timeZone: 'UTC', children }))
    expect(fetchSpy).toHaveBeenCalledTimes(6)
  })

  it('3. 实时模式 401 / 403 / 500 诚实告警（零内部错误详情泄露）与一键重试恢复闭环', async () => {
    setViewport(390, 844)
    let mode: '401' | '403' | '500' | 'ok' = '401'

    fetchSpy.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), window.location.href)
      if (mode === '401') {
        return Response.json({ code: 'unauthenticated', detail: 'secret-stack-401' }, { status: 401 })
      }
      if (mode === '403') {
        return Response.json({ code: 'forbidden', detail: 'secret-stack-403' }, { status: 403 })
      }
      if (mode === '500') {
        return Response.json({ code: 'external_unavailable', detail: 'secret-stack-500' }, { status: 500 })
      }
      if (url.pathname === '/api/crm/deals/due-followups') {
        return Response.json({ items: [{ id: DEAL_ID_1, expectedNextFollowUpOn: '2026-12-15' }] })
      }
      return Response.json({
        items: [{ id: DEAL_ID_1, expectedNextFollowUpOn: '2026-12-15', expected: { amountMinor: '50000', currency: 'EUR' } }],
        nextCursor: null,
      })
    })

    const renderLive = (lang: EnabledAdminLocale) =>
      mount(
        h(SalesCustomersDesktop, {
          locale: lang,
          importHref: '/customers/import',
          importLabel: lang === 'en' ? 'Import contacts' : '导入联系人',
          followUpsHref: '/customers/follow-ups',
          followUpsLabel: lang === 'en' ? 'Due follow-ups' : '到期跟进',
          liveCrm: true,
          throughOn: '2026-12-15',
        } as unknown as Parameters<typeof SalesCustomersDesktop>[0]),
      )

    // 401：显示登录入口且不泄露 detail
    await renderLive('zh-CN')
    expect(host.querySelector('[data-crm-error-kind="unauthenticated"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('a[href="/login"]')).not.toBeNull()
    expect(host.innerHTML).not.toContain('secret-stack-401')

    // 403：提示无权且不显示登录跳转
    mode = '403'
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="desktop-retry"]')?.click())
    await flushUi()
    expect(host.querySelector('[data-crm-error-kind="forbidden"]')).not.toBeNull()
    expect(host.querySelector('a[href="/login"]')).toBeNull()
    expect(host.innerHTML).not.toContain('secret-stack-403')

    // 500 -> 一键重试 -> 恢复成功（英文模式零中文混排）
    mode = '500'
    await renderLive('en')
    expect(host.querySelector('[data-crm-error-kind="unavailable"]')).not.toBeNull()
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.innerHTML).not.toContain('secret-stack-500')

    mode = 'ok'
    const retryBtn = host.querySelector<HTMLButtonElement>('[data-action="desktop-retry"]')
    expect(retryBtn).not.toBeNull()
    await act(async () => retryBtn?.click())
    await flushUi()

    expect(host.querySelector('[data-crm-live-summary]')).not.toBeNull()
    expect(host.textContent).toContain('50000')
    expect(host.textContent).toContain('EUR')
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('4. 客户详情抽屉深链入口 + 原生 <dialog> 隐私数据导出预览、Esc 仅关弹窗与确认回执闭环', async () => {
    const onPrivacyExport = vi.fn()
    fetchSpy.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input), window.location.href)
      if (url.pathname === '/api/crm/deals/due-followups') {
        return Response.json({ items: [{ id: DEAL_ID_1, expectedNextFollowUpOn: '2026-12-15' }] })
      }
      return Response.json({
        items: [{ id: DEAL_ID_1, expectedNextFollowUpOn: '2026-12-15', expected: { amountMinor: '88000', currency: 'USD' } }],
        nextCursor: null,
      })
    })

    await mount(
      h(SalesCustomersDesktop, {
        locale: 'zh-CN',
        importHref: '/customers/import',
        importLabel: '导入联系人',
        followUpsHref: '/customers/follow-ups',
        followUpsLabel: '到期跟进',
        openDealsLabel: '未关闭商机',
        rescheduleDealsLabel: '商机跟进改期',
        items: [SAMPLE_CUSTOMER],
        liveCrm: true,
        throughOn: '2026-12-15',
        onPrivacyExport,
      } as unknown as Parameters<typeof SalesCustomersDesktop>[0]),
    )

    // 打开客户详情抽屉
    const rowOpenBtn = host.querySelector<HTMLButtonElement>('tbody button[data-action="open-customer-detail"]')
    expect(rowOpenBtn).not.toBeNull()
    await act(async () => rowOpenBtn?.click())
    await flushUi()

    const sheet = document.body.querySelector<HTMLElement>('[data-slot="sheet-content"]')
    expect(sheet).not.toBeNull()
    expect(sheet?.textContent).toContain('Zeta Industrial GmbH')

    // 抽屉内提供 4 条深链入口且均满足 min-h-11
    const deepLinksBox = sheet?.querySelector('[data-crm-drawer-deeplinks]')
    expect(deepLinksBox).not.toBeNull()
    for (const href of ['/customers/follow-ups', '/customers/open-deals', '/customers/import', '/customers/reschedule']) {
      const anchor = deepLinksBox?.querySelector<HTMLAnchorElement>(`a[href="${href}"]`)
      expect(anchor, `抽屉缺少深链 ${href}`).not.toBeNull()
      expect(anchor?.className).toMatch(/\bmin-h-11\b/)
    }

    // 点击导出打开原生 <dialog>（遵循 MWG dialog：无冗余 role="dialog" / aria-modal）
    const openExportBtn = sheet?.querySelector<HTMLButtonElement>('[data-action="open-privacy-export"]')
    expect(openExportBtn).not.toBeNull()
    expect(openExportBtn?.disabled).toBe(false)
    await act(async () => openExportBtn?.click())
    await flushUi()

    const exportDialog = sheet?.querySelector<HTMLDialogElement>('dialog[data-dialog="customer-privacy-export"]')
    expect(exportDialog).not.toBeNull()
    expect(exportDialog?.open).toBe(true)
    expect(exportDialog?.hasAttribute('role')).toBe(false)
    expect(exportDialog?.hasAttribute('aria-modal')).toBe(false)
    expect(exportDialog?.getAttribute('aria-labelledby')).toBeTruthy()

    const jsonPreview = exportDialog?.querySelector('[data-export-json-preview]')
    expect(jsonPreview?.textContent).toContain('"schema": "crm.customer.privacy-export.v1"')
    expect(jsonPreview?.textContent).toContain('Zeta Industrial GmbH')
    expect(jsonPreview?.textContent).toContain('clara@zeta-industrial.example')

    // 未确认前绝不触发导出，按 Esc 仅关闭原生 <dialog> 且抽屉保持打开
    expect(onPrivacyExport).not.toHaveBeenCalled()
    expect(sheet?.querySelector('[data-privacy-export-receipt]')).toBeNull()
    await act(async () => {
      exportDialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(sheet?.querySelector('dialog[data-dialog="customer-privacy-export"]')).toBeNull()
    expect(document.body.querySelector('[data-slot="sheet-content"]')).not.toBeNull()
    expect(onPrivacyExport).not.toHaveBeenCalled()

    // 重新打开并确认导出 -> 触发一次回调并生成可核验导出回执
    await act(async () => openExportBtn?.click())
    await flushUi()
    const confirmExportBtn = sheet?.querySelector<HTMLButtonElement>('[data-action="confirm-privacy-export"]')
    expect(confirmExportBtn).not.toBeNull()
    await act(async () => confirmExportBtn?.click())
    await flushUi()

    expect(onPrivacyExport).toHaveBeenCalledTimes(1)
    expect(sheet?.querySelector('dialog[data-dialog="customer-privacy-export"]')).toBeNull()
    const exportReceipt = sheet?.querySelector('[data-privacy-export-receipt]')
    expect(exportReceipt).not.toBeNull()
    expect(exportReceipt?.textContent).toContain('Zeta Industrial GmbH')
  })

  it('5. 原生 <dialog> 隐私删除二次确认：确认词未精确匹配零触发，后端未接入时诚实降级并记录审计回执（绝不伪造已擦除数据库）', async () => {
    // 离线默认模式挂载（验证零 fetch 且抽屉隐私删除守卫同样完整生效）
    await mount(
      h(SalesCustomersDesktop, {
        locale: 'en',
        importHref: '/customers/import',
        importLabel: 'Import contacts',
        followUpsHref: '/customers/follow-ups',
        followUpsLabel: 'Due follow-ups',
        openDealsLabel: 'Open deals',
        rescheduleDealsLabel: 'Reschedule follow-ups',
        items: [SAMPLE_CUSTOMER],
      }),
    )
    expect(fetchSpy).not.toHaveBeenCalled()

    const rowOpenBtn = host.querySelector<HTMLButtonElement>('tbody button[data-action="open-customer-detail"]')
    await act(async () => rowOpenBtn?.click())
    await flushUi()

    const sheet = document.body.querySelector<HTMLElement>('[data-slot="sheet-content"]')
    expect(sheet).not.toBeNull()
    expect(sheet?.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    const openEraseBtn = sheet?.querySelector<HTMLButtonElement>('[data-action="open-privacy-erase"]')
    expect(openEraseBtn).not.toBeNull()
    await act(async () => openEraseBtn?.click())
    await flushUi()

    const eraseDialog = sheet?.querySelector<HTMLDialogElement>('dialog[data-dialog="customer-privacy-erase"]')
    expect(eraseDialog).not.toBeNull()
    expect(eraseDialog?.open).toBe(true)
    expect(eraseDialog?.hasAttribute('role')).toBe(false)
    expect(eraseDialog?.hasAttribute('aria-modal')).toBe(false)
    expect(eraseDialog?.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    // 诚实展示后端删除接口未接入降级说明
    expect(eraseDialog?.querySelector('[data-erase-degraded-notice]')).not.toBeNull()

    const phraseInput = eraseDialog?.querySelector<HTMLInputElement>('input[name="confirmPhrase"]')
    const confirmEraseBtn = eraseDialog?.querySelector<HTMLButtonElement>('[data-action="confirm-privacy-erase"]')
    const eraseForm = eraseDialog?.querySelector<HTMLFormElement>('form')
    if (!phraseInput || !confirmEraseBtn || !eraseForm) throw new Error('Missing erase confirmation controls')

    // 初始未输入时确认按钮禁用，且强制提交表单也必须被拦截、零回执、零网络请求
    expect(confirmEraseBtn.disabled).toBe(true)
    for (const wrongPhrase of ['', 'Zeta', 'zeta industrial gmbh', 'Zeta Industrial GmbH ']) {
      await act(async () => {
        setInputValue(phraseInput, wrongPhrase)
      })
      expect(confirmEraseBtn.disabled).toBe(true)
      await act(async () => {
        eraseForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      expect(phraseInput.getAttribute('aria-invalid')).toBe('true')
      expect(sheet?.querySelector('[data-privacy-erase-receipt]')).toBeNull()
      expect(fetchSpy).not.toHaveBeenCalled()
    }

    // 精确输入客户名称后解除禁用并清除错误状态
    await act(async () => {
      setInputValue(phraseInput, 'Zeta Industrial GmbH')
    })
    expect(confirmEraseBtn.disabled).toBe(false)
    expect(phraseInput.getAttribute('aria-invalid')).toBe('false')

    await act(async () => {
      confirmEraseBtn.click()
    })
    await flushUi()

    // 弹窗关闭，零伪造网络删除请求，客户仍在列表中（绝不伪造已永久擦除数据库），并记录诚实待后端接入的可核验审计回执
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(sheet?.querySelector('dialog[data-dialog="customer-privacy-erase"]')).toBeNull()
    expect(host.querySelector('tbody')?.textContent).toContain('Zeta Industrial GmbH')

    const auditReceipt = sheet?.querySelector('[data-privacy-erase-receipt]')
    expect(auditReceipt).not.toBeNull()
    expect(auditReceipt?.getAttribute('data-persistence-status')).toBe('PENDING_BACKEND_ERASURE')
    expect(auditReceipt?.textContent).toContain('Zeta Industrial GmbH')
    expect(auditReceipt?.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })
})
