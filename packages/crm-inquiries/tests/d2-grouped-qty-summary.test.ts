// D2-02 (D2-GROUPED-QTY-SUMMARY):
// CRM Hub summarizeAndDetectInquiryLanguage 保留带分组符的完整数词与原单位（德语点号、西语点号、窄空格 U+202F、英文逗号与无分组对照），
// 禁止只截取尾数；不覆盖明填 requestedQuantity、不猜地区格式或换算、不改原文与未首响状态，并保留 #921 明填优先于裸数字、顺序去重及单品路径。
import { createAdapterSuite } from '@platform/adapters'
import type { TenantContext } from '@platform/core'
import { describe, expect, it, vi } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'

const TENANT_ID = 'tenant-grouped-qty'
const PRODUCT_ID = 'HB-200W-PRO'

const SALES_CTX: TenantContext = {
  tenantId: TENANT_ID,
  userId: 'sales-rep-1',
  membershipId: 'mem-sales-1',
  role: 'SALES',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'req-d2-grouped-qty',
  ip: null,
  country: 'DE',
}

function createHarness() {
  const { mail } = createAdapterSuite({ profile: 'local' })
  vi.spyOn(mail, 'sendMail').mockResolvedValue({ sandbox: true, messageId: 'sandbox-msg', deduplicated: false })
  const offline = vi.fn((): never => {
    throw new Error('No external network, channel, webhook, or wallet mutation in summary test')
  })
  const audit = { record: vi.fn(async () => {}) }

  const crm = createCrmInquiriesService({
    mail,
    now: () => new Date('2026-12-14T08:00:00.000Z'),
    audit,
    factsForTenant: offline,
    walletForTenant: () => ({
      available: async () => ({ availableMicros: 0, currency: 'USD' }),
      hold: offline,
      charge: offline,
      release: offline,
      settle: offline,
    }),
  })
  crm.setAssignmentPolicy(TENANT_ID, { mode: 'ROUND_ROBIN', salesMemberIds: [SALES_CTX.userId] })

  const hub = createNotificationsAndCrmProHub({
    crm,
    mail,
    now: () => new Date('2026-12-14T08:05:00.000Z'),
    audit,
    factsForTenant: offline,
    walletForTenant: offline,
    channelSender: offline,
    outboundWebhookSender: offline,
    resolveWebhookHostIps: offline,
  })

  return { crm, hub, offline }
}

