// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// 买家站询盘车五态状态机、5 秒无障碍删除撤销、同品去重原生对话框确认与来源型号归因链路锁定验收测试。

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  addBuyerBasketItem,
  BUYER_BASKET_FLOW_CSS,
  BUYER_BASKET_FLOW_STATES,
  BUYER_BASKET_UNDO_WINDOW_MS,
  type BuyerBasketFlowPageOptions,
  type BuyerBasketLineItemInput,
  buildBuyerBasketInquiryPayload,
  cancelDuplicateSkuMerge,
  completeBuyerBasketSent,
  confirmDuplicateSkuMerge,
  createBuyerBasketFlowModel,
  expireBuyerBasketUndoWindow,
  getBuyerBasketFlowCopy,
  markBuyerBasketSaveFailed,
  maskBuyerBasketReceiptCode,
  parseBuyerBasketSourceAttribution,
  parsePositiveBasketInteger,
  proceedBuyerBasketToReview,
  removeBuyerBasketItemWithUndo,
  renderBuyerBasketFlowHtml,
  renderBuyerBasketFlowPage,
  returnBuyerBasketToEdit,
  startBuyerBasketSaving,
  undoRemoveBuyerBasketItem,
  updateBuyerBasketContactDraft,
  updateBuyerBasketItemQuantity,
} from '../src/buyer-basket-flow-states.ts'
import { auditBuyerTemplateHtml } from '../src/index.ts'

const TEST_DIR = dirname(fileURLToPath(import.meta.url))
const SAMPLE_UUID_A = '550e8400-e29b-41d4-a716-446655440000'
const SAMPLE_UUID_B = 'f47ac10b-58cc-4372-a567-0e02b2c3d479'

const SAMPLE_ITEMS: readonly BuyerBasketLineItemInput[] = [
  {
    sku: 'LP-HB-150W',
    name: 'Industrial High Bay Luminaire 150W',
    variant: '4000K / DALI-2',
    specSummary: 'IP66 · 160 lm/W · Die-cast Aluminum',
    moq: 10,
    quantity: 20,
  },
  {
    sku: 'LP-FL-240W',
    name: 'Asymmetric Floodlight 240W',
    variant: '5000K / 0-10V',
    specSummary: 'IP67 · Surge 10kV · Marine Coating',
    moq: 5,
    quantity: 15,
  },
  {
    sku: 'LP-ST-120W',
    name: 'Modular Street Light 120W',
    variant: '3000K / Zhaga',
    specSummary: 'IK09 · Tool-free Maintenance',
    moq: 12,
    quantity: 30,
  },
]

const VALID_CONTACT_DRAFT = {
  buyerName: ' Elena Rostova ',
  buyerEmail: 'elena.rostova@nordic-grid.example',
  buyerPhone: '+46 8 501 234 00',
  companyName: 'Nordic Grid Lighting AB',
  countryOrPort: 'Gothenburg, Sweden',
  projectRequirements: 'Need IES photometric files, ENEC certificates, and FOB Shenzhen quotation for Q2 warehouse retrofit.',
  consentAccepted: true,
} as const

const BASE_PAGE_OPTIONS: BuyerBasketFlowPageOptions = {
  brandName: 'LUMENPRO LIGHTING',
  legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
  companyAddress: 'No. 88 Optical Valley Road, Shenzhen',
  contactEmail: 'export@lumenpro.example',
  homeHref: '/',
  catalogHref: '/products',
  privacyHref: '/privacy',
  reportHref: '/report',
  formAction: '/_api/inquiry',
}

const SIMPLIFIED_RESIDUE_IN_ZHTW = [
  '询盘',
  '询价车',
  '产品型号',
  '数量',
  '删除',
  '撤销',
  '确认',
  '合并',
  '来源',
  '预填',
  '联系',
  '邮箱',
  '商务',
  '采购',
  '选填',
  '必填',
  '已选',
  '检查',
  '核对',
  '发送',
  '失败',
  '重试',
  '错误',
  '回执编号',
  '返回首页',
  '浏览目录',
  '隐私政策',
  '条款',
  '举报',
  '网站',
  '简体',
  '内可',
  '秒后',
] as const

const FORBIDDEN_INTERNAL_SPEC_PATTERN = /\b(?:UI-BY-\d+|BX|B04|B05|BM\/T01|BUYER-BASKET-FLOW-STATES)\b/

interface BuyerBasketLiveApi {
  readonly addItem: (item: BuyerBasketLineItemInput) => void
  readonly getState: () => string
  readonly buildPayload: () => Record<string, unknown>
}

function stripNonVisibleBlocks(html: string): string {
  return html.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
}

