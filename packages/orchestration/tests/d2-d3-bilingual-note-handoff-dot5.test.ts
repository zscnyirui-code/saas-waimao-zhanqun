// D2-06/07 → D3-01/06. Exercise the public collaboration hub with the runtime's own CRM store
// and fact reader. This is an in-process handoff, not a web template picker or a saved DB draft.
import { createNotificationsAndCrmProHub } from '@platform/crm-inquiries'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('a German follow-up updates the shared conversation, not its internal note or first-response clock', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const offline = vi.fn((): never => {
    throw new Error('Unexpected network, model or delivery call')
  })
  vi.stubGlobal('fetch', offline)
  const received = Date.parse('2031-02-03T08:00:00Z')
  let time = received
  const now = () => new Date(time)
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, crmInquiries: crm, catalogFacts, growthOps, adapters, wallet } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  vi.spyOn(runtime.modelGateway, 'invoke').mockImplementation(offline)
  const hub = createNotificationsAndCrmProHub({
    crm,
    now,
    mail: adapters.mail,
    audit: growthOps.auditLedger,
    factsForTenant: (id) => catalogFacts.readerForTenant(id),
    walletForTenant: (id) => wallet.gateForTenant(id),
    channelSender: offline,
    outboundWebhookSender: offline,
    resolveWebhookHostIps: offline,
  })

  const ip = '192.0.2.51'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@handoff.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'fixture-owner',
    tenantName: 'Fixture Lighting',
    tenantSlug: 'handoff-fixture',
    idempotencyKey: 'fixture-register',
    ip,
  })
  const tenantId = tenant.id
  const context = (userId: string) => tenancy.switchTenantContext({ targetTenantId: tenantId, userId, requestId: 'handoff-' + userId })
  const merchant = context(owner.userId)
  const email = 'sales@handoff.example'
  const invite = await tenancy.inviteMember(merchant, { email, role: 'SALES' })
  await tenancy.acceptInvite({ inviteId: invite.id, userId: 'fixture-sales', email })
  const sales = context('fixture-sales')
  expect(sales.role).toBe('SALES')
  crm.setAssignmentPolicy(tenantId, { mode: 'ROUND_ROBIN', salesMemberIds: [sales.userId] })

  const product = catalogFacts.upsertProduct({ tenantId, modelCode: 'Desk Spot', categoryCode: 'lighting', variants: [] })
  const actor = { type: 'USER', id: merchant.userId } as const
  const proposed = await catalogFacts.createCandidateFact({
    tenantId,
    actor,
    subjectType: 'PRODUCT',
    subjectId: product.id,
    attributeKey: 'input_voltage',
    value: { t: 'number', n: 24, unit: 'V' },
    sourceKind: 'MERCHANT_INPUT',
  })
  const { confirmed } = await catalogFacts.confirmFact({ tenantId, actor, factId: proposed.id, confirmedAtIso: now().toISOString() })
  expect(confirmed).toMatchObject({ status: 'CONFIRMED', subjectId: product.id, confirmedByUserId: owner.userId })

  // The normal buyer receipt is suppressed by the local mailbox, independently of the reply assistant.
  const buyerEmail = 'buyer@purchasing.example'
  await adapters.mail.addSuppression(tenantId, buyerEmail)
  const submit = (idempotencyKey: string, message: string) =>
    crm.submitInquiry({
      tenantId,
      idempotencyKey,
      message,
      entryKind: 'CONTACT_FORM',
      buyerName: 'Alex',
      buyerEmail,
      productIds: [product.id],
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.57',
      resolvedCountryCode: 'DE',
    })
  const first = 'Hello, please quote 100 units of Desk Spot.'
  const more = 'Guten Tag, wir benötigen zusätzlich 250 Stück für Berlin. Bitte bestätigen Sie die Spannung.'
  const { inquiry } = await submit('first', first)
  const inquiryId = inquiry.id
  expect(inquiry).toMatchObject({ status: 'NEW', assignedToUserId: sales.userId, firstRespondedAtIso: null })
  const summary = () => hub.summarizeAndDetectInquiryLanguage(sales, inquiryId)
  expect(summary()).toMatchObject({ detectedLocale: 'en', mentionedQuantities: ['100 units'] })

  time += 60_000
  const internal = '内部样品库位蓝七'
  const followUpDueAtIso = '2031-02-04T09:00:00.000Z'
  const body = '@' + sales.userId + ' 请核对输入电压，' + internal + '。'
  const note = await hub.addInquiryInternalNote(merchant, { inquiryId, body, followUpDueAtIso })
  expect(note).toMatchObject({ inquiryId, body, authorUserId: merchant.userId, mentionedUserIds: [sales.userId], followUpDueAtIso })
  expect(summary().detectedLocale).toBe('en')

  time += 60_000
  const supplement = await submit('additional', more)
  expect(supplement.deduplicated).toBe(false)
  expect(supplement.inquiry.id).toBe(inquiryId)
  const send = vi.spyOn(adapters.mail, 'sendMail')
  const replay = await submit('additional', more)
  expect(replay.deduplicated).toBe(true)
  expect(replay.inquiry).toStrictEqual(supplement.inquiry)
  const inbox = () => crm.listMerchantInquiries(sales, { salesOwnOnly: true })
  expect(inbox()).toMatchObject([
    {
      id: inquiryId,
      assignedToUserId: sales.userId,
      contactId: inquiry.contactId,
      mergedSubmissionCount: 2,
      productIds: [product.id],
      message: first + '\n\n---\n' + more,
      firstRespondedAtIso: null,
      status: 'NEW',
    },
  ])
  expect(hub.listInquiryInternalNotes(sales, inquiryId)).toStrictEqual([note])
  expect(summary()).toMatchObject({ detectedLocale: 'de', mentionedQuantities: ['100 units', '250 Stück'] })

  const draft = await hub.draftBilingualReplyWithAttachments(sales, { inquiryId, referencedFactIds: [confirmed.id] })
  expect(draft).toMatchObject({ buyerLocale: 'de', autonomyLockedAtL1: true, autoSent: false })
  expect(draft.buyerDraftText).toContain('Guten Tag Alex,')
  expect(draft.buyerDraftText).toContain('vielen Dank für Ihre Anfrage')
  expect(draft.buyerDraftText).toContain('- input_voltage: 24 V')
  expect(draft.merchantChineseReference).toContain('中文核对译文')
  expect(draft.merchantChineseReference).toContain('- input_voltage：24 V')
  for (const text of [draft.buyerDraftText, draft.merchantChineseReference]) {
    for (const privateDetail of [internal, sales.userId, followUpDueAtIso]) expect(text).not.toContain(privateDetail)
  }
  const events = growthOps.auditLedger.queryForTenant(tenantId).filter((event) => event.targetType === 'inquiry')
  expect(events).toMatchObject([
    { action: 'inquiry.submitted', targetId: inquiryId, actorKind: 'BUYER' },
    { action: 'inquiry.internal_note_added', targetId: inquiryId, actorId: owner.userId, safeMetadata: { noteId: note.id, mentionedUserIds: [sales.userId] } },
    {
      action: 'inquiry.bilingual_reply_drafted',
      targetId: inquiryId,
      actorId: sales.userId,
      safeMetadata: { buyerLocale: 'de', referencedFactIds: [confirmed.id] },
    },
  ])
  expect(growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  time = received + 120 * 60_000
  expect(inbox()).toStrictEqual([supplement.inquiry])
  expect(crm.findOverdueUnrespondedInquiries(tenantId)).toStrictEqual([supplement.inquiry])
  expect(hub.listInquiryInternalNotes(sales, inquiryId)).toStrictEqual([note])
  expect(send.mock.calls.length).toBe(0)
  expect(adapters.mail.listInboxForTenant(tenantId).length).toBe(0)
  expect(offline.mock.calls.length).toBe(0)
})
