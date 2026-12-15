// D3-01/06/08: seed an existing synthetic record, then call the real bilingual draft hub.
// No form, network, model, notification or public submission is needed for these copy checks.
import { createAdapterSuite } from '@platform/adapters'
import { type AuditEntry, type FactRecord, formatFactValue, type SiteLocale, type TenantContext } from '@platform/core'
import { afterEach, expect, it, vi } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'
import { getRegisteredCrmServiceStore } from '../src/store.ts'

const member: TenantContext = {
  tenantId: 'demo-traditional',
  userId: 'demo-author',
  membershipId: 'demo-member',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T1',
  locale: 'zh-CN',
  timeZone: 'UTC',
  requestId: 'draft-traditional',
  ip: null,
  country: null,
}

const fact: FactRecord = {
  id: 'power',
  subjectType: 'PRODUCT',
  subjectId: 'lamp',
  attributeKey: 'power',
  value: { t: 'number', n: 1234.567, unit: 'W' },
  status: 'CONFIRMED',
  riskLevel: 'LOW',
  validUntil: null,
}
const sheet = { id: 'datasheet', kind: 'DATASHEET', label: '确认版-💡-PDF.pdf' } as const
const pending = { id: 'review', kind: 'CERTIFICATE', label: 'not-reviewed.pdf', verified: false } as const
const twMessage = '請提供產品資料，謝謝。'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function draft(message: string, targetLocale?: SiteLocale, includeSheet = true) {
  const offline = vi.fn((): never => {
    throw new Error('Draft only')
  })
  vi.stubGlobal('fetch', offline)
  const { mail } = createAdapterSuite({ profile: 'local' })
  expect(mail.sandbox).toBe(true)
  vi.spyOn(mail, 'sendMail').mockImplementation(offline)
  const record = vi.fn(async (_entry: AuditEntry) => {})
  const deps = {
    mail,
    audit: { record },
    walletForTenant: offline,
    factsForTenant: (tenant: string) => ({
      getMany: async (ids: readonly string[]) => new Map(tenant === member.tenantId && ids.includes(fact.id) ? [[fact.id, fact]] : []),
      confirmedFor: offline,
    }),
    now: () => new Date('2030-04-10T00:00:00Z'),
  }
  const crm = createCrmInquiriesService(deps)
  const store = getRegisteredCrmServiceStore(crm)
  if (!store) throw new Error('CRM test store missing')
  const inquiryId = 'saved-demo'
  store.inquiriesById.set(inquiryId, {
    id: inquiryId,
    tenantId: member.tenantId,
    contactId: 'demo',
    status: 'NEW',
    intentTier: 'NORMAL',
    intentReasons: [],
    spamScore: 0,
    quarantinedAsSpam: false,
    syntheticProbe: false,
    assignedToUserId: member.userId,
    buyerName: 'Alex',
    buyerEmail: 'reader@draft.example',
    buyerPhone: null,
    inferredCompanyDomain: null,
    buyerCountry: null,
    message,
    mergedSubmissionCount: 1,
    productIds: ['lamp'],
    sourceSocialPostId: null,
    createdAtIso: deps.now().toISOString(),
    firstRespondedAtIso: null,
  })
  const hub = createNotificationsAndCrmProHub({ ...deps, crm, channelSender: offline, outboundWebhookSender: offline, resolveWebhookHostIps: offline })
  const result = await hub.draftBilingualReplyWithAttachments(member, {
    inquiryId,
    targetLocale,
    referencedFactIds: [fact.id],
    requestedAttachments: includeSheet ? [{ ...sheet, verified: true }, pending] : [pending],
  })
  expect(offline).not.toHaveBeenCalled()
  expect(result).toMatchObject({ autonomyLockedAtL1: true, autoSent: false })
  expect(result.attachedVerifiedItems).toEqual(includeSheet ? [sheet] : [])
  expect(record).toHaveBeenCalledTimes(1)
  expect(record.mock.calls[0]?.[0]).toMatchObject({
    action: 'inquiry.bilingual_reply_drafted',
    targetId: inquiryId,
    metadata: { buyerLocale: result.buyerLocale, referencedFactIds: [fact.id], attachedVerifiedIds: includeSheet ? [sheet.id] : [] },
  })
  expect(store.inquiriesById.get(inquiryId)?.firstRespondedAtIso).toBeNull()
  expect(result.buyerDraftText).toContain('- power: ' + formatFactValue(fact.value, result.buyerLocale))
  expect(result.merchantChineseReference).toContain('感谢您的询盘')
  expect(result.merchantChineseReference).toContain('- power：' + formatFactValue(fact.value, 'zh-CN'))
  for (const text of [result.buyerDraftText, result.merchantChineseReference]) {
    expect(text.includes(sheet.label)).toBe(includeSheet)
    expect(text).not.toContain(pending.label)
  }
  return result
}

it.each([
  { message: twMessage, targetLocale: undefined },
  { message: 'Please share the product details.', targetLocale: 'zh-TW' as const },
])('writes the selected Traditional Chinese opening and closing: $message', async ({ message, targetLocale }) => {
  const result = await draft(message, targetLocale)
  expect(result.buyerLocale).toBe('zh-TW')
  expect(result.buyerDraftText).toContain('您好 Alex')
  expect(result.buyerDraftText).toContain('感謝')
  expect(result.buyerDraftText).toContain('產品')
  expect(result.buyerDraftText).toContain('確認')
  expect(result.buyerDraftText.replace(sheet.label, '')).not.toMatch(/感谢|询盘|核实|产品|资质|确认/)
})

it('labels the verified attachment in Chinese without converting its stored filename', async () => {
  const { buyerDraftText } = await draft(twMessage)
  expect(buyerDraftText).toContain('附件：' + sheet.label)
  expect(buyerDraftText).not.toContain('Attachments:')
})

it('omits the attachment line if nothing is verified', async () => {
  const { buyerDraftText, buyerLocale } = await draft(twMessage, 'zh-TW', false)
  expect(buyerLocale).toBe('zh-TW')
  expect(buyerDraftText).not.toMatch(/附件|Attachments/)
})

it('keeps the explicit Simplified Chinese output for the same question', async () => {
  const { buyerDraftText, buyerLocale } = await draft(twMessage, 'zh-CN')
  expect(buyerLocale).toBe('zh-CN')
  expect(buyerDraftText).toBe(
    '您好 Alex：\n\n感谢您的询盘，以下为我们已核实的产品与资质信息：\n- power: ' +
      formatFactValue(fact.value, 'zh-CN') +
      '\nAttachments: ' +
      sheet.label +
      '\n\n期待您的进一步确认。',
  )
})

it('keeps English fallback, fact formatting and existing attachment line', async () => {
  const { buyerDraftText, buyerLocale } = await draft('I would like the specifications.')
  expect(buyerLocale).toBe('en')
  expect(buyerDraftText).toBe(
    'Dear Alex,\n\nThank you for your inquiry. Please find our verified product and compliance details below:\n- power: ' +
      formatFactValue(fact.value, 'en') +
      '\nAttachments: ' +
      sheet.label +
      '\n\nBest regards,\nSales Team',
  )
})