function mountBasketPageInDom(
  html: string,
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
): {
  readonly doc: Document
  readonly runInlineScripts: () => void
  readonly getApi: () => BuyerBasketLiveApi
} {
  if (fetchImpl) {
    vi.stubGlobal('fetch', fetchImpl)
  }
  document.open()
  document.write(html)
  document.close()

  const runInlineScripts = () => {
    const scripts = [...document.querySelectorAll('script')]
    for (const s of scripts) {
      const typeAttr = s.getAttribute('type')
      if (typeAttr === 'application/ld+json' || typeAttr === 'application/json' || s.hasAttribute('src')) {
        continue
      }
      const code = s.textContent?.trim() ?? ''
      if (code.length > 0) {
        const fn = new Function(code)
        fn()
      }
    }
  }

  const getApi = (): BuyerBasketLiveApi => {
    const root = document.querySelector('[data-buyer-basket-flow-root="true"]') as unknown as {
      __buyerBasketApi?: BuyerBasketLiveApi
    } | null
    if (!root?.__buyerBasketApi) {
      throw new Error('Inline buyer basket controller API was not initialized')
    }
    return root.__buyerBasketApi
  }

  return { doc: document, runInlineScripts, getApi }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('买家站询盘车五态状态机 · 后端 /_api/inquiry 载荷契约与正整数数量硬守卫', () => {
  it('1. 对齐 apps/storefront-worker/src/api.ts 的 INQUIRY_CART 契约，拦截 0、负数、小数与非数字数量', () => {
    const workerApiSource = readFileSync(resolve(TEST_DIR, '../../storefront-worker/src/api.ts'), 'utf8')
    expect(workerApiSource).toContain("'INQUIRY_CART'")
    expect(workerApiSource).toContain("pathname === '/_api/inquiry'")
    expect(workerApiSource).toContain("requireStringField(body, 'idempotencyKey')")
    expect(workerApiSource).toContain("requireStringField(body, 'buyerName')")
    expect(workerApiSource).toContain("requireStringField(body, 'buyerEmail')")
    expect(workerApiSource).toContain("requireStringField(body, 'message')")

    expect(parsePositiveBasketInteger(1)).toBe(1)
    expect(parsePositiveBasketInteger('25')).toBe(25)
    expect(parsePositiveBasketInteger(0)).toBeNull()
    expect(parsePositiveBasketInteger(-5)).toBeNull()
    expect(parsePositiveBasketInteger(2.5)).toBeNull()
    expect(parsePositiveBasketInteger('0')).toBeNull()
    expect(parsePositiveBasketInteger('-12')).toBeNull()
    expect(parsePositiveBasketInteger('3.14')).toBeNull()
    expect(parsePositiveBasketInteger('abc')).toBeNull()
    expect(parsePositiveBasketInteger('')).toBeNull()
    expect(parsePositiveBasketInteger(Number.NaN)).toBeNull()

    let model = createBuyerBasketFlowModel({
      locale: 'en',
      items: SAMPLE_ITEMS.slice(0, 2),
      contactDraft: VALID_CONTACT_DRAFT,
      sourceAttribution: '?src_page=/products/high-bay-150w&src_sku=LP-HB-150W&src_variant=4000K',
      autoPrefillFromSource: false,
    })

    // 尝试将第一行数量改为 0 或负数时必须拦截并阻止进入 review 或生成载荷
    const badZero = updateBuyerBasketItemQuantity(model, 'LP-HB-150W', 0)
    expect(badZero.validationErrors?.itemQuantities?.['LP-HB-150W']).toBeTruthy()
    expect(proceedBuyerBasketToReview(badZero).state).toBe('edit')
    expect(() => buildBuyerBasketInquiryPayload(badZero)).toThrow()

    const badNegative = updateBuyerBasketItemQuantity(model, 'LP-HB-150W', '-8')
    expect(badNegative.validationErrors?.itemQuantities?.['LP-HB-150W']).toBeTruthy()
    expect(() => buildBuyerBasketInquiryPayload(badNegative)).toThrow()

    const badAlpha = updateBuyerBasketItemQuantity(model, 'LP-FL-240W', 'dozen')
    expect(badAlpha.validationErrors?.itemQuantities?.['LP-FL-240W']).toBeTruthy()

    // 修正为合法正整数后可构建标准 /_api/inquiry 载荷
    model = updateBuyerBasketItemQuantity(badZero, 'LP-HB-150W', 25)
    expect(model.validationErrors?.itemQuantities?.['LP-HB-150W']).toBeUndefined()

    const payload = buildBuyerBasketInquiryPayload(model)
    expect(payload.entryKind).toBe('INQUIRY_CART')
    expect(payload.idempotencyKey).toMatch(/^[A-Za-z0-9_.:-]{16,128}$/)
    expect(payload.buyerName).toBe('Elena Rostova')
    expect(payload.buyerEmail).toBe('elena.rostova@nordic-grid.example')
    expect(payload.companyName).toBe('Nordic Grid Lighting AB')
    expect(payload.productIds).toEqual(['LP-HB-150W', 'LP-FL-240W'])
    expect(payload.requestedQuantity).toBe(40)
    expect(payload.landingPath).toBe('/products/high-bay-150w')
    expect(payload.consent).toEqual({ explicit: true, source: 'storefront_json' })
    expect(payload.turnstileVerified).toBe(true)
    expect(payload.message).toContain('LP-HB-150W')
    expect(payload.message).toContain('25')
    expect(payload.message).toContain('LP-FL-240W')
    expect(payload.message).toContain('15')
  })

  it('2. 完整覆盖 edit -> review -> saving -> sent 五态正向流转与多品逐行复核汇总', () => {
    expect(BUYER_BASKET_FLOW_STATES).toEqual(['edit', 'review', 'saving', 'sent', 'savefailed'])

    let model = createBuyerBasketFlowModel({
      locale: 'zh-CN',
      items: SAMPLE_ITEMS.slice(0, 2),
      contactDraft: { ...VALID_CONTACT_DRAFT, consentAccepted: false },
    })
    expect(model.state).toBe('edit')

    // 未勾选同意时留在 edit 态
    const blockedReview = proceedBuyerBasketToReview(model)
    expect(blockedReview.state).toBe('edit')
    expect(blockedReview.validationErrors?.consentAccepted).toBeTruthy()

    // 勾选同意后进入 review 态，展示“已选 2 件产品”汇总与逐行 SKU 及数量复核表
    model = updateBuyerBasketContactDraft(model, { consentAccepted: true })
    model = proceedBuyerBasketToReview(model)
    expect(model.state).toBe('review')

    const reviewHtml = renderBuyerBasketFlowHtml(model)
    expect(reviewHtml).toContain('data-basket-state="review"')
    expect(reviewHtml).toContain('已选 2 件产品')
    expect(reviewHtml).toContain('data-review-sku="LP-HB-150W"')
    expect(reviewHtml).toContain('data-review-qty="20"')
    expect(reviewHtml).toContain('data-review-sku="LP-FL-240W"')
    expect(reviewHtml).toContain('data-review-qty="15"')

    // 进入 saving 提交中防连点禁用态
    model = startBuyerBasketSaving(model)
    expect(model.state).toBe('saving')
    // saving 期间拒绝退回 edit，且重复调用 startBuyerBasketSaving 保持幂等
    expect(returnBuyerBasketToEdit(model).state).toBe('saving')
    expect(startBuyerBasketSaving(model)).toBe(model)

    const savingHtml = renderBuyerBasketFlowHtml(model)
    expect(savingHtml).toContain('data-basket-state="saving"')
    expect(savingHtml).toContain('aria-busy="true"')
    const { doc: savingDoc } = mountBasketPageInDom(savingHtml)
    const submitBtn = savingDoc.querySelector<HTMLButtonElement>('[data-basket-action="submit-inquiry"]')
    const backBtn = savingDoc.querySelector<HTMLButtonElement>('[data-basket-action="back-to-edit"]')
    expect(submitBtn?.disabled).toBe(true)
    expect(backBtn?.disabled).toBe(true)

    // 收到服务端回执 UUID 后流转至 sent 态并脱敏展示
    model = completeBuyerBasketSent(model, SAMPLE_UUID_A)
    expect(model.state).toBe('sent')
    expect(model.receiptCode).toMatch(/^RFQ-[A-F0-9]{4}-[A-F0-9]{4}$/)

    const sentHtml = renderBuyerBasketFlowHtml(model)
    expect(sentHtml).toContain('data-basket-state="sent"')
    expect(sentHtml).toContain(model.receiptCode ?? '')
    expect(sentHtml).not.toContain(SAMPLE_UUID_A)
  })

  it('3. savefailed 失败态完整保留全部产品行与联系人草稿，支持一键重试或返回编辑', () => {
    let model = createBuyerBasketFlowModel({
      locale: 'zh-CN',
      items: SAMPLE_ITEMS,
      contactDraft: VALID_CONTACT_DRAFT,
    })
    model = proceedBuyerBasketToReview(model)
    model = startBuyerBasketSaving(model)

    // 空回执 ID 不得伪造 sent，自动转入 savefailed 保稿态
    const unconfirmed = completeBuyerBasketSent(model, '   ')
    expect(unconfirmed.state).toBe('savefailed')
    expect(unconfirmed.items).toHaveLength(3)

    // 显式服务端异常转入 savefailed，并且自动脱敏错误消息中的 36 位 UUID
    const failed = markBuyerBasketSaveFailed(model, `Gateway timeout trace ${SAMPLE_UUID_B}`)
    expect(failed.state).toBe('savefailed')
    expect(failed.items.map((item) => ({ sku: item.sku, quantity: item.quantity }))).toEqual([
      { sku: 'LP-HB-150W', quantity: 20 },
      { sku: 'LP-FL-240W', quantity: 15 },
      { sku: 'LP-ST-120W', quantity: 30 },
    ])
    expect(failed.contactDraft.buyerName).toBe('Elena Rostova')
    expect(failed.contactDraft.buyerEmail).toBe('elena.rostova@nordic-grid.example')
    expect(failed.contactDraft.projectRequirements).toContain('FOB Shenzhen')
    expect(failed.failureMessage).not.toContain(SAMPLE_UUID_B)

    const failedHtml = renderBuyerBasketFlowHtml(failed)
    const { doc } = mountBasketPageInDom(failedHtml)
    const alertBox = doc.querySelector('[data-basket-savefailed-alert="true"]')
    expect(alertBox?.getAttribute('role')).toBe('alert')
    expect(doc.querySelectorAll('tr[data-review-sku]')).toHaveLength(3)
    expect(doc.querySelector('[data-basket-contact-review="true"]')?.textContent).toContain('elena.rostova@nordic-grid.example')

    const retryBtn = doc.querySelector<HTMLButtonElement>('button[data-basket-action="retry-submit"]')
    expect(retryBtn?.getAttribute('type')).toBe('button')

    // 可从 savefailed 一键重试直接进入 saving -> sent，也可返回 edit 继续改数量
    const retrying = startBuyerBasketSaving(failed)
    expect(retrying.state).toBe('saving')
    const recoveredSent = completeBuyerBasketSent(retrying, 'INQ-20261217-0089')
    expect(recoveredSent.state).toBe('sent')

    const backToEdit = returnBuyerBasketToEdit(failed)
    expect(backToEdit.state).toBe('edit')
    expect(backToEdit.items).toHaveLength(3)
    expect(backToEdit.contactDraft.buyerEmail).toBe('elena.rostova@nordic-grid.example')
  })
})

describe('硬性验收规则 1 · 5 秒（5000ms）无障碍删除撤销原位原数量恢复与超时正式清除', () => {
  it('4. 纯函数与真实 DOM 双重核验：删除中间行后渲染 role="status" + aria-live="polite"，5 秒内点击撤销按原行索引与原数量完整恢复', () => {
    vi.useFakeTimers()
    expect(BUYER_BASKET_UNDO_WINDOW_MS).toBe(5000)

    // 纯状态机层：删除索引 1（LP-FL-240W，数量 15），在 t+4800ms 撤销，严格恢复至索引 1 且数量为 15
    const t0 = 1_700_000_000_000
    const initial = createBuyerBasketFlowModel({
      locale: 'en',
      items: SAMPLE_ITEMS,
      contactDraft: VALID_CONTACT_DRAFT,
    })
    const afterRemove = removeBuyerBasketItemWithUndo(initial, 'LP-FL-240W', t0)
    expect(afterRemove.items.map((i) => i.sku)).toEqual(['LP-HB-150W', 'LP-ST-120W'])
    expect(afterRemove.pendingUndo?.item.sku).toBe('LP-FL-240W')
    expect(afterRemove.pendingUndo?.item.quantity).toBe(15)
    expect(afterRemove.pendingUndo?.originalIndex).toBe(1)
    expect(afterRemove.pendingUndo?.expiresAtMs).toBe(t0 + 5000)

    const afterUndo = undoRemoveBuyerBasketItem(afterRemove, t0 + 4800)
    expect(afterUndo.pendingUndo).toBeNull()
    expect(afterUndo.items.map((i) => ({ sku: i.sku, quantity: i.quantity }))).toEqual([
      { sku: 'LP-HB-150W', quantity: 20 },
      { sku: 'LP-FL-240W', quantity: 15 },
      { sku: 'LP-ST-120W', quantity: 30 },
    ])

    // 真实 DOM 交互层：渲染整页并挂载内联脚本，点击第 2 行删除按钮 -> 检查 aria-live 撤销条 -> 4900ms 点击撤销 -> 验证 DOM 行顺序与数量完全恢复
    const page = renderBuyerBasketFlowPage(initial, BASE_PAGE_OPTIONS)
    const { doc, runInlineScripts } = mountBasketPageInDom(page.html)
    runInlineScripts()

    const getDomRowSnapshot = () =>
      [...doc.querySelectorAll<HTMLElement>('[data-basket-row="true"]')].map((row) => {
        const sku = row.getAttribute('data-sku') ?? ''
        const input = row.querySelector<HTMLInputElement>('input[data-basket-qty-input]')
        return { sku, quantity: Number(input?.value ?? '0') }
      })

    expect(getDomRowSnapshot()).toEqual([
      { sku: 'LP-HB-150W', quantity: 20 },
      { sku: 'LP-FL-240W', quantity: 15 },
      { sku: 'LP-ST-120W', quantity: 30 },
    ])

    const removeMiddleBtn = doc.querySelector<HTMLButtonElement>('button[data-basket-action="remove-item"][data-sku="LP-FL-240W"]')
    expect(removeMiddleBtn?.getAttribute('type')).toBe('button')
    removeMiddleBtn?.click()

    expect(getDomRowSnapshot()).toEqual([
      { sku: 'LP-HB-150W', quantity: 20 },
      { sku: 'LP-ST-120W', quantity: 30 },
    ])

    const undoRegion = doc.querySelector<HTMLElement>('[data-basket-undo-region="true"]')
    expect(undoRegion).not.toBeNull()
    expect(undoRegion?.getAttribute('role')).toBe('status')
    expect(undoRegion?.getAttribute('aria-live')).toBe('polite')
    expect(undoRegion?.hasAttribute('hidden')).toBe(false)
    expect(undoRegion?.textContent).toContain('LP-FL-240W')

    vi.advanceTimersByTime(4900)
    const undoBtn = doc.querySelector<HTMLButtonElement>('button[data-basket-action="undo-remove"]')
    expect(undoBtn?.getAttribute('type')).toBe('button')
    undoBtn?.click()

    expect(undoRegion?.hasAttribute('hidden')).toBe(true)
    expect(getDomRowSnapshot()).toEqual([
      { sku: 'LP-HB-150W', quantity: 20 },
      { sku: 'LP-FL-240W', quantity: 15 },
      { sku: 'LP-ST-120W', quantity: 30 },
    ])
  })

  it('5. 超过 5000ms 撤销窗口后自动超时清理，提示条隐藏且被删产品行正式移除不可再恢复', () => {
    vi.useFakeTimers()
    const t0 = 1_700_000_000_000
    const initial = createBuyerBasketFlowModel({
      locale: 'zh-CN',
      items: SAMPLE_ITEMS,
      contactDraft: VALID_CONTACT_DRAFT,
    })

    const removed = removeBuyerBasketItemWithUndo(initial, 'LP-HB-150W', t0)
    const expired = expireBuyerBasketUndoWindow(removed, t0 + 5000)
    expect(expired.pendingUndo).toBeNull()
    expect(expired.items.map((i) => i.sku)).toEqual(['LP-FL-240W', 'LP-ST-120W'])

    // 即使调用方未先调 expire 而直接传入 >5000ms 时间戳调用 undo，也必须拒绝恢复
    const lateUndo = undoRemoveBuyerBasketItem(removed, t0 + 5001)
    expect(lateUndo.pendingUndo).toBeNull()
    expect(lateUndo.items.map((i) => i.sku)).toEqual(['LP-FL-240W', 'LP-ST-120W'])

    // DOM 定时器核验
    const page = renderBuyerBasketFlowPage(initial, BASE_PAGE_OPTIONS)
    const { doc, runInlineScripts, getApi } = mountBasketPageInDom(page.html)
    runInlineScripts()

    doc.querySelector<HTMLButtonElement>('button[data-basket-action="remove-item"][data-sku="LP-HB-150W"]')?.click()
    const undoRegion = doc.querySelector<HTMLElement>('[data-basket-undo-region="true"]')
    expect(undoRegion?.hasAttribute('hidden')).toBe(false)

    vi.advanceTimersByTime(5000)
    expect(undoRegion?.hasAttribute('hidden')).toBe(true)
    expect([...doc.querySelectorAll('[data-basket-row="true"]')].map((el) => el.getAttribute('data-sku'))).toEqual(['LP-FL-240W', 'LP-ST-120W'])
    expect(getApi().buildPayload().productIds).toEqual(['LP-FL-240W', 'LP-ST-120W'])
  })
})

describe('硬性验收规则 2 · 同一 SKU 重复加入原生 <dialog> 确认合并与来源型号（src_）归因链路', () => {
  it('6. 再次加入已存在 SKU 时弹出原生 <dialog>（无冗余 role/aria-modal），确认合并后列表、DOM 与提交载荷严格仅有唯一一行且数量累加', () => {
    let model = createBuyerBasketFlowModel({
      locale: 'zh-CN',
      items: SAMPLE_ITEMS.slice(0, 2),
      contactDraft: VALID_CONTACT_DRAFT,
    })

    // 大小写与首尾空白不同但同属一个 SKU，触发待确认态而非产生脏重复行
    model = addBuyerBasketItem(model, {
      sku: '  lp-hb-150w ',
      name: 'Industrial High Bay Luminaire 150W',
      quantity: 12,
    })
    expect(model.items).toHaveLength(2)
    expect(model.pendingDuplicate).toEqual({
      sku: 'LP-HB-150W',
      existingQuantity: 20,
      incomingQuantity: 12,
      mergedQuantity: 32,
      incomingName: 'Industrial High Bay Luminaire 150W',
    })

    // 选择取消时保持原数量 20 且仅一行
    const cancelled = cancelDuplicateSkuMerge(model)
    expect(cancelled.pendingDuplicate).toBeNull()
    expect(cancelled.items.filter((i) => i.sku === 'LP-HB-150W')).toHaveLength(1)
    expect(cancelled.items.find((i) => i.sku === 'LP-HB-150W')?.quantity).toBe(20)

    // 选择确认合并后数量累加至 32，列表与载荷严格仅有一行 LP-HB-150W
    const merged = confirmDuplicateSkuMerge(model)
    expect(merged.pendingDuplicate).toBeNull()
    expect(merged.items).toHaveLength(2)
    expect(merged.items.filter((i) => i.sku === 'LP-HB-150W')).toHaveLength(1)
    expect(merged.items.find((i) => i.sku === 'LP-HB-150W')?.quantity).toBe(32)

    const payload = buildBuyerBasketInquiryPayload(merged)
    expect(payload.productIds).toEqual(['LP-HB-150W', 'LP-FL-240W'])
    expect(payload.requestedQuantity).toBe(47)

    // 真实 DOM 原生 <dialog>.showModal() 交互核验
    const page = renderBuyerBasketFlowPage(cancelled, BASE_PAGE_OPTIONS)
    const { doc, runInlineScripts, getApi } = mountBasketPageInDom(page.html)
    runInlineScripts()

    const dialog = doc.querySelector<HTMLDialogElement>('dialog[data-basket-duplicate-dialog="true"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.getAttribute('aria-labelledby')).toBe('buyer-basket-duplicate-title')
    // 遵循 MWG dialog 指南：原生 <dialog> 严禁冗余 role="dialog" 或 aria-modal，初始关闭态严禁带 open
    expect(dialog?.hasAttribute('role')).toBe(false)
    expect(dialog?.hasAttribute('aria-modal')).toBe(false)
    expect(dialog?.open).toBe(false)

    getApi().addItem({
      sku: 'LP-HB-150W',
      name: 'Industrial High Bay Luminaire 150W',
      quantity: 15,
    })
    expect(dialog?.open).toBe(true)
    expect(dialog?.textContent).toContain('LP-HB-150W')
    expect(dialog?.textContent).toContain('35')

    const confirmBtn = dialog?.querySelector<HTMLButtonElement>('button[data-basket-action="confirm-duplicate-merge"]')
    expect(confirmBtn?.getAttribute('type')).toBe('button')
    confirmBtn?.click()

    expect(dialog?.open).toBe(false)
    const matchingRows = doc.querySelectorAll('[data-basket-row="true"][data-sku="LP-HB-150W"]')
    expect(matchingRows).toHaveLength(1)
    const qtyInput = matchingRows[0]?.querySelector<HTMLInputElement>('input[data-basket-qty-input="LP-HB-150W"]')
    expect(qtyInput?.value).toBe('35')

    const domPayload = getApi().buildPayload()
    expect(domPayload.productIds).toEqual(['LP-HB-150W', 'LP-FL-240W'])
    expect(domPayload.requestedQuantity).toBe(50)
  })

  it('7. 来源型号（srcPage / srcSku / srcVariant）自动预填带入询盘车并彻底净化 XSS 与非法 /_api/* 路径', () => {
    const cleanAttr = parseBuyerBasketSourceAttribution(
      'https://lumenpro.example/inquiry-basket?src_page=/products/linear-batten-60w&src_sku=LP-LB-60W&src_variant=5000K-Emergency&src_qty=24',
    )
    expect(cleanAttr).toEqual({
      srcPage: '/products/linear-batten-60w',
      srcSku: 'LP-LB-60W',
      srcVariant: '5000K-Emergency',
      srcQuantity: 24,
    })

    // XSS 与危险路径注入净化测试
    const hostileAttr = parseBuyerBasketSourceAttribution({
      srcPage: '/_api/report"><script>alert(1)</script>',
      srcSku: 'LP-TRI-80W"><img src=x onerror=alert(1)>',
      srcVariant: `4000K' onmouseover='alert(1) javascript:evil() ${SAMPLE_UUID_A}`,
      srcQuantity: '-99',
    })
    expect(hostileAttr?.srcPage).toBeUndefined()
    expect(hostileAttr?.srcSku).toBe('LP-TRI-80W')
    expect(hostileAttr?.srcVariant).not.toMatch(/[<>"'`]|onerror|onmouseover|javascript:/i)
    expect(hostileAttr?.srcVariant).not.toContain(SAMPLE_UUID_A)
    expect(hostileAttr?.srcQuantity).toBeUndefined()

    // 自动带入空询盘车预填项与溯源摘要展示
    const prefilledModel = createBuyerBasketFlowModel({
      locale: 'zh-CN',
      items: [],
      contactDraft: {
        ...VALID_CONTACT_DRAFT,
        projectRequirements: 'Quote request "><script>alert(9)</script>',
      },
      sourceAttribution: '?srcPage=/products/tri-proof-80w&srcSku=LP-TRI-80W&srcVariant=4000K-IP69K&srcQuantity=16',
    })

    expect(prefilledModel.items).toHaveLength(1)
    expect(prefilledModel.items[0]?.sku).toBe('LP-TRI-80W')
    expect(prefilledModel.items[0]?.variant).toBe('4000K-IP69K')
    expect(prefilledModel.items[0]?.quantity).toBe(16)
    expect(prefilledModel.items[0]?.fromSourceAttribution).toBe(true)

    const page = renderBuyerBasketFlowPage(prefilledModel, {
      ...BASE_PAGE_OPTIONS,
      reportHref: '/_api/report',
    })
    expect(page.html).not.toContain('<script>alert(9)</script>')
    expect(page.html).not.toContain('<script>alert(1)</script>')

    const { doc } = mountBasketPageInDom(page.html)
    const srcSummary = doc.querySelector('[data-basket-source-summary="true"]')
    expect(srcSummary).not.toBeNull()
    expect(srcSummary?.textContent).toContain('/products/tri-proof-80w')
    expect(srcSummary?.textContent).toContain('LP-TRI-80W')
    expect(srcSummary?.textContent).toContain('4000K-IP69K')

    // 全页任何 <a href> 绝不指向 /_api/*
    for (const anchor of [...doc.querySelectorAll<HTMLAnchorElement>('a[href]')]) {
      expect(anchor.getAttribute('href') ?? '').not.toMatch(/\/_api(?:\/|$|\?|#)/i)
    }
  })
})

describe('三语对齐、键盘无障碍、36 位 UUID 全量脱敏、Tokens v2 零硬编码色值与零内部代号门禁', () => {
  it('8. en / zh-CN / zh-TW 三语完整对齐：zh-TW 零简体字与零未翻译英文残片，en 零中文残留', () => {
    const locales = ['en', 'zh-CN', 'zh-TW'] as const

    for (const state of BUYER_BASKET_FLOW_STATES) {
      const h1ByLocale = new Map<string, string>()

      for (const locale of locales) {
        const copy = getBuyerBasketFlowCopy(locale)
        expect(copy.pageTitle.trim().length).toBeGreaterThan(2)

        let model = createBuyerBasketFlowModel({
          locale,
          items: [
            {
              sku: 'LP-HB-150W',
              name: locale === 'en' ? 'High Bay Light' : locale === 'zh-CN' ? '工矿灯 150W' : '工礦燈 150W',
              specSummary: locale === 'en' ? 'Aluminum housing' : locale === 'zh-CN' ? '压铸铝壳体' : '壓鑄鋁殼體',
              quantity: 10,
            },
          ],
          contactDraft: {
            buyerName: locale === 'en' ? 'Alex Morgan' : '林志遠',
            buyerEmail: 'buyer@company.example',
            projectRequirements: locale === 'en' ? 'Standard export packaging' : locale === 'zh-CN' ? '标准出口包装' : '標準出口包裝',
            consentAccepted: true,
          },
          sourceAttribution: { srcPage: '/products/high-bay', srcSku: 'LP-HB-150W' },
        })

        if (state === 'edit') {
          model = removeBuyerBasketItemWithUndo(
            addBuyerBasketItem(model, {
              sku: 'LP-FL-240W',
              name: locale === 'en' ? 'Floodlight' : locale === 'zh-CN' ? '投光灯' : '投光燈',
              quantity: 5,
            }),
            'LP-FL-240W',
            1_000_000,
          )
        } else if (state === 'review') {
          model = proceedBuyerBasketToReview(model)
        } else if (state === 'saving') {
          model = startBuyerBasketSaving(proceedBuyerBasketToReview(model))
        } else if (state === 'sent') {
          model = completeBuyerBasketSent(startBuyerBasketSaving(proceedBuyerBasketToReview(model)), SAMPLE_UUID_A)
        } else if (state === 'savefailed') {
          model = markBuyerBasketSaveFailed(startBuyerBasketSaving(proceedBuyerBasketToReview(model)))
        }

        const pageOptions: BuyerBasketFlowPageOptions =
          locale === 'en'
            ? BASE_PAGE_OPTIONS
            : locale === 'zh-CN'
              ? {
                  ...BASE_PAGE_OPTIONS,
                  brandName: '明光照明',
                  legalEntityName: '深圳明光光电科技有限公司',
                  companyAddress: '深圳市光谷大道 88 号',
                }
              : {
                  ...BASE_PAGE_OPTIONS,
                  brandName: '明光照明',
                  legalEntityName: '明光光電股份有限公司',
                  companyAddress: '台北市內湖區瑞光路 88 號',
                }

        const page = renderBuyerBasketFlowPage(model, pageOptions)
        expect(page.html).toContain(`<html lang="${locale}" dir="ltr"`)

        const { doc } = mountBasketPageInDom(page.html)
        const h1Text = doc.querySelector('main h1')?.textContent?.trim() ?? ''
        expect(h1Text.length).toBeGreaterThan(1)
        h1ByLocale.set(locale, h1Text)

        const visibleHtml = stripNonVisibleBlocks(page.html)
        const visibleText = visibleHtml.replace(/<[^>]+>/g, ' ')

        if (locale === 'en') {
          expect(visibleText).not.toMatch(/[\u4e00-\u9fff]/)
        }

        if (locale === 'zh-TW') {
          for (const badSimplified of SIMPLIFIED_RESIDUE_IN_ZHTW) {
            expect(visibleText, `zh-TW/${state} leaked Simplified term: ${badSimplified}`).not.toContain(badSimplified)
          }
          // 剥离合法型号代号、回执脱敏短码、测试邮箱与路径后，zh-TW 可见界面严禁残留未翻译英文单词
          const scrubbedTwUiText = visibleText
            .replace(/LP-[A-Z0-9-]+/g, '')
            .replace(/RFQ-[A-F0-9]{4}-[A-F0-9]{4}/g, '')
            .replace(/buyer@company\.example/g, '')
            .replace(/export@lumenpro\.example/g, '')
            .replace(/\/products\/high-bay/g, '')
            .replace(/\b150W\b/g, '')
          expect(scrubbedTwUiText, `zh-TW/${state} leaked untranslated English UI fragment`).not.toMatch(/[A-Za-z]{2,}/)
        }
      }

      expect(h1ByLocale.get('en')).not.toBe(h1ByLocale.get('zh-CN'))
      expect(h1ByLocale.get('zh-TW')).not.toBe(h1ByLocale.get('en'))
      expect(h1ByLocale.get('zh-TW')).not.toBe(h1ByLocale.get('zh-CN'))
    }
  })

  it('9. 键盘可操作无障碍契约：所有非提交按钮显式声明 type="button"，表单控件完整关联 label，实时播报区具备 aria-live', () => {
    let model = createBuyerBasketFlowModel({
      locale: 'en',
      items: SAMPLE_ITEMS.slice(0, 2),
      contactDraft: VALID_CONTACT_DRAFT,
    })
    model = removeBuyerBasketItemWithUndo(model, 'LP-FL-240W', 10_000)
    model = addBuyerBasketItem(model, { sku: 'LP-HB-150W', name: 'High Bay', quantity: 5 })

    const editPage = renderBuyerBasketFlowPage(model, BASE_PAGE_OPTIONS)
    const { doc: editDoc } = mountBasketPageInDom(editPage.html)

    const allEditButtons = [...editDoc.querySelectorAll<HTMLButtonElement>('button')]
    expect(allEditButtons.length).toBeGreaterThanOrEqual(6)
    for (const btn of allEditButtons) {
      const btnType = btn.getAttribute('type')
      expect(btnType === 'button' || btnType === 'submit', `Button missing explicit type: ${btn.outerHTML}`).toBe(true)
      if (btn.getAttribute('data-basket-action') !== 'submit-inquiry') {
        expect(btnType).toBe('button')
      }
    }

    for (const ctrl of [...editDoc.querySelectorAll<HTMLElement>('input:not([type="hidden"]), textarea, select')]) {
      const id = ctrl.getAttribute('id')
      const ariaLabel = ctrl.getAttribute('aria-label')
      const hasForLabel = Boolean(id && editDoc.querySelector(`label[for="${id}"]`))
      expect(hasForLabel || Boolean(ariaLabel), `Form control missing accessible label: ${ctrl.outerHTML}`).toBe(true)
    }

    const liveRegions = [...editDoc.querySelectorAll('[aria-live="polite"][role="status"]')]
    expect(liveRegions.length).toBeGreaterThanOrEqual(1)
  })

  it('10. 36 位 UUID 全量确定性脱敏：回执编号、错误提示、来源归因与壳层文案绝不泄露原始 UUID 或其分段', () => {
    const codeA1 = maskBuyerBasketReceiptCode(SAMPLE_UUID_A)
    const codeA2 = maskBuyerBasketReceiptCode(SAMPLE_UUID_A.toUpperCase())
    const codeB = maskBuyerBasketReceiptCode(SAMPLE_UUID_B)

    expect(codeA1).toBe(codeA2)
    expect(codeA1).toMatch(/^RFQ-[A-F0-9]{4}-[A-F0-9]{4}$/)
    expect(codeA1).not.toBe(codeB)
    for (const seg of SAMPLE_UUID_A.split('-')) {
      expect(codeA1.toLowerCase()).not.toContain(seg.toLowerCase())
    }

    const sentModel = completeBuyerBasketSent(
      startBuyerBasketSaving(
        proceedBuyerBasketToReview(
          createBuyerBasketFlowModel({
            locale: 'en',
            items: SAMPLE_ITEMS.slice(0, 1),
            contactDraft: {
              ...VALID_CONTACT_DRAFT,
              projectRequirements: `Project ref ${SAMPLE_UUID_B}`,
            },
            sourceAttribution: {
              srcPage: '/products/high-bay',
              srcSku: 'LP-HB-150W',
              srcVariant: `Batch ${SAMPLE_UUID_A}`,
            },
            autoPrefillFromSource: false,
          }),
        ),
      ),
      SAMPLE_UUID_A,
    )

    const page = renderBuyerBasketFlowPage(sentModel, {
      ...BASE_PAGE_OPTIONS,
      brandName: `LUMENPRO ${SAMPLE_UUID_B}`,
    })

    expect(page.html).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
    expect(page.html.toLowerCase()).not.toContain('550e8400')
    expect(page.html.toLowerCase()).not.toContain('446655440000')
    expect(page.html.toLowerCase()).not.toContain('f47ac10b')
    expect(page.html.toLowerCase()).not.toContain('0e02b2c3d479')
  })

  it('11. Tokens v2 样式契约：零硬编码十六进制色值与 rgb()/hsl()、>=44px（2.75rem）触控高度、1280/390 双视口零溢出且通过 auditBuyerTemplateHtml', () => {
    const srcCode = readFileSync(resolve(TEST_DIR, '../src/buyer-basket-flow-states.ts'), 'utf8')

    // 源码与 CSS 样式均零硬编码 #hex 色值、零 rgb()/rgba()/hsl()/hsla()、零 100vw
    expect(BUYER_BASKET_FLOW_CSS).toContain('var(--bt-')
    expect(BUYER_BASKET_FLOW_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(BUYER_BASKET_FLOW_CSS).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/i)
    expect(BUYER_BASKET_FLOW_CSS).not.toContain('100vw')
    expect(srcCode).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(srcCode).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/i)

    // 触控目标 >=44px（2.75rem）与 1280px 桌面 / 390px 移动响应式防横向溢出布局契约
    expect(BUYER_BASKET_FLOW_CSS).toMatch(/2\.75rem|44px/)
    expect(BUYER_BASKET_FLOW_CSS).toContain('overflow-wrap: anywhere')
    expect(BUYER_BASKET_FLOW_CSS).toContain('min-inline-size: 0')
    expect(BUYER_BASKET_FLOW_CSS).toContain('80rem')
    expect(BUYER_BASKET_FLOW_CSS).toContain('overscroll-behavior: contain')

    for (const locale of ['en', 'zh-CN', 'zh-TW', 'ar'] as const) {
      const model = createBuyerBasketFlowModel({
        locale,
        items: SAMPLE_ITEMS,
        contactDraft: VALID_CONTACT_DRAFT,
      })
      const page = renderBuyerBasketFlowPage(model, BASE_PAGE_OPTIONS)
      expect(page.dir).toBe(locale === 'ar' ? 'rtl' : 'ltr')
      expect(page.html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(page.html).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/i)
      expect(page.html).toContain('<meta name="robots" content="noindex, nofollow">')

      const audit = auditBuyerTemplateHtml(page.html)
      expect(audit.passed, `${locale} audit failed: ${audit.violations.join('; ')}`).toBe(true)
      expect(audit.thirdPartyScriptCount).toBe(0)
      expect(audit.externalResourceCount).toBe(0)
      expect(audit.hasReducedMotionFallback).toBe(true)
      expect(audit.hasAccessibleLandmarks).toBe(true)
      expect(audit.hasLogicalRtlProperties).toBe(true)
    }
  })

  it('12. 零内部规格或画框代号泄露：输出 HTML 文案与模块源码（含全部注释）均严禁出现内部研发代号', () => {
    const srcCode = readFileSync(resolve(TEST_DIR, '../src/buyer-basket-flow-states.ts'), 'utf8')
    expect(srcCode).not.toMatch(FORBIDDEN_INTERNAL_SPEC_PATTERN)

    for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
      for (const state of BUYER_BASKET_FLOW_STATES) {
        let model = createBuyerBasketFlowModel({
          locale,
          items: SAMPLE_ITEMS.slice(0, 2),
          contactDraft: VALID_CONTACT_DRAFT,
        })
        if (state !== 'edit') {
          model = proceedBuyerBasketToReview(model)
        }
        if (state === 'saving') {
          model = startBuyerBasketSaving(model)
        } else if (state === 'sent') {
          model = completeBuyerBasketSent(startBuyerBasketSaving(model), SAMPLE_UUID_B)
        } else if (state === 'savefailed') {
          model = markBuyerBasketSaveFailed(startBuyerBasketSaving(model))
        }
        const page = renderBuyerBasketFlowPage(model, BASE_PAGE_OPTIONS)
        expect(page.html).not.toMatch(FORBIDDEN_INTERNAL_SPEC_PATTERN)
      }
    }
  })

  it('13. 客户端 DOM 全链路闭环：edit 改数量与拦截 0 -> review 逐行复核 -> saving 失败转 savefailed 保稿 -> 一键重试 201 成功转 sent 脱敏回执', async () => {
    const model = createBuyerBasketFlowModel({
      locale: 'en',
      items: SAMPLE_ITEMS.slice(0, 2),
      contactDraft: VALID_CONTACT_DRAFT,
    })

    let callCount = 0
    const submittedBodies: Record<string, unknown>[] = []
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      callCount += 1
      const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      submittedBodies.push(parsed)
      if (callCount === 1) {
        return new Response(JSON.stringify({ code: 'internal_error', message: 'Upstream database busy' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(
        JSON.stringify({
          inquiryId: SAMPLE_UUID_A,
          deduplicated: false,
          status: 'OPEN',
          intentTier: 'HIGH',
        }),
        {
          status: 201,
          headers: { 'content-type': 'application/json' },
        },
      )
    })

    const page = renderBuyerBasketFlowPage(model, BASE_PAGE_OPTIONS)
    const { doc, runInlineScripts, getApi } = mountBasketPageInDom(page.html, mockFetch)
    runInlineScripts()

    // 在 edit 态将第一行数量尝试填为 0 时被拦截在 edit 态并标 aria-invalid="true"
    const qtyInput = doc.querySelector<HTMLInputElement>('input[data-basket-qty-input="LP-HB-150W"]')
    expect(qtyInput).not.toBeNull()
    if (qtyInput) {
      qtyInput.value = '0'
      qtyInput.dispatchEvent(new Event('input', { bubbles: true }))
    }
    doc.querySelector<HTMLButtonElement>('button[data-basket-action="to-review"]')?.click()
    expect(getApi().getState()).toBe('edit')
    expect(qtyInput?.getAttribute('aria-invalid')).toBe('true')

    // 修正为正整数 22 后进入 review 态
    if (qtyInput) {
      qtyInput.value = '22'
      qtyInput.dispatchEvent(new Event('input', { bubbles: true }))
    }
    doc.querySelector<HTMLButtonElement>('button[data-basket-action="to-review"]')?.click()
    expect(getApi().getState()).toBe('review')
    expect(doc.querySelector('[data-basket-selected-summary="true"]')?.textContent).toContain('2')
    expect(doc.querySelector('tr[data-review-sku="LP-HB-150W"] [data-review-qty]')?.textContent?.trim()).toBe('22')

    // 第一次提交：服务端 503 -> 流转至 savefailed，保留全部产品行与联系草稿
    const form = doc.querySelector<HTMLFormElement>('form[data-buyer-basket-form="true"]')
    form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await vi.waitFor(() => {
      expect(getApi().getState()).toBe('savefailed')
    })
    expect(doc.querySelector('[data-basket-savefailed-alert="true"]')).not.toBeNull()
    expect(doc.querySelectorAll('tr[data-review-sku]')).toHaveLength(2)
    expect(doc.querySelector('[data-basket-contact-review="true"]')?.textContent).toContain('elena.rostova@nordic-grid.example')

    // 点击一键重试：服务端返回 201 + UUID -> 流转至 sent，展示脱敏短码且零原始 UUID
    doc.querySelector<HTMLButtonElement>('button[data-basket-action="retry-submit"]')?.click()
    await vi.waitFor(() => {
      expect(getApi().getState()).toBe('sent')
    })

    expect(submittedBodies).toHaveLength(2)
    expect(submittedBodies[1]?.entryKind).toBe('INQUIRY_CART')
    expect(submittedBodies[1]?.productIds).toEqual(['LP-HB-150W', 'LP-FL-240W'])
    expect(submittedBodies[1]?.requestedQuantity).toBe(37)

    const expectedMasked = maskBuyerBasketReceiptCode(SAMPLE_UUID_A)
    expect(doc.querySelector('[data-basket-receipt-code="true"]')?.textContent?.trim()).toBe(expectedMasked)
    expect(doc.documentElement.innerHTML).not.toContain(SAMPLE_UUID_A)
  })
})
