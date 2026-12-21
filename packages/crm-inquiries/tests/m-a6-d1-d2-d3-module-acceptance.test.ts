// Module Acceptance Lock Suite: M-A6 (13 pts), M-D1 (12 pts), M-D2 (12 pts), M-D3 (11 pts)
// Verifies feature contracts, acceptance bars, cross-tenant isolation, R-032, audit logging, and zh-CN/en localized copy.
import { createAdapterSuite } from '@platform/adapters'
import { type AuditEntry, assertTransition, type FactReader, type FactRecord, inquiryMachine, type TenantContext, type WalletGate } from '@platform/core'
import { describe, expect, it, vi } from 'vitest'
import {
  createCrmInquiriesService,
  createNotificationsAndCrmProHub,
  type InquirySubmissionInput,
  type NotificationChannelKind,
  STANDARD_NOTIFICATION_EVENTS,
} from '../src/index.ts'
import { renderNotificationCopy } from '../src/notification-event-copy.ts'

const TENANT_A = 'accept-tenant-a'
const TENANT_B = 'accept-tenant-b'

const ownerA: TenantContext = {
  tenantId: TENANT_A,
  userId: 'owner-a',
  membershipId: 'mem-owner-a',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T2',
  locale: 'zh-CN',
  timeZone: 'Asia/Shanghai',
  requestId: 'req-accept-owner-a',
  ip: null,
  country: 'CN',
}

const salesA: TenantContext = {
  ...ownerA,
  userId: 'sales-a1',
  membershipId: 'mem-sales-a1',
  role: 'SALES',
  requestId: 'req-accept-sales-a1',
}

const viewerA: TenantContext = {
  ...ownerA,
  userId: 'viewer-a',
  membershipId: 'mem-viewer-a',
  role: 'VIEWER',
  requestId: 'req-accept-viewer-a',
}

const ownerB: TenantContext = {
  ...ownerA,
  tenantId: TENANT_B,
  userId: 'owner-b',
  membershipId: 'mem-owner-b',
  locale: 'en',
  requestId: 'req-accept-owner-b',
}

function createAcceptanceFixture(opts?: {
  availableMicros?: number
  channelSender?: (channel: NotificationChannelKind, recipient: string, payload: string) => Promise<{ readonly ok: boolean }>
}) {
  let nowDate = new Date('2026-12-21T08:00:00Z')
  const auditEvents: AuditEntry[] = []
  const { mail } = createAdapterSuite({ profile: 'local' })
  const sendMailSpy = vi.spyOn(mail, 'sendMail').mockResolvedValue({ sandbox: true, messageId: 'msg-stub', deduplicated: false })

  const factsByTenant = new Map<string, Map<string, FactRecord>>()
  const tenantAFacts = new Map<string, FactRecord>([
    [
      'fact-moq',
      {
        id: 'fact-moq',
        subjectType: 'PRODUCT',
        subjectId: 'SKU-PANEL-60',
        attributeKey: 'moq',
        value: { t: 'number', n: 500, unit: 'pcs' },
        status: 'CONFIRMED',
        riskLevel: 'LOW',
        validUntil: '2027-12-31',
      },
    ],
    [
      'fact-expired',
      {
        id: 'fact-expired',
        subjectType: 'PRODUCT',
        subjectId: 'SKU-PANEL-60',
        attributeKey: 'certification',
        value: { t: 'text', text: 'CE' },
        status: 'CONFIRMED',
        riskLevel: 'HIGH',
        validUntil: '2025-01-01',
      },
    ],
  ])
  factsByTenant.set(TENANT_A, tenantAFacts)
  factsByTenant.set(TENANT_B, new Map())

  const availableMicros = opts?.availableMicros ?? 50_000
  const walletForTenant = (): WalletGate => ({
    available: async () => ({ availableMicros, currency: 'USD' }),
    hold: async ({ estimateMicrosUsd }) => ({ holdId: 'hold-1', amountMicros: estimateMicrosUsd, currency: 'USD' }),
    charge: async () => {},
    release: async () => {},
    settle: async () => {},
  })

  const crm = createCrmInquiriesService({
    mail,
    audit: {
      record: async (event) => {
        auditEvents.push(event)
      },
    },
    walletForTenant,
    factsForTenant: (tenantId): FactReader => ({
      getMany: async (ids) => {
        const tenantMap = factsByTenant.get(tenantId) ?? new Map<string, FactRecord>()
        const out = new Map<string, FactRecord>()
        for (const id of ids) {
          const rec = tenantMap.get(id)
          if (rec) out.set(id, rec)
        }
        return out
      },
      confirmedFor: async (subjectType, subjectId) => {
        const tenantMap = factsByTenant.get(tenantId) ?? new Map<string, FactRecord>()
        return [...tenantMap.values()].filter((f) => f.status === 'CONFIRMED' && f.subjectType === subjectType && f.subjectId === subjectId)
      },
    }),
    now: () => nowDate,
  })

  const hub = createNotificationsAndCrmProHub({
    crm,
    mail,
    audit: {
      record: async (event) => {
        auditEvents.push(event)
      },
    },
    walletForTenant,
    factsForTenant: (tenantId): FactReader => ({
      getMany: async (ids) => {
        const tenantMap = factsByTenant.get(tenantId) ?? new Map<string, FactRecord>()
        const out = new Map<string, FactRecord>()
        for (const id of ids) {
          const rec = tenantMap.get(id)
          if (rec) out.set(id, rec)
        }
        return out
      },
      confirmedFor: async (subjectType, subjectId) => {
        const tenantMap = factsByTenant.get(tenantId) ?? new Map<string, FactRecord>()
        return [...tenantMap.values()].filter((f) => f.status === 'CONFIRMED' && f.subjectType === subjectType && f.subjectId === subjectId)
      },
    }),
    channelSender: opts?.channelSender,
    now: () => nowDate,
  })

  return {
    crm,
    hub,
    auditEvents,
    sendMailSpy,
    advanceMs: (ms: number) => {
      nowDate = new Date(nowDate.getTime() + ms)
    },
  }
}

