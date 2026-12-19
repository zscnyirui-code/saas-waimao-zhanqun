// @vitest-environment happy-dom
// UI-DX-13 / ADM-QUOTE-PRICE-SOURCE-GUARD 独立验收测试（J2-03 先锁后测）：
// 1. 源码与请求体彻底移除单价默认 '0'、数量默认 '1' 及硬编码 'USD'/'FOB'/'Shenzhen'/'21 days'/付款条件；
// 2. 单价为空或选择「保留空价草稿」时提交 unitPriceMinor: null，行内展示「价格来源待定 / Price source pending」，且禁止发送；
// 3. 币种、贸易术语、装运港/地点、付款条件、交期均为表单字段，按需从 /api/company/trade-terms 与 /api/merchant/company/trade-terms/incoterms 读取企业档案，无档案时留空并给 /facts/incoterms 入口；
// 4. 403 无权限进入 denied 态禁止发送并保留草稿；保存失败保留全部输入且错误字段自动聚焦；
// 5. 首次挂载零 fetch、主视图零 <article>、Tokens v2 与中英双语零泄漏。

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SalesQuotesDesktop } from '@/components/desktop/sales-quotes'

const here = dirname(fileURLToPath(import.meta.url))
const adminRoot = resolve(here, '..')
const guardModulePath = '../src/components/desktop/quote-price-guard.ts'

interface QuoteGuardModule {
  readonly INCOTERM_OPTIONS: readonly string[]
  readonly CURRENCY_OPTIONS: readonly string[]
  readonly parseCompanyTradeTermsDefaults: (
    tradeTermsPayload: unknown,
    incotermsPayload: unknown,
  ) => {
    readonly incoterm: string | null
    readonly incotermPlace: string | null
    readonly paymentTerms: string | null
    readonly hasAnyArchive: boolean
  }
  readonly resolveLineUnitPriceMinor: (line: {
    readonly description: string
    readonly quantity: string
    readonly unit: string
    readonly unitPriceMinor: string
    readonly priceSourceMode: 'approved_catalog' | 'blank_draft'
  }) => { readonly ok: true; readonly value: string | null } | { readonly ok: false; readonly reason: 'invalid_price' }
}

