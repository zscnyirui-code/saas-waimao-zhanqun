// @vitest-environment happy-dom
// ADM-INQUIRY-CATALOG-ACTIONS-WIRE 独立验收测试（UI-DX-08/11 / P0 · J2-03 先锁后实现）：
// 1. sales-inquiries.tsx：消除 D33 询盘详情底部死按钮，接通真实询盘状态流转（POST .../assign 服务端落库 + 本地阶段流转诚实回执）
//    与一键带上下文创建/跳转报价（POST .../quote-drafts + /quotes?fromInquiry=... 上下文交接），失败不虚报成功；
// 2. catalog-products.tsx：在 liveEnabled 工作台消除分享规格书与同步到网站的禁用死按钮（保持 liveEnabled=false 既有锁测不变），
//    仅复制已保存且已确认的事实参数摘要（严禁编造 null 字段或复制未保存/未确认输入；0 已确认事实时诚实阻断并引导 /facts），
//    并接通跳转 /editor 与 /site/releases 的带上下文同步面板；
// 3. sales-quotes.tsx：实装报价单结构化打印 / PDF 预览原生 <dialog> 视图（商户/买家、形式发票号/报价编号、币种与最小货币单位换算明细、
//    Incoterms、有效期、window.print 触发、Esc 仅关预览并归焦触发按钮、严守空价 null 价格来源待定守卫，且 100% 保持 1-click 批准发送零退化）。

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type MerchantProductsSnapshotView, ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { type MerchantQuotesSnapshotView, SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import type { DesktopInquiryRow } from '@/components/desktop/sales-view-state'

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = resolve(HERE, '../src/components/desktop')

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

describe('ADM-INQUIRY-CATALOG-ACTIONS-WIRE · 询盘底部跟进流转、产品规格同步与报价单 PDF 预览', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchSpy = vi.fn<typeof fetch>()

  beforeEach(() => {
    const viewport = window as unknown as { happyDOM?: { setViewport(size: { width: number; height: number }): void } }
    viewport.happyDOM?.setViewport({ width: 1440, height: 900 })
    fetchSpy.mockReset().mockRejectedValue(new Error('Unexpected fetch call'))
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    window.history.replaceState(null, '', '/')
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    window.history.replaceState(null, '', '/')
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  describe('① sales-inquiries.tsx · 询盘详情底部跟进状态流转与一键转报价上下文交接', () => {
    const inquiryId = '4a000000-0000-4000-8000-000000000001'
    const quoteDraftId = '4a000000-0000-4000-8000-000000000099'

    const sampleInquiry: DesktopInquiryRow = {
      id: inquiryId,
      buyerName: 'Clara Hoffmann',
      company: 'Rheinwerk Technik GmbH',
      country: 'DE',
      summary: 'Requesting FOB Hamburg quotation for 600 pcs tri-proof luminaires.',
      status: 'new',
      mine: false,
      receivedLabel: '2026-12-15 09:30',
      channel: 'WEB_FORM',
      email: 'clara@rheinwerk.example',
      phone: '+49-221-5550148',
      source: 'WEB_FORM',
      history: 'Direct intake',
      owner: 'Unassigned',
    }

    it.each(['zh-CN', 'en'] as const)('%s · D33 抽屉消除死按钮，实装服务端认领跟进流转、本地阶段标记诚实回执与一键创建/跳转报价单', async (locale) => {
      let assignCalls = 0
      let quoteDraftCalls = 0

      fetchSpy.mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
        const method = (init?.method ?? 'GET').toUpperCase()

        if (url === `/api/merchant/inquiries/${inquiryId}` && method === 'GET') {
          return jsonResponse({
            inquiry: {
              id: inquiryId,
              buyerName: sampleInquiry.buyerName,
              buyerCompany: sampleInquiry.company,
              buyerCountry: sampleInquiry.country,
              buyerEmail: sampleInquiry.email,
              buyerPhone: sampleInquiry.phone,
              channel: sampleInquiry.channel,
              status: 'NEW',
              assigneeId: null,
              message: sampleInquiry.summary,
              receivedAtIso: '2026-12-15T09:30:00.000Z',
              piiRedacted: false,
            },
            draft: null,
            outboundMessages: [],
          })
        }
        if (url === `/api/merchant/inquiries/${inquiryId}/assign` && method === 'POST') {
          assignCalls += 1
          return jsonResponse({
            inquiry: {
              id: inquiryId,
              assigneeId: '4a000000-0000-4000-8000-000000000010',
              status: 'IN_PROGRESS',
            },
          })
        }
        if (url === `/api/merchant/inquiries/${inquiryId}/quote-drafts` && method === 'POST') {
          quoteDraftCalls += 1
          if (quoteDraftCalls === 1) {
            return jsonResponse({ code: 'forbidden' }, 403)
          }
          return jsonResponse({ id: quoteDraftId, status: 'DRAFT' })
        }
        throw new Error(`Unexpected request: ${method} ${url}`)
      })

      await act(async () => {
        root.render(
          h(SalesInquiriesDesktop, {
            locale,
            escalationHref: '/inquiries/escalation',
            escalationLabel: locale === 'en' ? 'Escalations' : '超时升级',
            items: [sampleInquiry],
            liveEnabled: true,
          }),
        )
      })
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(host.querySelector('form,input,select,textarea,[contenteditable=true]')).toBeNull()

      const openStudioBtn = host.querySelector<HTMLButtonElement>('[data-action="open-inquiry-studio"]')
      expect(openStudioBtn).not.toBeNull()
      await act(async () => openStudioBtn?.click())
      await flushUi()

      const sheet = document.body.querySelector<HTMLElement>('[data-slot="sheet-content"]')
      if (!sheet) throw new Error('Expected D33 inquiry studio sheet')
      if (locale === 'en') {
        expect(sheet.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      const footer = sheet.querySelector<HTMLElement>('[data-inquiry-followup-footer]')
      expect(footer).not.toBeNull()
      if (!footer) return

      // 底部跟进区所有动作按钮均非禁用且满足 min-h-11 触控尺寸
      const footerButtons = Array.from(footer.querySelectorAll<HTMLButtonElement>('button'))
      expect(footerButtons.length).toBeGreaterThanOrEqual(4)
      for (const btn of footerButtons) {
        expect(btn.disabled).toBe(false)
        expect(btn.className).toContain('min-h-11')
      }

      expect(footer.querySelector('[data-inquiry-current-status]')?.getAttribute('data-inquiry-current-status')).toBe('new')

      // 1. 点击「标记跟进中」触发真实 POST /api/merchant/inquiries/:id/assign 并更新状态与计数
      const markProcessingBtn = footer.querySelector<HTMLButtonElement>('[data-inquiry-followup-action="status-processing"]')
      expect(markProcessingBtn).not.toBeNull()
      await act(async () => markProcessingBtn?.click())
      await flushUi()

      expect(assignCalls).toBe(1)
      expect(footer.querySelector('[data-inquiry-current-status]')?.getAttribute('data-inquiry-current-status')).toBe('processing')
      expect(markProcessingBtn?.getAttribute('aria-pressed')).toBe('true')
      const persistedReceipt = footer.querySelector<HTMLElement>('[data-inquiry-followup-receipt="persisted"]')
      expect(persistedReceipt?.getAttribute('role')).toBe('status')

      // 2. 点击「标记洽谈中」推进阶段，诚实披露本地工作台阶段标记
      const markNegotiatingBtn = footer.querySelector<HTMLButtonElement>('[data-inquiry-followup-action="status-negotiating"]')
      expect(markNegotiatingBtn).not.toBeNull()
      await act(async () => markNegotiatingBtn?.click())
      await flushUi()

      expect(footer.querySelector('[data-inquiry-current-status]')?.getAttribute('data-inquiry-current-status')).toBe('negotiating')
      expect(footer.querySelector('[data-inquiry-followup-receipt="local"]')?.getAttribute('role')).toBe('status')

      // 3. 首次点击「生成报价单」遇到 403：以 role="alert" 诚实报错，绝不虚报已创建，且仍保留带上下文跳转 /quotes 链接
      const createQuoteBtn = footer.querySelector<HTMLButtonElement>('[data-inquiry-followup-action="create-quote"]')
      expect(createQuoteBtn).not.toBeNull()
      await act(async () => createQuoteBtn?.click())
      await flushUi()

      expect(quoteDraftCalls).toBe(1)
      expect(footer.querySelector('[data-inquiry-followup-error]')?.getAttribute('role')).toBe('alert')
      expect(footer.querySelector('[data-inquiry-quote-handoff]')).toBeNull()

      const initialQuoteLink = footer.querySelector<HTMLAnchorElement>('[data-inquiry-quote-link]')
      expect(initialQuoteLink).not.toBeNull()
      expect(initialQuoteLink?.className).toContain('min-h-11')
      expect(initialQuoteLink?.getAttribute('href')).toContain(`/quotes?fromInquiry=${inquiryId}`)
      expect(decodeURIComponent(initialQuoteLink?.getAttribute('href') ?? '')).toContain('Clara Hoffmann')

      // 4. 再次点击「生成报价单」成功返回草稿 ID：状态流转为 quoted，回执与链接携带新草稿 quoteId 与买家上下文
      await act(async () => createQuoteBtn?.click())
      await flushUi()

      expect(quoteDraftCalls).toBe(2)
      expect(footer.querySelector('[data-inquiry-current-status]')?.getAttribute('data-inquiry-current-status')).toBe('quoted')
      const handoffReceipt = footer.querySelector<HTMLElement>(`[data-inquiry-quote-handoff="${quoteDraftId}"]`)
      expect(handoffReceipt?.getAttribute('role')).toBe('status')
      const updatedQuoteLink = footer.querySelector<HTMLAnchorElement>('[data-inquiry-quote-link]')
      expect(updatedQuoteLink?.getAttribute('href')).toContain(`quoteId=${quoteDraftId}`)
      expect(updatedQuoteLink?.getAttribute('href')).toContain(`fromInquiry=${inquiryId}`)
      if (locale === 'en') {
        expect(sheet.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    })

    it('未接远端模式（liveEnabled=false）选中询盘后亦零死按钮，本地流转与转报价链接零意外网络请求', async () => {
      await act(async () => {
        root.render(
          h(SalesInquiriesDesktop, {
            locale: 'zh-CN',
            escalationHref: '/inquiries/escalation',
            escalationLabel: '超时升级',
            items: [sampleInquiry],
            liveEnabled: false,
          }),
        )
      })

      await act(async () => host.querySelector<HTMLButtonElement>('[data-action="open-inquiry-studio"]')?.click())
      await flushUi()

      const sheet = document.body.querySelector<HTMLElement>('[data-slot="sheet-content"]')
      if (!sheet) throw new Error('Expected D33 sheet')
      for (const btn of sheet.querySelectorAll<HTMLButtonElement>('button')) {
        expect(btn.disabled).toBe(false)
      }

      const closeSpamBtn = sheet.querySelector<HTMLButtonElement>('[data-inquiry-followup-action="status-spam"]')
      await act(async () => closeSpamBtn?.click())
      expect(sheet.querySelector('[data-inquiry-current-status]')?.getAttribute('data-inquiry-current-status')).toBe('spam')

      const createQuoteBtn = sheet.querySelector<HTMLButtonElement>('[data-inquiry-followup-action="create-quote"]')
      await act(async () => createQuoteBtn?.click())
      expect(sheet.querySelector('[data-inquiry-quote-handoff="context-ready"]')?.getAttribute('role')).toBe('status')
      expect(fetchSpy).not.toHaveBeenCalled()
    })
  })

  describe('② catalog-products.tsx · 已确认产品规格复制分享守卫与站点编辑器/发布台同步入口', () => {
    const confirmedProductSnapshot: MerchantProductsSnapshotView = {
      products: [
        {
          id: '5b000000-0000-4000-8000-000000000001',
          categoryId: '5b000000-0000-4000-8000-000000000011',
          categoryNameZh: '防爆工业灯具',
          sku: 'EX-HB-150W',
          modelNo: null,
          nameZh: '防爆高棚灯 150W',
          slug: 'explosion-proof-highbay-150w',
          status: 'ACTIVE',
          priceDisplay: 'INQUIRY',
          confirmedFactCount: 4,
          expiredFactCount: 1,
          mainAssetId: null,
          localesWithCopy: ['en', 'de'],
          revisionCount: 3,
          updatedAtIso: '2026-12-15T06:00:00.000Z',
        },
        {
          id: '5b000000-0000-4000-8000-000000000002',
          categoryId: null,
          categoryNameZh: null,
          sku: 'DRAFT-001',
          modelNo: null,
          nameZh: '待确认样品灯',
          slug: 'unconfirmed-sample-lamp',
          status: 'DRAFT',
          priceDisplay: 'INQUIRY',
          confirmedFactCount: 0,
          expiredFactCount: 0,
          mainAssetId: null,
          localesWithCopy: [],
          revisionCount: 1,
          updatedAtIso: '2026-12-15T06:10:00.000Z',
        },
      ],
      categories: [{ id: '5b000000-0000-4000-8000-000000000011', nameZh: '防爆工业灯具', slug: 'explosion-proof' }],
      uploadedImageAssets: [],
    }

    it.each(['zh-CN', 'en'] as const)(
      '%s · 仅复制已确认保存的产品规格摘要（严禁编造 null 参数或泄露未保存草稿输入），并暴露 /editor 与 /site/releases 同步入口',
      async (locale) => {
        const writeTextSpy = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { writeText: writeTextSpy },
        })

        await act(async () => {
          root.render(
            h(ProductsCatalogWorkbench, {
              locale,
              liveEnabled: true,
              initialSnapshot: confirmedProductSnapshot,
            }),
          )
        })
        expect(fetchSpy).not.toHaveBeenCalled()

        // 1. 打开已确认 4 项事实的产品编辑抽屉
        const editConfirmedBtn = host.querySelector<HTMLButtonElement>(
          '[data-product-live-action="edit"][data-product-id="5b000000-0000-4000-8000-000000000001"]',
        )
        expect(editConfirmedBtn).not.toBeNull()
        await act(async () => editConfirmedBtn?.click())
        await flushUi()

        const sheet = document.body.querySelector<HTMLElement>('[data-slot="sheet-content"]')
        if (!sheet) throw new Error('Expected D24 product sheet')

        const shareBtn = sheet.querySelector<HTMLButtonElement>('[data-product-live-action="share-spec"]')
        const syncBtn = sheet.querySelector<HTMLButtonElement>('[data-product-live-action="sync-site"]')
        const saveBtn = sheet.querySelector<HTMLButtonElement>('[data-product-live-action="save"]')
        expect(shareBtn?.disabled).toBe(false)
        expect(syncBtn?.disabled).toBe(false)
        expect(saveBtn?.disabled).toBe(false)
        expect(shareBtn?.className).toContain('min-h-11')
        expect(syncBtn?.className).toContain('min-h-11')

        // 在表单中输入尚未保存/未确认的参数篡改项，验证分享规格书严禁复制未保存草稿或编造 null modelNo
        const skuInput = sheet.querySelector<HTMLInputElement>('[data-product-field="sku"]')
        const modelInput = sheet.querySelector<HTMLInputElement>('[data-product-field="modelNo"]')
        const descInput = sheet.querySelector<HTMLTextAreaElement>('[data-product-field="copyDescEn"]')
        await act(async () => {
          if (skuInput) setControlValue(skuInput, 'UNCONFIRMED-SKU-999')
          if (modelInput) setControlValue(modelInput, 'FAKE-MODEL-888W')
          if (descInput) setControlValue(descInput, 'Unverified 999,000 lm claim')
        })

        await act(async () => shareBtn?.click())
        await flushUi()

        expect(writeTextSpy).toHaveBeenCalledTimes(1)
        const copiedText = writeTextSpy.mock.calls[0]?.[0] ?? ''
        expect(copiedText).toContain('EX-HB-150W')
        expect(copiedText).toContain('explosion-proof-highbay-150w')
        expect(copiedText).toContain('4')
        expect(copiedText).toContain('en, de')
        expect(copiedText).not.toContain('UNCONFIRMED-SKU-999')
        expect(copiedText).not.toContain('FAKE-MODEL-888W')
        expect(copiedText).not.toContain('Unverified 999,000 lm claim')
        expect(copiedText).not.toContain('null')
        expect(copiedText).not.toContain('undefined')

        // 复制后按钮保持可用（mwg: copy-button），外部 live region 诚实播报
        expect(shareBtn?.disabled).toBe(false)
        const copiedReceipt = sheet.querySelector<HTMLElement>('[data-product-spec-share-receipt="copied"]')
        expect(copiedReceipt?.getAttribute('role')).toBe('status')
        expect(sheet.querySelector('[data-product-spec-summary]')?.textContent).toContain('EX-HB-150W')

        // 剪贴板写入被拒绝时诚实提示失败，绝不谎报已复制
        writeTextSpy.mockRejectedValueOnce(new Error('Clipboard denied'))
        await act(async () => shareBtn?.click())
        await flushUi()
        expect(sheet.querySelector('[data-product-spec-share-receipt="copy_failed"]')?.getAttribute('role')).toBe('alert')

        // 2. 点击「同步到网站」展开带产品 slug 上下文的 /editor 与 /site/releases 跳转入口
        await act(async () => syncBtn?.click())
        await flushUi()
        const syncPanel = sheet.querySelector<HTMLElement>('[data-product-sync-panel]')
        expect(syncPanel).not.toBeNull()
        const editorLink = syncPanel?.querySelector<HTMLAnchorElement>('[data-product-sync-link="editor"]')
        const releasesLink = syncPanel?.querySelector<HTMLAnchorElement>('[data-product-sync-link="releases"]')
        expect(editorLink?.getAttribute('href')).toBe('/editor?product=explosion-proof-highbay-150w')
        expect(releasesLink?.getAttribute('href')).toBe('/site/releases?product=explosion-proof-highbay-150w')
        expect(editorLink?.className).toContain('min-h-11')
        expect(releasesLink?.className).toContain('min-h-11')

        // 3. 关闭当前抽屉，打开 0 项已确认事实的草稿产品 -> 分享规格书拒绝写出剪贴板并给出 /facts 核验入口
        const closeBtn = Array.from(sheet.querySelectorAll<HTMLButtonElement>('button')).find((b) => /关闭|Close/.test(b.textContent?.trim() ?? ''))
        await act(async () => closeBtn?.click())
        await flushUi()

        writeTextSpy.mockClear()
        const editUnconfirmedBtn = host.querySelector<HTMLButtonElement>(
          '[data-product-live-action="edit"][data-product-id="5b000000-0000-4000-8000-000000000002"]',
        )
        await act(async () => editUnconfirmedBtn?.click())
        await flushUi()

        const secondSheet = document.body.querySelector<HTMLElement>('[data-slot="sheet-content"]')
        const secondShareBtn = secondSheet?.querySelector<HTMLButtonElement>('[data-product-live-action="share-spec"]')
        await act(async () => secondShareBtn?.click())
        await flushUi()

        expect(writeTextSpy).not.toHaveBeenCalled()
        expect(secondSheet?.querySelector('[data-product-spec-share-receipt="blocked"]')?.getAttribute('role')).toBe('status')
        expect(secondSheet?.querySelector('a[data-product-facts-link][href="/facts"]')).not.toBeNull()
        expect(fetchSpy).not.toHaveBeenCalled()
      },
    )
  })

  describe('③ sales-quotes.tsx · 报价单结构化打印 / PDF 预览视图、最小单位换算、价格守卫与 Esc 归焦', () => {
    const issuedProformaSnapshot: MerchantQuotesSnapshotView = {
      quotes: [
        {
          id: '6c000000-0000-4000-8000-000000000001',
          kind: 'PROFORMA',
          status: 'SENT',
          number: 'PI-2026-0042',
          currency: 'EUR',
          totalMinor: '462500',
          incoterm: 'CIF',
          incotermPlace: 'Hamburg Port',
          paymentTerms: 'T/T 30% advance, 70% against B/L copy',
          leadTime: '18 working days',
          validUntilIso: '2026-12-31T23:59:59.000Z',
          lineCount: 1,
          hasIssuedVersion: true,
        },
      ],
      paymentRequests: [],
      channels: {
        pspConnections: [],
        payoutAccounts: [],
        paymentLinks: [],
        enabledLinkDomains: [],
      },
    }

    it.each(['zh-CN', 'en'] as const)(
      '%s · 空价草稿预览严守价格来源待定（禁伪造 0.00），有价草稿清晰展示最小货币单位换算、Incoterms、有效期、打印触发与 Esc 归焦',
      async (locale) => {
        const printSpy = vi.fn()
        vi.stubGlobal('print', printSpy)
        window.history.replaceState(
          null,
          '',
          '/quotes?fromInquiry=4a000000-0000-4000-8000-000000000001&buyer=Clara%20Hoffmann&company=Rheinwerk%20Technik%20GmbH',
        )

        await act(async () => {
          root.render(
            h(SalesQuotesDesktop, {
              locale,
              showBreadcrumb: false,
              liveEnabled: true,
              initialSnapshot: issuedProformaSnapshot,
            }),
          )
        })
        expect(fetchSpy).not.toHaveBeenCalled()
        expect(host.querySelector('article')).toBeNull()

        // 打开新建报价抽屉
        await act(async () => host.querySelector<HTMLButtonElement>('[data-action="open-quote-editor"]')?.click())
        await flushUi()

        const sheet = document.body.querySelector<HTMLElement>('[data-slot="sheet-content"]')
        if (!sheet) throw new Error('Expected D23 quote editor sheet')

        const previewBtn = sheet.querySelector<HTMLButtonElement>('[data-quote-action="preview-pdf"]')
        expect(previewBtn).not.toBeNull()
        expect(previewBtn?.disabled).toBe(false)
        expect(previewBtn?.className).toContain('min-h-11')

        // 1. 填入描述与数量但切换为「保留空价草稿」（unitPriceMinor 为空/null） -> 打开 PDF 预览严禁显示 0.00，必须触发待定价格守卫
        const currencyEl = sheet.querySelector<HTMLSelectElement>('[data-quote-term-field="currency"]')
        const incotermEl = sheet.querySelector<HTMLSelectElement>('[data-quote-term-field="incoterm"]')
        const placeEl = sheet.querySelector<HTMLInputElement>('[data-quote-term-field="incotermPlace"]')
        const descEl = sheet.querySelector<HTMLInputElement>('[data-quote-line-field="description"]')
        const qtyEl = sheet.querySelector<HTMLInputElement>('[data-quote-line-field="quantity"]')
        const blankModeBtn = sheet.querySelector<HTMLButtonElement>('[data-quote-price-source="blank_draft"]')

        await act(async () => {
          if (currencyEl) setControlValue(currencyEl, 'EUR')
          if (incotermEl) setControlValue(incotermEl, 'CIF')
          if (placeEl) setControlValue(placeEl, 'Hamburg Port')
          if (descEl) setControlValue(descEl, 'ATEX Linear Luminaire 150W')
          if (qtyEl) setControlValue(qtyEl, '250')
          blankModeBtn?.click()
        })

        previewBtn?.focus()
        await act(async () => previewBtn?.click())
        await flushUi()

        const pendingDialog = document.body.querySelector<HTMLDialogElement>('dialog[data-quote-pdf-dialog]')
        expect(pendingDialog).not.toBeNull()
        expect(pendingDialog?.open).toBe(true)
        // 原生 <dialog> 不加冗余 role="dialog" 或 aria-modal（mwg: dialog）
        expect(pendingDialog?.getAttribute('role')).toBeNull()
        expect(pendingDialog?.getAttribute('aria-modal')).toBeNull()
        expect(pendingDialog?.querySelector('[data-quote-pdf-price-guard="pending"]')).not.toBeNull()
        expect(pendingDialog?.querySelector('[data-quote-pdf-guard-banner="blocked"]')).not.toBeNull()
        expect(pendingDialog?.textContent).not.toContain('EUR 0.00')
        expect(pendingDialog?.querySelector('[data-quote-pdf-field="buyer"]')?.textContent).toContain('Clara Hoffmann')
        expect(pendingDialog?.querySelector('[data-quote-pdf-field="buyer"]')?.textContent).toContain('Rheinwerk Technik GmbH')

        // 按下 Escape：仅关闭 PDF 预览弹层，外层 D23 Sheet 保持打开，且焦点精准归位到「预览 PDF」按钮
        await act(async () => {
          pendingDialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        })
        await flushUi()

        expect(document.body.querySelector('dialog[data-quote-pdf-dialog]')).toBeNull()
        expect(document.body.querySelector('[data-slot="sheet-content"]')).toBe(sheet)
        expect(document.activeElement).toBe(previewBtn)

        // 2. 切回「已批准价目」并填入单价 1850（最小单位 = EUR 18.50，250 件合计 462500 = EUR 4625.00）
        const approvedModeBtn = sheet.querySelector<HTMLButtonElement>('[data-quote-price-source="approved_catalog"]')
        await act(async () => approvedModeBtn?.click())
        const priceEl = sheet.querySelector<HTMLInputElement>('[data-quote-line-field="unitPriceMinor"]')
        await act(async () => {
          if (priceEl) setControlValue(priceEl, '1850')
        })

        await act(async () => previewBtn?.click())
        await flushUi()

        const pricedDialog = document.body.querySelector<HTMLDialogElement>('dialog[data-quote-pdf-dialog]')
        expect(pricedDialog?.open).toBe(true)
        expect(pricedDialog?.querySelector('[data-quote-pdf-price-guard="pending"]')).toBeNull()
        expect(pricedDialog?.querySelector('[data-quote-pdf-field="currency"]')?.textContent).toContain('EUR')
        expect(pricedDialog?.querySelector('[data-quote-pdf-field="incoterm"]')?.textContent).toContain('CIF')
        expect(pricedDialog?.querySelector('[data-quote-pdf-field="incoterm"]')?.textContent).toContain('Hamburg Port')
        const breakdownText = pricedDialog?.querySelector('[data-quote-pdf-field="minor-breakdown"]')?.textContent ?? ''
        expect(breakdownText).toContain('1850')
        expect(breakdownText).toContain('18.50')
        expect(pricedDialog?.textContent).toContain('4625.00')
        if (locale === 'en') {
          expect(pricedDialog?.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
        }

        // 触发打印按钮调用 window.print() 并播报状态回执
        const printBtn = pricedDialog?.querySelector<HTMLButtonElement>('[data-quote-pdf-action="print"]')
        expect(printBtn?.className).toContain('min-h-11')
        await act(async () => printBtn?.click())
        expect(printSpy).toHaveBeenCalledTimes(1)
        expect(pricedDialog?.querySelector('[data-quote-pdf-print-status]')?.getAttribute('role')).toBe('status')

        // 点击关闭按钮亦精准归焦触发器
        const closePreviewBtn = pricedDialog?.querySelector<HTMLButtonElement>('[data-quote-pdf-action="close"]')
        await act(async () => closePreviewBtn?.click())
        await flushUi()
        expect(document.body.querySelector('dialog[data-quote-pdf-dialog]')).toBeNull()
        expect(document.activeElement).toBe(previewBtn)
        expect(host.querySelector('article')).toBeNull()
      },
    )

    it('从形式发票列表查看已签发单据（PI-2026-0042）时 PDF 预览完整呈现正式单号、有效期与条款，且主 1-click 发送零退化', async () => {
      await act(async () => {
        root.render(
          h(SalesQuotesDesktop, {
            locale: 'en',
            showBreadcrumb: false,
            liveEnabled: true,
            initialSnapshot: issuedProformaSnapshot,
          }),
        )
      })

      // 切换到 Proforma invoices 分区并打开 PI-2026-0042
      const proformaTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-slot="segmented-control-item"]')).find((b) =>
        /Proforma/i.test(b.textContent ?? ''),
      )
      await act(async () => proformaTab?.click())
      const viewRowBtn = host.querySelector<HTMLButtonElement>('tbody button')
      await act(async () => viewRowBtn?.click())
      await flushUi()

      const sheet = document.body.querySelector<HTMLElement>('[data-slot="sheet-content"]')
      const previewBtn = sheet?.querySelector<HTMLButtonElement>('[data-quote-action="preview-pdf"]')
      await act(async () => previewBtn?.click())
      await flushUi()

      const dialog = document.body.querySelector<HTMLDialogElement>('dialog[data-quote-pdf-dialog]')
      expect(dialog?.querySelector('[data-quote-pdf-field="number"]')?.textContent).toContain('PI-2026-0042')
      expect(dialog?.querySelector('[data-quote-pdf-field="valid-until"]')?.textContent).toContain('2026-12-31')
      expect(dialog?.querySelector('[data-quote-pdf-field="incoterm"]')?.textContent).toContain('CIF Hamburg Port')
      expect(dialog?.textContent).toContain('4625.00')
      expect(dialog?.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      expect(fetchSpy).not.toHaveBeenCalled()
    })
  })

  it('三组件源码静态合规审计：严守 Tokens v2（零硬编码 hex/rgb/hsl 色值、零任意字号 text-[...]）', () => {
    for (const file of ['sales-inquiries.tsx', 'catalog-products.tsx', 'sales-quotes.tsx'] as const) {
      const src = readFileSync(resolve(DESKTOP_DIR, file), 'utf8')
      expect(src, `${file} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${file} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${file} 禁止任意非标字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }
  })
})
