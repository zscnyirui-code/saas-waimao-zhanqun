// D3-01/02/06. Only explicit English terms in the existing template → in-process draft RPC.
// B2 facts are created through the local ledger; unit_price is this synthetic merchant's own attribute.
import type { FactValue } from '@platform/core'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPlatformApiServer } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const now = '2026-12-14T08:00:00Z'
const product = 'fixture-reading-lamp'
const terms = 'The unit price is USD 18, lead time is 12 days and the product has CE certification.'
const pending = 'The unit price is [PRICE], lead time is [LEAD_TIME] and the product has [CERTIFICATION] certification.'
const question = 'Do you need CE certification? Would delivery in 12 days work for you? Is USD 18 your target unit price?'
const wrap = (line: string) => `Thank you for the sketch.\n${line}\nPlease check the mounting diagram on page 3.`

async function fixture() {
  vi.stubEnv('APP_PROFILE', 'local')
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Offline fixture'))
  const runtime = createPlatformBackendRuntime({ now: () => new Date(now) })
  const { adapters, tenancy, crmInquiries, catalogFacts, growthOps } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const model = vi.spyOn(runtime.modelGateway, 'invoke').mockRejectedValue(new Error('No model'))
  const userId = 'fixture-owner'
  const ip = '192.0.2.90'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@pending.example', ip })
  const { tenant } = await tenancy.registerWithOtp({
    userId,
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    tenantName: 'Fixture Lamps',
    tenantSlug: 'fixture-lamp-terms',
    idempotencyKey: 'register-lamp-terms',
  })
  const tenantId = tenant.id
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'fixture-request' })
  const buyerEmail = 'reader@fixture.example'
  await adapters.mail.addSuppression(tenantId, buyerEmail)
  const { inquiry } = await crmInquiries.submitInquiry({
    tenantId,
    idempotencyKey: 'sample-reading-lamp',
    entryKind: 'QUOTE_FORM',
    buyerName: 'Sample Reader',
    buyerEmail,
    message: 'Please quote the reading lamp and confirm the lead time.',
    productIds: [product],
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '198.51.100.9',
    resolvedCountryCode: 'SE',
  })
  const inbox = () => crmInquiries.listMerchantInquiries(ctx)
  expect(inbox()).toMatchObject([{ id: inquiry.id, firstRespondedAtIso: null, productIds: [product] }])
  const actor = { type: 'USER', id: userId } as const
  async function fact(attributeKey: string, value: FactValue, state: 'current' | 'draft' | 'expired' = 'current') {
    const item = await catalogFacts.createCandidateFact({
      tenantId,
      actor,
      sourceKind: 'MERCHANT_INPUT',
      subjectType: 'PRODUCT',
      subjectId: product,
      attributeKey,
      value,
      validUntil: state === 'expired' ? '2026-12-14' : null,
    })
    if (state !== 'draft') {
      const { confirmed } = await catalogFacts.confirmFact({
        tenantId,
        actor,
        factId: item.id,
        confirmedAtIso: '2026-12-13T08:00:00Z',
        evidence: { evidenceFileId: 'fixture-technical-file', certNumberMatched: true, holderMatched: true, modelMatched: true, expiryMatched: true },
      })
      expect(confirmed.status).toBe('CONFIRMED')
    }
    return item.id
  }
  const sessions = new Map([['owner', { tenantId, userId }]])
  const api = createPlatformApiServer({ runtime, resolveAdminSession: (session) => sessions.get(session) ?? null })
  async function viewer() {
    const email = 'observer@pending.example'
    const invite = await tenancy.inviteMember(ctx, { email, role: 'VIEWER' })
    await tenancy.acceptInvite({ inviteId: invite.id, email, userId: 'fixture-viewer' })
    sessions.set('observer', { tenantId, userId: 'fixture-viewer' })
  }

  async function draft(templateBody: string, referencedFactIds: string[], session = 'owner') {
    const mail = vi.spyOn(adapters.mail, 'sendMail').mockRejectedValue(new Error('No draft delivery'))
    const before = inbox()
    const audits = () => growthOps.auditLedger.queryForTenant(tenantId).filter((e) => e.action === 'inquiry.reply_drafted')
    const start = audits().length
    const response = await api.handleAdminFetch(
      new Request('https://admin.example.test/api/rpc/inquiries.draftReply', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify({ inquiryId: inquiry.id, templateBody, referencedFactIds }),
      }),
    )
    const result = { status: response.status, body: await response.json() }
    for (const call of [mail, model, network]) expect(call).not.toHaveBeenCalled()
    expect(inbox()).toStrictEqual(before)
    const added = audits().slice(start)
    if (response.ok) {
      expect(added).toMatchObject([{ targetId: inquiry.id, targetType: 'inquiry', actorKind: 'USER', actorId: userId, safeMetadata: { referencedFactIds } }])
    } else {
      expect(added).toEqual([])
    }
    return result
  }
  return { fact, draft, viewer }
}

