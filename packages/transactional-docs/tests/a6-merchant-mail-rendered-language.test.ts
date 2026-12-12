import { describe, expect, it } from 'vitest'
import { createTransactionalDocsEngine, type MerchantNotificationTemplateKind } from '../src/index.ts'

const effectiveAtIso = '2030-01-01T00:00:00.000Z'
const fixtures: MerchantNotificationTemplateKind[] = [
  { kind: 'OTP_VERIFICATION', code: 'TEST-OTP', expiresMinutes: 10 },
  { kind: 'PAYOUT_ACCOUNT_COOLDOWN_ALERT', maskedAccount: 'Test ****0000', effectiveAtIso },
  { kind: 'OWNERSHIP_TRANSFER_COOLDOWN_ALERT', targetUserEmail: 'owner@example.test', effectiveAtIso },
  { kind: 'FREE_FALLBACK_INQUIRY_ALERT', buyerName: 'Test buyer', inquirySummary: 'Sample enquiry', walletDepleted: true },
  {
    kind: 'WEEKLY_BUSINESS_DIGEST',
    companyName: 'Example Co',
    digest: {
      tenantId: 'test-tenant',
      totalVisits: 20,
      botFilteredCount: 1,
      totalInquiries: 1,
      socialAttributedVisits: 5,
      socialAttributedInquiries: 0,
      conversionRateBps: 500,
    },
  },
]

const engine = createTransactionalDocsEngine()
function rootLanguage(html: string): string | undefined {
  return /^\s*<\w+\b[^>]*?\slang=["']([^"']+)["']/i.exec(html)?.[1]
}

describe('A6-07 · 商户通知邮件标明实际渲染的语言', () => {
  it.each(fixtures)('$kind: 越南语请求回退到相同的英文邮件，包括 HTML 语言标记', (payload) => {
    const english = engine.renderMerchantNotification('en', payload)
    const fallback = engine.renderMerchantNotification('vi', payload)
    expect(fallback.subject).toBe(english.subject)
    expect(fallback.textBody).toBe(english.textBody)
    expect(rootLanguage(fallback.htmlBody)).toBe('en')
    expect(fallback.htmlBody).toBe(english.htmlBody)
  })

  it.each(fixtures)('$kind: 中英文请求保留各自的语言标记和本地化正文', (payload) => {
    const english = engine.renderMerchantNotification('en', payload)
    const chinese = engine.renderMerchantNotification('zh-CN', payload)
    expect(rootLanguage(english.htmlBody)).toBe('en')
    expect(rootLanguage(chinese.htmlBody)).toBe('zh-CN')
    for (const copy of [english.subject, english.textBody]) {
      expect(copy).toMatch(/[a-z]/i)
      expect(copy).not.toMatch(/\p{Script=Han}/u)
    }
    for (const copy of [chinese.subject, chinese.textBody]) expect(copy).toMatch(/\p{Script=Han}/u)
  })
})