function validInquiry(overrides: Partial<InquirySubmissionInput> = {}): InquirySubmissionInput {
  return {
    tenantId: TENANT_A,
    idempotencyKey: 'inq-valid-1',
    entryKind: 'QUOTE_FORM',
    buyerName: 'Hans Mueller',
    buyerEmail: 'hans@acme-lighting.de',
    buyerPhone: '+491701234567',
    companyName: 'Acme Lighting GmbH',
    message: 'We need FOB quote and datasheet for 500 pcs LED panel lights.',
    productIds: ['SKU-PANEL-60'],
    requestedQuantity: 500,
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '198.51.100.42',
    resolvedCountryCode: 'DE',
    utmSource: 'google',
    landingPath: '/products/panel-60?ref=ad#quote',
    ...overrides,
  }
}

describe('M-A6: Notification Center (A6-01..A6-11, A6-13, A6-14)', () => {
  it('registers all 14 standard events and provides zh-CN / en copy for every event', () => {
    const { hub } = createAcceptanceFixture()
    const catalog = hub.listRegisteredEventCatalog()
    expect(catalog).toHaveLength(14)
    expect(catalog.map((c) => c.code)).toEqual([...STANDARD_NOTIFICATION_EVENTS])

    for (const code of STANDARD_NOTIFICATION_EVENTS) {
      const zh = renderNotificationCopy(code, 'zh-CN', { safeSubject: 'LED 500' })
      const en = renderNotificationCopy(code, 'en', { safeSubject: 'LED 500' })
      expect(zh.title.length).toBeGreaterThan(0)
      expect(zh.summary.length).toBeGreaterThan(0)
      expect(en.title.length).toBeGreaterThan(0)
      expect(en.summary.length).toBeGreaterThan(0)
      expect(zh.title).not.toBe(en.title)
    }
  })

  it('supports DND by user timezone, security bypass, fallback chain, PII redaction, and cross-tenant inbox isolation', async () => {
    const { hub, auditEvents } = createAcceptanceFixture({
      channelSender: async (channel) => ({ ok: channel === 'EMAIL' || channel === 'IN_APP' }),
    })

    // Asia/Shanghai is UTC+8 -> 08:00Z is 16:00 local (inside 15:00-18:00 DND)
    hub.setMemberNotificationPreference({
      tenantId: TENANT_A,
      userId: 'owner-a',
      locale: 'zh-CN',
      timeZone: 'Asia/Shanghai',
      preferredChannels: ['WEB_PUSH', 'EMAIL'],
      dndStartHourLocal: 15,
      dndEndHourLocal: 18,
    })

    const deferred = await hub.dispatchNotification({
      tenantId: TENANT_A,
      recipientUserId: 'owner-a',
      recipientEmail: 'owner@tenant-a.test',
      eventCode: 'QUOTE_BUYER_VIEWED',
      rawBuyerEmail: 'secret@buyer.example',
      rawBuyerMessage: 'Call me at +491701234567',
    })
    expect(deferred.status).toBe('DEFERRED_DND')
    expect(deferred.bypassedDndForSecurity).toBe(false)
    expect(deferred.redactedSummary).not.toContain('secret@buyer.example')

    const sec = await hub.dispatchNotification({
      tenantId: TENANT_A,
      recipientUserId: 'owner-a',
      recipientEmail: 'owner@tenant-a.test',
      eventCode: 'SECURITY_NEW_DEVICE_LOGIN',
      rawSubjectName: 'Chrome on macOS',
    })
    expect(sec.bypassedDndForSecurity).toBe(true)
    expect(sec.status).toBe('FALLBACK_DELIVERED')
    expect(sec.deliveredChannel).toBe('EMAIL')

    // In-app delivery & cross-tenant inbox isolation
    hub.setMemberNotificationPreference({
      tenantId: TENANT_A,
      userId: 'sales-a1',
      locale: 'en',
      timeZone: 'UTC',
      preferredChannels: ['IN_APP'],
    })
    await hub.dispatchNotification({
      tenantId: TENANT_A,
      recipientUserId: 'sales-a1',
      recipientEmail: 'sales@tenant-a.test',
      eventCode: 'QUOTE_BUYER_VIEWED',
      rawSubjectName: 'v12',
    })
    expect(hub.listInAppInbox(TENANT_A, 'sales-a1')).toHaveLength(1)
    expect(hub.listInAppInbox(TENANT_B, 'sales-a1')).toHaveLength(0)
    expect(hub.listInAppInbox(TENANT_B, 'owner-a')).toHaveLength(0)

    // One-time signed quick action link (15 min TTL, single-use)
    const grant = hub.createOneTimeQuickActionLink({
      tenantId: TENANT_A,
      userId: 'owner-a',
      actionKind: 'VIEW_INQUIRY',
      targetId: 'inq-123',
    })
    const consumed = hub.consumeOneTimeQuickActionLink(grant.token)
    expect(consumed.tenantId).toBe(TENANT_A)
    expect(consumed.targetId).toBe('inq-123')
    expect(() => hub.consumeOneTimeQuickActionLink(grant.token)).toThrow()

    await hub.eraseBuyerPersonalDataCascade(ownerA, { buyerEmail: 'secret@buyer.example', stepUpVerified: true })
    expect(auditEvents.some((e) => e.action === 'privacy.buyer_pii_erased')).toBe(true)
  })
})