function expected(body: string, lines: string[] = []) {
  const facts = lines.length ? ['', 'Verified product & company facts:', ...lines] : []
  const draftText = ['Dear Sample Reader,', '', body, ...facts, '', 'Best regards,', 'Sales Team'].join('\n')
  return { status: 200, body: { ok: true, data: { draftText } } }
}

describe('D3 draft terms are supported one value at a time', () => {
  it('preserves real questions, a declined commitment, page references and thanks without any citation', async () => {
    const { draft } = await fixture()
    const body = wrap(question + '\nWe do not guarantee delivery in 12 days.')
    expect(await draft(body, [])).toStrictEqual(expected(body))
  })

  it('keeps a fully supported sentence and its separate verified facts in citation order', async () => {
    const { draft, fact } = await fixture()
    const ids = [
      await fact('certifications', { t: 'list', items: ['CE'] }),
      await fact('unit_price', { t: 'number', n: 18, unit: 'USD' }),
      await fact('lead_time_days', { t: 'number', n: 12, unit: 'days' }),
    ]
    expect(await draft(wrap(terms), ids)).toStrictEqual(expected(wrap(terms), ['- certifications: CE', '- unit_price: 18 USD', '- lead_time_days: 12 days']))
  })

  it('marks only affirmative terms, not a question with the same figures or unrelated text', async () => {
    const { draft } = await fixture()
    expect(await draft(wrap(question + '\n' + terms), [])).toStrictEqual(expected(wrap(question + '\n' + pending)))
  })

  it('does not use a confirmed 18 W lamp rating as approval of the quote', async () => {
    const { draft, fact } = await fixture()
    const id = await fact('wattage', { t: 'number', n: 18, unit: 'W' })
    expect(await draft(wrap(terms), [id])).toStrictEqual(expected(wrap(pending), ['- wattage: 18 W']))
  })

  it('does not confuse same-unit shipping cost, return period or target compliance with quoted terms', async () => {
    const { draft, fact } = await fixture()
    const ids = [
      await fact('shipping_cost', { t: 'number', n: 18, unit: 'USD' }),
      await fact('return_window', { t: 'number', n: 12, unit: 'days' }),
      await fact('target_certification', { t: 'text', text: 'CE' }),
    ]
    expect(await draft(terms, ids)).toStrictEqual(expected(pending, ['- shipping_cost: 18 USD', '- return_window: 12 days', '- target_certification: CE']))
  })

  it('retains the supported lead time only, not another price or a different certification', async () => {
    const { draft, fact } = await fixture()
    const ids = [
      await fact('unit_price', { t: 'number', n: 28, unit: 'USD' }),
      await fact('lead_time_days', { t: 'number', n: 12, unit: 'days' }),
      await fact('certifications', { t: 'list', items: ['UKCA'] }),
    ]
    expect(await draft(terms, ids)).toStrictEqual(
      expected('The unit price is [PRICE], lead time is 12 days and the product has [CERTIFICATION] certification.', [
        '- unit_price: 28 USD',
        '- lead_time_days: 12 days',
        '- certifications: UKCA',
      ]),
    )
  })

  it('does not substitute currencies or convert weeks to days by matching numerals alone', async () => {
    const { draft, fact } = await fixture()
    const ids = [
      await fact('unit_price', { t: 'number', n: 18, unit: 'EUR' }),
      await fact('lead_time_days', { t: 'number', n: 12, unit: 'weeks' }),
      await fact('certifications', { t: 'list', items: ['CE'] }),
    ]
    expect(await draft(terms, ids)).toStrictEqual(
      expected('The unit price is [PRICE], lead time is [LEAD_TIME] and the product has CE certification.', [
        '- unit_price: 18 EUR',
        '- lead_time_days: 12 weeks',
        '- certifications: CE',
      ]),
    )
  })

  it('does not promise fewer delivery days or use an unreferenced certificate', async () => {
    const { draft, fact } = await fixture()
    const ids = [await fact('unit_price', { t: 'number', n: 18, unit: 'USD' }), await fact('lead_time_days', { t: 'number', n: 21, unit: 'days' })]
    await fact('certifications', { t: 'list', items: ['CE'] })
    expect(await draft(terms, ids)).toStrictEqual(
      expected('The unit price is USD 18, lead time is [LEAD_TIME] and the product has [CERTIFICATION] certification.', [
        '- unit_price: 18 USD',
        '- lead_time_days: 21 days',
      ]),
    )
  })

  it.each(['draft', 'expired'] as const)('still rejects a %s reference instead of silently redacting it', async (state) => {
    const { draft, fact } = await fixture()
    const id = await fact('lead_time_days', { t: 'number', n: 12, unit: 'days' }, state)
    expect(await draft(terms, [id])).toMatchObject({ status: 422, body: { ok: false, error: { code: 'fact_unconfirmed' } } })
  })

  it('keeps drafting unavailable to a view-only member', async () => {
    const { draft, viewer } = await fixture()
    await viewer()
    expect(await draft(terms, [], 'observer')).toMatchObject({ status: 403, body: { ok: false, error: { code: 'forbidden' } } })
  })
})