async function loadGuard(): Promise<QuoteGuardModule> {
  return (await import(guardModulePath)) as QuoteGuardModule
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setControlValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('UI-DX-13 / ADM-QUOTE-PRICE-SOURCE-GUARD：报价价格来源守卫与移除硬编码条款', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchSpy = vi.fn<typeof fetch>()

  beforeEach(() => {
    fetchSpy.mockReset().mockRejectedValue(new Error('Unexpected fetch call'))
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('源码审计：彻底移除 Shenzhen、21 days、30% deposit、unitPriceMinor || 0、quantity || 1 及硬编码色值', async () => {
    const quotesSrc = readFileSync(resolve(adminRoot, 'src/components/desktop/sales-quotes.tsx'), 'utf8')
    const guardSrc = readFileSync(resolve(adminRoot, 'src/components/desktop/quote-price-guard.ts'), 'utf8')

    expect(guardSrc.trimStart().startsWith("'use client'") || guardSrc.trimStart().startsWith('"use client"')).toBe(false)
    expect(quotesSrc).not.toContain('Shenzhen')
    expect(quotesSrc).not.toContain('21 days')
    expect(quotesSrc).not.toContain('30% deposit, 70% before shipment')
    expect(quotesSrc).not.toMatch(/unitPriceMinor:\s*lineUnitPriceMinor\.trim\(\)\s*\|\|\s*['"]0['"]/)
    expect(quotesSrc).not.toMatch(/quantity:\s*lineQty\.trim\(\)\s*\|\|\s*['"]1['"]/)
    expect(quotesSrc).not.toMatch(/currency:\s*['"]USD['"]/)
    expect(quotesSrc).not.toMatch(/incoterm:\s*['"]FOB['"]/)

    for (const [name, src] of [
      ['sales-quotes.tsx', quotesSrc],
      ['quote-price-guard.ts', guardSrc],
    ] as const) {
      expect(src, `${name} 不含硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${name} 不含硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    }

    const mod = await loadGuard()
    expect(mod.INCOTERM_OPTIONS).toContain('FOB')
    expect(mod.CURRENCY_OPTIONS).toContain('EUR')
    expect(
      mod.resolveLineUnitPriceMinor({
        description: 'Fixture',
        quantity: '10',
        unit: 'pcs',
        unitPriceMinor: '',
        priceSourceMode: 'approved_catalog',
      }),
    ).toEqual({ ok: true, value: null })
    expect(
      mod.resolveLineUnitPriceMinor({
        description: 'Fixture',
        quantity: '10',
        unit: 'pcs',
        unitPriceMinor: '1850',
        priceSourceMode: 'blank_draft',
      }),
    ).toEqual({ ok: true, value: null })
    expect(
      mod.parseCompanyTradeTermsDefaults(
        { tradeTerms: { ports: ['Ningbo Port'], payment_methods: ['T/T 30% deposit'] } },
        { revision: 'abc', incoterms: ['CIF', 'FOB'] },
      ),
    ).toEqual({
      incoterm: 'CIF',
      incotermPlace: 'Ningbo Port',
      paymentTerms: 'T/T 30% deposit',
      hasAnyArchive: true,
    })
    expect(mod.parseCompanyTradeTermsDefaults({ tradeTerms: null }, { revision: 'abc', incoterms: [] })).toEqual({
      incoterm: null,
      incotermPlace: null,
      paymentTerms: null,
      hasAnyArchive: false,
    })
  })

  for (const lang of ['zh-CN', 'en'] as const) {
    const en = lang === 'en'

    it(`${lang}：空价草稿提交 unitPriceMinor: null、行内标「价格来源待定」、禁用发送；按需加载企业贸易条款与无档案 CTA`, async () => {
      const capturedBodies: Array<Record<string, unknown>> = []
      const quoteId = '3a000000-0000-4000-8000-000000000001'
      let tradeTermsCall = 0

      fetchSpy.mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
        const method = (init?.method ?? 'GET').toUpperCase()

        if (url === '/api/company/trade-terms' && method === 'GET') {
          tradeTermsCall += 1
          if (tradeTermsCall === 1) return jsonResponse({ tradeTerms: null })
          return jsonResponse({ tradeTerms: { ports: ['Ningbo'], payment_methods: ['L/C at sight'] } })
        }
        if (url === '/api/merchant/company/trade-terms/incoterms' && method === 'GET') {
          if (tradeTermsCall === 1) return jsonResponse({ revision: '0'.repeat(64), incoterms: [] })
          return jsonResponse({ revision: '1'.repeat(64), incoterms: ['CIF'] })
        }
        if (url === '/api/merchant/quotes' && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          capturedBodies.push(body)
          return jsonResponse(
            {
              quote: {
                id: quoteId,
                kind: 'QUOTE',
                status: 'DRAFT',
                number: null,
                currency: typeof body.currency === 'string' ? body.currency : 'EUR',
                totalMinor: '0',
                incoterm: (body.incoterm as string | null) ?? null,
                incotermPlace: (body.incotermPlace as string | null) ?? null,
                paymentTerms: (body.paymentTerms as string | null) ?? null,
                leadTime: (body.leadTime as string | null) ?? null,
                validUntilIso: (body.validUntil as string | null) ?? null,
                lineCount: 1,
                hasIssuedVersion: false,
              },
            },
            201,
          )
        }
        if (url === `/api/merchant/quotes/${quoteId}` && method === 'PATCH') {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          capturedBodies.push(body)
          return jsonResponse({
            quote: {
              id: quoteId,
              kind: 'QUOTE',
              status: 'DRAFT',
              number: null,
              currency: 'EUR',
              totalMinor: '185000',
              incoterm: (body.incoterm as string | null) ?? null,
              incotermPlace: (body.incotermPlace as string | null) ?? null,
              paymentTerms: (body.paymentTerms as string | null) ?? null,
              leadTime: (body.leadTime as string | null) ?? null,
              validUntilIso: (body.validUntil as string | null) ?? null,
              lineCount: 1,
              hasIssuedVersion: false,
            },
          })
        }
        throw new Error(`Unexpected request: ${method} ${url}`)
      })

      await act(async () => {
        root.render(h(SalesQuotesDesktop, { locale: lang, showBreadcrumb: false, liveEnabled: true }))
      })
      // 首次挂载零 fetch，主区零 <article>
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(host.querySelector('article')).toBeNull()

      const openBtn = host.querySelector<HTMLButtonElement>('[data-action="open-quote-editor"]')
      await act(async () => openBtn?.click())
      await flushUi()

      // 打开抽屉也不静默发请求；各项条款表单初始为空（无硬编码 USD/FOB/Shenzhen/21 days）
      expect(fetchSpy).not.toHaveBeenCalled()
      const sheet = document.body.querySelector<HTMLElement>('[data-slot="sheet-content"]')
      if (!sheet) throw new Error('Missing D23 sheet')
      if (en) expect(sheet.textContent).not.toMatch(/[\u4e00-\u9fff]/)

      const currencyEl = sheet.querySelector<HTMLSelectElement>('[data-quote-term-field="currency"]')
      const incotermEl = sheet.querySelector<HTMLSelectElement>('[data-quote-term-field="incoterm"]')
      const placeEl = sheet.querySelector<HTMLInputElement>('[data-quote-term-field="incotermPlace"]')
      const paymentEl = sheet.querySelector<HTMLInputElement>('[data-quote-term-field="paymentTerms"]')
      const leadTimeEl = sheet.querySelector<HTMLInputElement>('[data-quote-term-field="leadTime"]')
      const descEl = sheet.querySelector<HTMLInputElement>('[data-quote-line-field="description"]')
      const qtyEl = sheet.querySelector<HTMLInputElement>('[data-quote-line-field="quantity"]')
      const priceEl = sheet.querySelector<HTMLInputElement>('[data-quote-line-field="unitPriceMinor"]')
      const loadTermsBtn = sheet.querySelector<HTMLButtonElement>('[data-quote-terms-action="load-company-defaults"]')
      const saveBtn = sheet.querySelector<HTMLButtonElement>('[data-quote-live-action="save-draft"]')
      const sendBtn = sheet.querySelector<HTMLButtonElement>('[data-quote-live-action="approve-send"]')

      expect(currencyEl?.value).toBe('')
      expect(incotermEl?.value).toBe('')
      expect(placeEl?.value).toBe('')
      expect(paymentEl?.value).toBe('')
      expect(leadTimeEl?.value).toBe('')
      expect(qtyEl?.value).toBe('')
      expect(priceEl?.value).toBe('')

      // 1. 按需加载企业贸易条款：首次为空档案 -> 诚实留空并展示 /facts/incoterms 入口
      await act(async () => loadTermsBtn?.click())
      await flushUi()
      expect(sheet.querySelector('a[href="/facts/incoterms"]')).not.toBeNull()
      expect(incotermEl?.value).toBe('')

      // 2. 再次按需加载企业贸易条款：命中档案 -> 填入 CIF / Ningbo / L/C at sight
      await act(async () => loadTermsBtn?.click())
      await flushUi()
      expect(incotermEl?.value).toBe('CIF')
      expect(placeEl?.value).toBe('Ningbo')
      expect(paymentEl?.value).toBe('L/C at sight')

      // 3. 数量留空时拦截保存并聚焦数量框（绝不回退为 '1'）
      await act(async () => {
        if (descEl) setControlValue(descEl, 'Industrial High-Bay 150W')
      })
      await act(async () => saveBtn?.click())
      expect(qtyEl?.getAttribute('aria-invalid')).toBe('true')
      expect(document.activeElement).toBe(qtyEl)
      expect(capturedBodies).toHaveLength(0)

      // 4. 填币种 EUR、交期 15 days、数量 100，切到「保留空价草稿」并保存 -> 提交 unitPriceMinor: null，行内标待定且禁用发送
      const blankModeBtn = sheet.querySelector<HTMLButtonElement>('[data-quote-price-source="blank_draft"]')
      expect(blankModeBtn).not.toBeNull()
      await act(async () => {
        if (currencyEl) setControlValue(currencyEl, 'EUR')
        if (leadTimeEl) setControlValue(leadTimeEl, '15 days')
        if (qtyEl) setControlValue(qtyEl, '100')
        blankModeBtn?.click()
      })
      expect(sheet.querySelector('[data-quote-line-price-status="pending"]')?.textContent).toMatch(en ? /Price source pending/i : /价格来源待定/)

      await act(async () => saveBtn?.click())
      await flushUi()

      expect(capturedBodies).toHaveLength(1)
      expect(capturedBodies[0]).toMatchObject({
        kind: 'QUOTE',
        currency: 'EUR',
        incoterm: 'CIF',
        incotermPlace: 'Ningbo',
        paymentTerms: 'L/C at sight',
        leadTime: '15 days',
        lines: [
          {
            kind: 'ITEM',
            description: 'Industrial High-Bay 150W',
            quantity: '100',
            unitPriceMinor: null,
          },
        ],
      })
      // 发送前检查必须阻断空单价发送
      expect(sendBtn?.disabled).toBe(true)
      expect(sheet.querySelector('[data-quote-send-summary]')?.textContent).toMatch(en ? /pending|cannot send|enter/i : /待定|禁止发送|单价/)

      // 5. 切回「已批准价目」填入 1850 并保存 PATCH -> 发送按钮解锁
      const approvedModeBtn = sheet.querySelector<HTMLButtonElement>('[data-quote-price-source="approved_catalog"]')
      await act(async () => {
        approvedModeBtn?.click()
      })
      const activePriceEl = sheet.querySelector<HTMLInputElement>('[data-quote-line-field="unitPriceMinor"]')
      await act(async () => {
        if (activePriceEl) setControlValue(activePriceEl, '1850')
      })
      await act(async () => saveBtn?.click())
      await flushUi()

      expect(capturedBodies).toHaveLength(2)
      expect(capturedBodies[1]).toMatchObject({
        lines: [{ description: 'Industrial High-Bay 150W', quantity: '100', unitPriceMinor: '1850' }],
      })
      expect(sendBtn?.disabled).toBe(false)
      if (en) expect(sheet.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    })
  }

  it('保存失败（503）保留全部输入；403 forbidden 进入 denied 态禁止发送且完整保留草稿', async () => {
    const quoteId = '3b000000-0000-4000-8000-000000000001'
    let postCount = 0

    fetchSpy.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url === '/api/merchant/quotes' && method === 'POST') {
        postCount += 1
        if (postCount === 1) return jsonResponse({ code: 'external_unavailable' }, 503)
        return jsonResponse(
          {
            quote: {
              id: quoteId,
              kind: 'QUOTE',
              status: 'DRAFT',
              number: null,
              currency: 'EUR',
              totalMinor: '185000',
              incoterm: 'EXW',
              incotermPlace: 'Hamburg',
              paymentTerms: 'Net 30',
              leadTime: '14 days',
              validUntilIso: null,
              lineCount: 1,
              hasIssuedVersion: false,
            },
          },
          201,
        )
      }
      if (url === `/api/merchant/quotes/${quoteId}/send` && method === 'POST') {
        return jsonResponse({ code: 'forbidden' }, 403)
      }
      throw new Error(`Unexpected request: ${method} ${url}`)
    })

    await act(async () => {
      root.render(h(SalesQuotesDesktop, { locale: 'zh-CN', showBreadcrumb: false, liveEnabled: true }))
    })
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="open-quote-editor"]')?.click())
    await flushUi()

    const sheet = document.body.querySelector<HTMLElement>('[data-slot="sheet-content"]')
    if (!sheet) throw new Error('Missing sheet')
    const descEl = sheet.querySelector<HTMLInputElement>('[data-quote-line-field="description"]')
    const qtyEl = sheet.querySelector<HTMLInputElement>('[data-quote-line-field="quantity"]')
    const priceEl = sheet.querySelector<HTMLInputElement>('[data-quote-line-field="unitPriceMinor"]')
    const currencyEl = sheet.querySelector<HTMLSelectElement>('[data-quote-term-field="currency"]')
    const saveBtn = sheet.querySelector<HTMLButtonElement>('[data-quote-live-action="save-draft"]')

    await act(async () => {
      if (currencyEl) setControlValue(currencyEl, 'EUR')
      if (descEl) setControlValue(descEl, 'Nordlicht Floodlight 240W')
      if (qtyEl) setControlValue(qtyEl, '50')
      if (priceEl) setControlValue(priceEl, '3700')
    })

    // 1. 首次保存 503 失败：显示 role="alert" 且完整保留所有输入
    await act(async () => saveBtn?.click())
    await flushUi()
    expect(sheet.querySelector('[data-quote-guard-state="save_failed"]')).not.toBeNull()
    expect(descEl?.value).toBe('Nordlicht Floodlight 240W')
    expect(qtyEl?.value).toBe('50')
    expect(priceEl?.value).toBe('3700')
    expect(currencyEl?.value).toBe('EUR')

    // 2. 重试保存成功，点击发送收到 403 -> 进入 denied 态、发送按钮禁用且原草稿完整保留
    await act(async () => saveBtn?.click())
    await flushUi()
    const sendBtn = sheet.querySelector<HTMLButtonElement>('[data-quote-live-action="approve-send"]')
    expect(sendBtn?.disabled).toBe(false)

    await act(async () => sendBtn?.click())
    await flushUi()

    expect(sheet.querySelector('[data-quote-guard-state="denied"]')).not.toBeNull()
    expect(sendBtn?.disabled).toBe(true)
    expect(descEl?.value).toBe('Nordlicht Floodlight 240W')
    expect(qtyEl?.value).toBe('50')
    expect(priceEl?.value).toBe('3700')
  })
})