describe('M-D1: Inquiry Intake (D1-01..D1-12)', () => {
  it('accepts valid inquiry with idempotency, hides synthetic probe, quarantines spam without storing IP, and records audit log', async () => {
    const { crm, auditEvents, sendMailSpy } = createAcceptanceFixture()

    const first = await crm.submitInquiry(validInquiry())
    expect(first.created).toBe(true)
    expect(first.inquiry.intentTier).toBe('HIGH_INTENT')
    expect(first.inquiry.inferredCompanyDomain).toBe('acme-lighting.de')
    expect(first.inquiry.buyerCountry).toBe('DE')
    expect(first.inquiry.utmSource).toBe('google')
    expect(first.inquiry.landingPath).toBe('/products/panel-60')
    expect(JSON.stringify(first.inquiry)).not.toContain('198.51.100.42')
    expect(sendMailSpy).toHaveBeenCalledTimes(1)

    // Idempotent replay
    const replay = await crm.submitInquiry(validInquiry({ utmSource: 'other' }))
    expect(replay.deduplicated).toBe(true)
    expect(replay.inquiry.id).toBe(first.inquiry.id)
    expect(replay.inquiry.utmSource).toBe('google')

    // Spam quarantine
    const spam = await crm.submitInquiry(
      validInquiry({
        idempotencyKey: 'inq-spam-1',
        buyerEmail: 'bot@mailinator.com',
        honeypotValue: 'http://spam.example',
        message: 'buy cheap traffic https://a.com https://b.com https://c.com',
      }),
    )
    expect(spam.inquiry.quarantinedAsSpam).toBe(true)
    expect(spam.inquiry.status).toBe('SPAM')
    expect(spam.merchantNotified).toBe(false)

    // Daily synthetic probe hidden from merchant inbox
    const probe = await crm.submitInquiry(
      validInquiry({
        idempotencyKey: 'inq-probe-1',
        buyerEmail: 'probe@platform.example',
        syntheticProbe: true,
      }),
    )
    expect(probe.inquiry.syntheticProbe).toBe(true)

    const visible = crm.listMerchantInquiries(ownerA)
    expect(visible.map((i) => i.id)).toEqual([first.inquiry.id])
    expect(crm.listMerchantInquiries(ownerB)).toHaveLength(0)

    expect(auditEvents.some((e) => e.action === 'inquiry.submitted')).toBe(true)
    expect(auditEvents.some((e) => e.action === 'inquiry.quarantined_spam')).toBe(true)
  })
})

