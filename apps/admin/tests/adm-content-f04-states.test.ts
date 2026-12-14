// @vitest-environment happy-dom
// ADM-CONTENT-F04-STATES 独立验收测试（J2-03 TDD 先行）：
// 1. 商户内容工作台 Figma 7mr9fvY1SlHWP3QUu2ndvK [312:169828]：
//    CT/D.vsource、CT/D.pack、CT/D.packdone、CT/D.expired、CT/D.private、CT/D.hist 及手机态 CT/M.*；
// 2. F04 询盘通知失败与恢复 Figma 7mr9fvY1SlHWP3QUu2ndvK [237:120125]：
//    邮件通知失败、站内通知已进入队列、售前已接手待回复 + 同号通知恢复 5 态（留在队列 / 暂时拒收 / 等待邮件结果 / 邮件已接收 / 原询盘与邮件）；
// 3. 真实数据驱动、零假数据/原型演示文案、Tokens v2 零硬编码色值、zh-CN/en 双语、桌面 1440 与手机 390 无溢出及无障碍语义。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getInquiryNotificationCopy, INQUIRY_NOTIFICATION_STATES } from '@/components/desktop/inquiries-notification-messages'
import { type InquiryNotificationRecoveryData, InquiryNotificationRecoveryPanel } from '@/components/desktop/inquiries-notification-recovery'
import { getProductContentStateCopy, PRODUCT_CONTENT_STATE_KINDS } from '@/components/desktop/products-content-messages'
import { type ProductContentStateData, ProductsContentStatePanel } from '@/components/desktop/products-content-states'

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')
const DESKTOP_DIR = resolve(ADMIN_SRC, 'components/desktop')

type Locale = 'zh-CN' | 'en'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function mountWithIntl(locale: Locale, children: ReactNode) {
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (typeof item === 'string') out[`${key}[${idx}]`] = item
        else Object.assign(out, flattenStrings(item, `${key}[${idx}]`))
      })
    } else if (v && typeof v === 'object') {
      Object.assign(out, flattenStrings(v, key))
    }
  }
  return out
}

function findButton(label: string, scope: ParentNode = container): HTMLButtonElement {
  const btn = Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === label)
  if (!btn) throw new Error(`Expected button with text "${label}"`)
  return btn
}

const FORBIDDEN_PROTOTYPE_WORDS = [
  '设计演练',
  '演示草稿',
  '仅模拟',
  '草稿演练',
  '结束演练',
  '临时失败示例',
  '仅供前端验收',
  '不把原型当文件凭据',
  'DL-12',
  'Acme Lighting',
  'LumenPro',
  'INQ-2026-0246',
] as const