describe('D2-GROUPED-QTY-SUMMARY 询盘摘要保留带分组符的完整数量与原单位', () => {
  it.each([
    {
      key: 'de-dot-1200',
      message: 'Guten Tag, wir benötigen ein Angebot für 1.200 Stück Hallenstrahler inklusive Lieferzeit.',
      structuredQty: 1200,
      expectedLocale: 'de',
      expectedQuantities: ['1.200 Stück'],
    },
    {
      key: 'de-dot-2000',
      message: 'Guten Tag, bitte senden Sie uns ein Angebot über 2.000 Stück für unser Lager in München.',
      structuredQty: 2000,
      expectedLocale: 'de',
      expectedQuantities: ['2.000 Stück'],
    },
    {
      key: 'es-dot-12500',
      message: 'Hola, necesitamos cotización por 12.500 unidades con envío FOB.',
      structuredQty: 12500,
      expectedLocale: 'es',
      expectedQuantities: ['12.500 unidades'],
    },
    {
      key: 'en-nnbsp-1200',
      message: 'Hello, please send an FOB quotation for 1\u202F200 pcs of the industrial luminaire.',
      structuredQty: 1200,
      expectedLocale: 'en',
      expectedQuantities: ['1\u202F200 pcs'],
    },
    {
      key: 'en-comma-1200',
      message: 'Hello, please quote 1,200 pcs for Q1 delivery.',
      structuredQty: 1200,
      expectedLocale: 'en',
      expectedQuantities: ['1,200 pcs'],
    },
    {
      key: 'en-plain-2000',
      message: 'Hello, please quote 2000 units for warehouse retrofit.',
      structuredQty: 2000,
      expectedLocale: 'en',
      expectedQuantities: ['2000 units'],
    },
    {
      key: 'es-million-grouped',
      message: 'Hola, buscamos proveedor para 1.250.000 unidades anuales.',
      structuredQty: 1250000,
      expectedLocale: 'es',
      expectedQuantities: ['1.250.000 unidades'],
    },
    {
      key: 'de-plain-control',
      message: 'Guten Tag, wir benötigen 500 Stück für ein Projekt.',
      structuredQty: 500,
      expectedLocale: 'de',
      expectedQuantities: ['500 Stück'],
    },
  ])(
    '$key: 保留完整分组数词与原单位（绝不只取尾数），且不覆盖明填数量、原文与未首响状态',
    async ({ key, message, structuredQty, expectedLocale, expectedQuantities }) => {
      const { crm, hub, offline } = createHarness()

      const submitted = await crm.submitInquiry({
        tenantId: TENANT_ID,
        idempotencyKey: `idem-${key}`,
        entryKind: 'QUOTE_FORM',
        buyerName: 'Buyer Rep',
        buyerEmail: `${key}@industrial-buyer.example.test`,
        message,
        productIds: [PRODUCT_ID],
        requestedQuantity: structuredQty,
        turnstileVerified: true,
        hasValidMxRecord: true,
        sourceIpForRateLimit: '198.51.100.77',
        resolvedCountryCode: 'DE',
      })

      const beforeList = crm.listMerchantInquiries(SALES_CTX, { salesOwnOnly: true })
      expect(beforeList).toHaveLength(1)
      expect(beforeList[0]).toMatchObject({
        id: submitted.inquiry.id,
        intentTier: 'HIGH_INTENT',
        productIds: [PRODUCT_ID],
        requestedQuantity: structuredQty,
        message,
        firstRespondedAtIso: null,
      })

      const summary = hub.summarizeAndDetectInquiryLanguage(SALES_CTX, submitted.inquiry.id)
      expect(summary.detectedLocale).toBe(expectedLocale)
      expect(summary.mentionedQuantities).toStrictEqual(expectedQuantities)

      // 摘要前后询盘原记录、明填结构化数量与未首响时间戳完全不变
      const afterList = crm.listMerchantInquiries(SALES_CTX, { salesOwnOnly: true })
      expect(afterList).toStrictEqual(beforeList)
      expect(offline).not.toHaveBeenCalled()
    },
  )

  it('保留 #921 既有契约：同句多组带单位数量按出现顺序去重，无单位单品回退至明填结构化数量而非裸数字', async () => {
    const { crm, hub } = createHarness()

    const dedupSub = await crm.submitInquiry({
      tenantId: TENANT_ID,
      idempotencyKey: 'idem-grouped-dedup',
      entryKind: 'QUOTE_FORM',
      buyerName: 'Klaus',
      buyerEmail: 'klaus@buyer.example.test',
      message: 'Guten Tag, wir benötigen 1.200 Stück sofort, 1\u202F500 sets im Mai und nochmals 1.200 Stück im Herbst 2026.',
      productIds: [PRODUCT_ID],
      requestedQuantity: 900,
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.78',
      resolvedCountryCode: 'DE',
    })
    expect(hub.summarizeAndDetectInquiryLanguage(SALES_CTX, dedupSub.inquiry.id).mentionedQuantities).toStrictEqual(['1.200 Stück', '1\u202F500 sets'])

    const fallbackSub = await crm.submitInquiry({
      tenantId: TENANT_ID,
      idempotencyKey: 'idem-structured-fallback',
      entryKind: 'QUOTE_FORM',
      buyerName: 'Elena',
      buyerEmail: 'elena@buyer.example.test',
      message: 'Please quote the 24 W luminaire from the 2026 lighting catalog.',
      productIds: [PRODUCT_ID],
      requestedQuantity: 1200,
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.79',
      resolvedCountryCode: 'DE',
    })
    expect(hub.summarizeAndDetectInquiryLanguage(SALES_CTX, fallbackSub.inquiry.id).mentionedQuantities).toStrictEqual(['1200'])

    const multiProductSub = await crm.submitInquiry({
      tenantId: TENANT_ID,
      idempotencyKey: 'idem-multi-product-bare-fallback',
      entryKind: 'QUOTE_FORM',
      buyerName: 'Marco',
      buyerEmail: 'marco@buyer.example.test',
      message: 'Please quote the 24 W luminaire from the 2026 lighting catalog.',
      productIds: [PRODUCT_ID, 'BRACKET-2'],
      requestedQuantity: 1200,
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.80',
      resolvedCountryCode: 'DE',
    })
    expect(hub.summarizeAndDetectInquiryLanguage(SALES_CTX, multiProductSub.inquiry.id).mentionedQuantities).toStrictEqual(['24', '2026'])
  })
})