describe('M-D2: Inquiry Inbox (D2-01..D2-12 & R-032)', () => {
  it('enforces R-032 (system can only mark NEW as SPAM), SALES own-only, VIEWER redaction, SLA overdue, retention purge, and step-up CSV export', async () => {
    const { crm, hub, auditEvents, advanceMs } = createAcceptanceFixture()
    crm.setAssignmentPolicy(TENANT_A, {
      mode: 'BY_COUNTRY_OR_PRODUCT',
      salesMemberIds: ['sales-a1', 'sales-a2'],
      countryMap: { DE: 'sales-a1', US: 'sales-a2' },
    })

    const de = await crm.submitInquiry(validInquiry({ idempotencyKey: 'd2-de', buyerEmail: 'de@acme.de', resolvedCountryCode: 'DE' }))
    const us = await crm.submitInquiry(validInquiry({ idempotencyKey: 'd2-us', buyerEmail: 'us@acme.us', resolvedCountryCode: 'US' }))
    const spam = await crm.submitInquiry(
      validInquiry({ idempotencyKey: 'd2-spam', buyerEmail: 'x@mailinator.com', honeypotValue: 'gotcha', resolvedCountryCode: 'FR' }),
    )

    // SALES own-only
    expect(crm.listMerchantInquiries(salesA, { salesOwnOnly: true }).map((i) => i.id)).toEqual([de.inquiry.id])

    // VIEWER contact PII redaction
    const viewerRows = crm.listMerchantInquiries(viewerA)
    expect(viewerRows.every((r) => r.buyerEmail === '***@***.***' && r.buyerPhone === '***-****-****')).toBe(true)
    expect(JSON.stringify(viewerRows)).not.toContain('de@acme.de')

    // R-032 state machine: system can mark NEW -> SPAM, but NOT QUOTED -> SPAM; human can mark QUOTED -> SPAM
    expect(() => assertTransition(inquiryMachine, 'NEW', 'SPAM', 'system')).not.toThrow()
    expect(() => assertTransition(inquiryMachine, 'QUOTED', 'SPAM', 'system')).toThrow()
    expect(() => assertTransition(inquiryMachine, 'QUOTED', 'SPAM', 'human')).not.toThrow()

    // Status flow + SLA overdue check
    advanceMs(3 * 60 * 60 * 1000)
    expect(crm.findOverdueUnrespondedInquiries(TENANT_A, 120).map((i) => i.id)).toEqual([de.inquiry.id, us.inquiry.id])

    const inProg = await crm.transitionInquiryStatus(ownerA, de.inquiry.id, 'IN_PROGRESS')
    expect(inProg.status).toBe('IN_PROGRESS')
    expect(inProg.firstRespondedAtIso).not.toBeNull()
    expect(crm.findOverdueUnrespondedInquiries(TENANT_A, 120).map((i) => i.id)).toEqual([us.inquiry.id])

    // Internal collaboration notes & @mentions
    const note = await hub.addInquiryInternalNote(ownerA, {
      inquiryId: de.inquiry.id,
      body: 'Please follow up with @sales-a1 on sample schedule.',
    })
    expect(note.mentionedUserIds).toEqual(['sales-a1'])
    expect(() => hub.listInquiryInternalNotes(ownerB, de.inquiry.id)).toThrow()

    // Step-up CSV export + audit log
    await expect(crm.exportInquiriesCsv(ownerA, { stepUpVerified: false })).rejects.toThrow()
    const csv = await crm.exportInquiriesCsv(ownerA, { stepUpVerified: true })
    expect(csv).toContain('de@acme.de')
    expect(csv).not.toContain('x@mailinator.com')
    expect(auditEvents.some((e) => e.action === 'inquiry.export_csv')).toBe(true)

    // 30-day spam retention purge
    expect(spam.inquiry.status).toBe('SPAM')
    advanceMs(31 * 24 * 60 * 60 * 1000)
    const purged = crm.purgeExpiredInquiries(TENANT_A, 12)
    expect(purged.deletedSpam).toBe(1)
    expect(purged.deletedExpiredNormal).toBe(0)
  })
})