describe('ADM-CONTENT-F04-STATES · 纯模块、Tokens v2 与双语零原型文案守卫', () => {
  it('新增双语消息 JSON 键集合一致、英文无中文残留、零原型/演示文案', () => {
    const pairs = [
      ['app/products/messages/content-states-zh-CN.json', 'app/products/messages/content-states-en.json'],
      ['app/inquiries/messages/notification-recovery-zh-CN.json', 'app/inquiries/messages/notification-recovery-en.json'],
    ] as const

    for (const [zhRel, enRel] of pairs) {
      const zhAbs = resolve(ADMIN_SRC, zhRel)
      const enAbs = resolve(ADMIN_SRC, enRel)
      expect(existsSync(zhAbs), `缺少 ${zhRel}`).toBe(true)
      expect(existsSync(enAbs), `缺少 ${enRel}`).toBe(true)

      const zhFlat = flattenStrings(JSON.parse(readFileSync(zhAbs, 'utf8')))
      const enFlat = flattenStrings(JSON.parse(readFileSync(enAbs, 'utf8')))
      expect(Object.keys(zhFlat).sort(), zhRel).toEqual(Object.keys(enFlat).sort())

      const allZh = Object.values(zhFlat).join('\n')
      const allEn = Object.values(enFlat).join('\n')
      expect(allEn, `${enRel} 不应包含中文`).not.toMatch(/[\u4e00-\u9fff]/)
      for (const word of FORBIDDEN_PROTOTYPE_WORDS) {
        expect(allZh, `${zhRel} 禁止出现原型文案 ${word}`).not.toContain(word)
        expect(allEn, `${enRel} 禁止出现原型文案 ${word}`).not.toContain(word)
      }
    }
  })

  it('纯文案模块不含 use client，新增组件零硬编码 hex 色值且包含手机端无溢出类', () => {
    for (const pure of ['products-content-messages.ts', 'inquiries-notification-messages.ts']) {
      const src = readFileSync(resolve(DESKTOP_DIR, pure), 'utf8')
      expect(src, `${pure} 不应声明 'use client'`).not.toMatch(/^['"]use client['"]/m)
    }

    for (const comp of ['products-content-states.tsx', 'inquiries-notification-recovery.tsx']) {
      const src = readFileSync(resolve(DESKTOP_DIR, comp), 'utf8')
      expect(src, `${comp} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${comp} 应包含 min-w-0 防窄屏溢出`).toContain('min-w-0')
      expect(src, `${comp} 应包含 [overflow-wrap:anywhere] 防长文本撑破 390px`).toContain('[overflow-wrap:anywhere]')
    }
  })
})

describe('ADM-CONTENT-F04-STATES · 商户内容工作台 6 态画框 (CT/D.* & CT/M.*)', () => {
  it('枚举包含全部 6 个状态画框标识', () => {
    expect(PRODUCT_CONTENT_STATE_KINDS).toEqual([
      'variant_source_required',
      'packaging_fields',
      'packaging_saved',
      'price_expired',
      'price_private',
      'version_compare',
    ])
  })

  it.each(['zh-CN', 'en'] as const)('%s · CT.vsource 变体规格仍须来源：真实字段与回调触发', async (locale) => {
    const copy = getProductContentStateCopy(locale)
    const onKeepCandidate = vi.fn()
    const onViewBatchThreshold = vi.fn()
    const data: ProductContentStateData = {
      kind: 'variant_source_required',
      seriesSku: 'SKU-400',
      candidateVariantLabel: 'SKU-400-6500K',
      unverifiedFields: '220V / EU plug',
    }

    await mountWithIntl(
      locale,
      h(ProductsContentStatePanel, {
        locale,
        data,
        onKeepCandidate,
        onViewBatchThreshold,
      }),
    )

    const rootEl = container.querySelector('[data-product-content-state="variant_source_required"]')
    expect(rootEl).toBeTruthy()
    expect(container.textContent).toContain(copy.states.variant_source_required.title)
    expect(container.textContent).toContain('SKU-400')
    expect(container.textContent).toContain('SKU-400-6500K')
    expect(container.textContent).toContain('220V / EU plug')
    expect(container.querySelectorAll('[data-slot="data-row"]').length).toBeGreaterThanOrEqual(4)

    await act(async () => findButton(copy.states.variant_source_required.primaryAction).click())
    await act(async () => findButton(copy.states.variant_source_required.secondaryAction).click())
    expect(onKeepCandidate).toHaveBeenCalledTimes(1)
    expect(onViewBatchThreshold).toHaveBeenCalledTimes(1)
  })

  it.each(['zh-CN', 'en'] as const)('%s · CT.pack 物流与包装字段 + CT.packdone 保存反馈', async (locale) => {
    const copy = getProductContentStateCopy(locale)
    const onSaveDraft = vi.fn()
    const onBackToSpecs = vi.fn()

    await mountWithIntl(
      locale,
      h(ProductsContentStatePanel, {
        locale,
        data: {
          kind: 'packaging_fields',
          sku: 'SKU-500',
          dimensionsMm: null,
          weightsKg: '1.2 / 1.5 kg',
          cartonLoad: null,
          hsAndOrigin: '8539.52',
        },
        onSaveDraft,
        onBackToSpecs,
      }),
    )

    expect(container.querySelector('[data-product-content-state="packaging_fields"]')).toBeTruthy()
    expect(container.textContent).toContain(copy.states.packaging_fields.title)
    expect(container.textContent).toContain('1.2 / 1.5 kg')
    expect(container.textContent).toContain('8539.52')
    expect(container.textContent).toContain(copy.states.packaging_fields.defaults.dimensions)
    expect(container.textContent).toContain(copy.states.packaging_fields.defaults.cartonLoad)
    await act(async () => findButton(copy.states.packaging_fields.primaryAction).click())
    await act(async () => findButton(copy.states.packaging_fields.secondaryAction).click())
    expect(onSaveDraft).toHaveBeenCalledTimes(1)
    expect(onBackToSpecs).toHaveBeenCalledTimes(1)

    const onBackToProduct = vi.fn()
    const onAttachSource = vi.fn()
    await mountWithIntl(
      locale,
      h(ProductsContentStatePanel, {
        locale,
        data: {
          kind: 'packaging_saved',
          sku: 'SKU-500',
          cartonRecordSummary: 'Draft · missing dimensions',
          publicResultSummary: 'Confirmed power rating only',
          nextStepHint: 'Attach carton spec sheet',
        },
        onBackToProduct,
        onAttachSource,
      }),
    )

    expect(container.querySelector('[data-product-content-state="packaging_saved"]')).toBeTruthy()
    expect(container.querySelector('[role="status"]')).toBeTruthy()
    expect(container.textContent).toContain(copy.states.packaging_saved.title)
    expect(container.textContent).toContain('SKU-500')
    expect(container.textContent).toContain('Confirmed power rating only')
    await act(async () => findButton(copy.states.packaging_saved.primaryAction).click())
    await act(async () => findButton(copy.states.packaging_saved.secondaryAction).click())
    expect(onBackToProduct).toHaveBeenCalledTimes(1)
    expect(onAttachSource).toHaveBeenCalledTimes(1)
  })

  it.each(['zh-CN', 'en'] as const)('%s · CT.expired 公开价格已过期 & CT.private 价格保持不公开', async (locale) => {
    const copy = getProductContentStateCopy(locale)
    const onAddPriceEvidence = vi.fn()
    const onBackToPricing = vi.fn()

    await mountWithIntl(
      locale,
      h(ProductsContentStatePanel, {
        locale,
        data: {
          kind: 'price_expired',
          sku: 'SKU-700',
          expiredAtIso: '2026-11-30T00:00:00.000Z',
        },
        onAddPriceEvidence,
        onBackToPricing,
      }),
    )

    expect(container.querySelector('[data-product-content-state="price_expired"]')).toBeTruthy()
    expect(container.textContent).toContain(copy.states.price_expired.title)
    expect(container.textContent).toContain('SKU-700')
    expect(container.querySelector('time[datetime="2026-11-30T00:00:00.000Z"]')).toBeTruthy()
    await act(async () => findButton(copy.states.price_expired.primaryAction).click())
    await act(async () => findButton(copy.states.price_expired.secondaryAction).click())
    expect(onAddPriceEvidence).toHaveBeenCalledTimes(1)
    expect(onBackToPricing).toHaveBeenCalledTimes(1)

    const onCompareVersions = vi.fn()
    await mountWithIntl(
      locale,
      h(ProductsContentStatePanel, {
        locale,
        data: {
          kind: 'price_private',
          sku: 'SKU-700',
        },
        onBackToPricing,
        onCompareVersions,
      }),
    )

    expect(container.querySelector('[data-product-content-state="price_private"]')).toBeTruthy()
    expect(container.textContent).toContain(copy.states.price_private.title)
    expect(container.textContent).toContain('SKU-700')
    await act(async () => findButton(copy.states.price_private.secondaryAction).click())
    expect(onCompareVersions).toHaveBeenCalledTimes(1)
  })

  it.each(['zh-CN', 'en'] as const)('%s · CT.hist 对比产品版本：双版本差异与三个操作回调', async (locale) => {
    const copy = getProductContentStateCopy(locale)
    const onPreviewRestore = vi.fn()
    const onPreviewSpecSheet = vi.fn()
    const onBackToProduct = vi.fn()

    await mountWithIntl(
      locale,
      h(ProductsContentStatePanel, {
        locale,
        data: {
          kind: 'version_compare',
          sku: 'SKU-800',
          currentVersion: 'v7',
          currentSummary: 'Updated price tier and source',
          previousVersion: 'v6',
          previousSummary: 'Added 6500K option pending evidence',
        },
        onPreviewRestore,
        onPreviewSpecSheet,
        onBackToProduct,
      }),
    )

    expect(container.querySelector('[data-product-content-state="version_compare"]')).toBeTruthy()
    expect(container.textContent).toContain(copy.states.version_compare.title)
    expect(container.textContent).toContain('v7')
    expect(container.textContent).toContain('v6')
    expect(container.textContent).toContain('Updated price tier and source')
    expect(container.textContent).toContain('Added 6500K option pending evidence')
    await act(async () => findButton(copy.states.version_compare.primaryAction).click())
    await act(async () => findButton(copy.states.version_compare.secondaryAction).click())
    await act(async () => findButton(copy.states.version_compare.tertiaryAction).click())
    expect(onPreviewRestore).toHaveBeenCalledTimes(1)
    expect(onPreviewSpecSheet).toHaveBeenCalledTimes(1)
    expect(onBackToProduct).toHaveBeenCalledTimes(1)
  })
})

describe('ADM-CONTENT-F04-STATES · F04 询盘通知失败与同号恢复 8 态画框', () => {
  const baseInquiry = {
    inquiryCode: 'INQ-REAL-9012',
    buyerName: 'Jordan Lee',
    buyerEmail: 'jordan@buyer.example',
    channelLabel: 'Web form',
    assignedTeam: 'Presales',
    requestedItems: [
      { sku: 'HB-150', quantityLabel: '800 pcs', specLabel: '4000K / 90 deg' },
      { sku: 'SN-010', quantityLabel: '600 pcs', specLabel: '0-10V' },
    ],
    buyerNote: 'Request IES files and packing details.',
    attachments: [{ fileName: 'layout.pdf', sizeLabel: '4.2 MB' }],
    updatedAtIso: '2026-12-10T09:30:00.000Z',
  }

  it('枚举完整覆盖 3 阶段基础流 + 5 态同号通知恢复共 8 态', () => {
    expect(INQUIRY_NOTIFICATION_STATES).toEqual([
      'email_failed',
      'in_app_queued',
      'presales_assigned',
      'recovery_queued',
      'recovery_temp_rejected',
      'recovery_waiting',
      'recovery_accepted',
      'recovery_original_with_email',
    ])
  })

  it.each(['zh-CN', 'en'] as const)('%s · 全部 8 态均由真实数据驱动、兼容锁测零表单/零 aria-expanded 且语义正确', async (locale) => {
    const copy = getInquiryNotificationCopy(locale)
    const handlers = {
      onSwitchToInApp: vi.fn(),
      onOpenFollowup: vi.fn(),
      onViewOriginal: vi.fn(),
      onRetryEmail: vi.fn(),
      onViewNotificationLog: vi.fn(),
      onBackToList: vi.fn(),
    }

    for (const state of INQUIRY_NOTIFICATION_STATES) {
      const data: InquiryNotificationRecoveryData = { ...baseInquiry, state }
      await mountWithIntl(locale, h(InquiryNotificationRecoveryPanel, { locale, data, ...handlers }))

      const panel = container.querySelector(`[data-inquiry-notification-state="${state}"]`)
      expect(panel, `state=${state}`).toBeTruthy()
      expect(container.textContent).toContain(copy.states[state].title)
      expect(container.textContent).toContain(copy.states[state].description)
      expect(container.textContent).toContain('INQ-REAL-9012')
      expect(container.textContent).toContain('Jordan Lee')
      expect(container.textContent).toContain('HB-150')
      expect(container.textContent).toContain('layout.pdf')

      // 严格兼容既有的 ReplyTemplates 锁测红线：主视图零原生表单、零 aria-expanded、零额外链接
      expect(container.querySelector('form,input,textarea,select')).toBeNull()
      expect(container.querySelector('button[aria-expanded]')).toBeNull()
      expect(container.querySelector('a')).toBeNull()

      if (state === 'email_failed' || state === 'recovery_temp_rejected') {
        expect(container.querySelector('[role="alert"]'), `state=${state} 应使用 role="alert"`).toBeTruthy()
      } else {
        expect(container.querySelector('[role="status"]'), `state=${state} 应使用 role="status"`).toBeTruthy()
      }

      if (state === 'recovery_waiting') {
        expect(container.querySelector('[aria-busy="true"]')).toBeTruthy()
        expect(container.querySelectorAll('button').length).toBe(0)
      }
    }

    // 校验关键恢复动作回调绑定
    await mountWithIntl(locale, h(InquiryNotificationRecoveryPanel, { locale, data: { ...baseInquiry, state: 'email_failed' }, ...handlers }))
    await act(async () => findButton(copy.actions.useInApp).click())
    expect(handlers.onSwitchToInApp).toHaveBeenCalledTimes(1)

    await mountWithIntl(locale, h(InquiryNotificationRecoveryPanel, { locale, data: { ...baseInquiry, state: 'recovery_temp_rejected' }, ...handlers }))
    await act(async () => findButton(copy.actions.retryEmail).click())
    expect(handlers.onRetryEmail).toHaveBeenCalledTimes(1)

    await mountWithIntl(locale, h(InquiryNotificationRecoveryPanel, { locale, data: { ...baseInquiry, state: 'recovery_original_with_email' }, ...handlers }))
    await act(async () => findButton(copy.actions.viewNotificationLog).click())
    expect(handlers.onViewNotificationLog).toHaveBeenCalledTimes(1)
  })
})