describe('M-D3: Reply Assistant & Mail Channel (D3-01..D3-11)', () => {
  it('enforces fact-bound replies, rejects expired facts, keeps L1 human confirmation, filters unverified attachments, and builds follow-up drafts', async () => {
    const { crm, hub, auditEvents, advanceMs } = createAcceptanceFixture()
    const sub = await crm.submitInquiry(validInquiry({ idempotencyKey: 'd3-inq-1' }))

    // Reject expired/unconfirmed facts
    await expect(
      crm.draftFactBoundReply(ownerA, {
        inquiryId: sub.inquiry.id,
        referencedFactIds: ['fact-expired'],
        templateBody: 'Hello, here are our certifications.',
      }),
    ).rejects.toThrow()

    // Accept confirmed fact and mark unconfirmed commercial terms as pending
    const draft = await crm.draftFactBoundReply(ownerA, {
      inquiryId: sub.inquiry.id,
      referencedFactIds: ['fact-moq'],
      templateBody: 'Thank you for asking about price and delivery time.',
    })
    expect(draft.draftText).toContain('500')
    expect(auditEvents.some((e) => e.action === 'inquiry.reply_drafted')).toBe(true)

    // Bilingual reply with verified attachment filtering (L1 locked, never auto-sent)
    const bilingual = await hub.draftBilingualReplyWithAttachments(ownerA, {
      inquiryId: sub.inquiry.id,
      targetLocale: 'de',
      referencedFactIds: ['fact-moq'],
      requestedAttachments: [
        { id: 'att-ok', kind: 'DATASHEET', label: 'Panel-60-Spec.pdf', verified: true },
        { id: 'att-unverified', kind: 'CERTIFICATE', label: 'Draft-Cert.pdf', verified: false },
      ],
    })
    expect(bilingual.autonomyLockedAtL1).toBe(true)
    expect(bilingual.autoSent).toBe(false)
    expect(bilingual.attachedVerifiedItems.map((a) => a.id)).toEqual(['att-ok'])
    expect(bilingual.merchantChineseReference.length).toBeGreaterThan(0)

    // Cross-tenant isolation on reply drafting
    await expect(
      crm.draftFactBoundReply(ownerB, {
        inquiryId: sub.inquiry.id,
        referencedFactIds: [],
        templateBody: 'Cross-tenant attempt',
      }),
    ).rejects.toThrow()

    // Day 3 / 7 / 14 follow-up drafts
    const sentAtIso = '2026-12-21T08:00:00Z'
    advanceMs(14 * 24 * 60 * 60 * 1000)
    const followUps = hub.generateUnviewedQuoteFollowUpDrafts({
      tenantId: TENANT_A,
      quotes: [{ quoteId: 'q-14d', inquiryId: sub.inquiry.id, sentAtIso, buyerViewedAtIso: null, buyerRepliedAtIso: null }],
    })
    expect(followUps).toHaveLength(1)
    expect(followUps[0]?.stage).toBe('DAY_14_FOLLOWUP')
  })
})
