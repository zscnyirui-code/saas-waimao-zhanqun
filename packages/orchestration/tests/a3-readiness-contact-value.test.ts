import type { FactRecord } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

const now = '2026-11-30T08:00:00.000Z'
const tenant = 'isolated-contact-alpha'
const other = 'isolated-contact-beta'

function harness() {
  const runtime = createPlatformBackendRuntime({ now: () => new Date(now) })
  const readiness = (tenantId = tenant) => runtime.orchestration.checkMinimumReadiness(tenantId)
  const fact = async (attributeKey: string, value: FactRecord['value'], options: { tenantId?: string; draft?: boolean; expiry?: string } = {}) => {
    const tenantId = options.tenantId ?? tenant
    const item = await runtime.catalogFacts.createCandidateFact({
      tenantId,
      actor: { type: 'AI', id: 'intake.extract' },
      sourceKind: 'MERCHANT_INPUT',
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey,
      value,
      riskLevel: 'LOW',
      validUntil: options.expiry ?? null,
    })
    if (!options.draft) {
      await runtime.catalogFacts.confirmFact({
        tenantId,
        actor: { type: 'USER', id: 'test-owner' },
        factId: item.id,
        confirmedAtIso: '2026-11-28T12:00:00.000Z',
      })
    }
  }
  return { readiness, fact }
}

describe('A3-03: a contact is a supplied method, not a contact preference or arbitrary fact', () => {
  it.each(['contact_phone_public', 'contact_email_public', 'contact_opt_in'])('does not count the preference %s', async (key) => {
    const h = harness()
    await h.fact(key, { t: 'boolean', b: true })
    expect(await h.readiness()).toMatchObject({ hasConfirmedContact: false, missingItems: expect.arrayContaining(['CONTACT_INFO']) })
  })

  it.each([
    ['contact_favorite_color', { t: 'text', text: 'blue' }],
    ['contact_email', { t: 'text', text: ' \t\n ' }],
    ['phone', { t: 'boolean', b: false }],
    ['contact_phone', { t: 'number', n: 12345 }],
    ['email', { t: 'list', items: ['office switchboard'] }],
  ] as const)('does not accept unrelated keys or unsuitable values: %s', async (key, value) => {
    const h = harness()
    await h.fact(key, value.t === 'list' ? { t: 'list', items: [...value.items] } : value)
    expect(await h.readiness()).toMatchObject({ hasConfirmedContact: false, missingItems: expect.arrayContaining(['CONTACT_INFO']) })
  })

  it.each(['email', 'phone', 'whatsapp', 'contact_email', 'contact_phone', 'contact_info'])('counts populated %s without testing reachability', async (key) => {
    const h = harness()
    await h.fact(key, { t: 'text', text: ' desk extension for this synthetic fixture ' })
    const result = await h.readiness()
    expect(result).toMatchObject({ hasConfirmedContact: true, ready: false, confirmedCompanyName: null, qualifiedProductCount: 0 })
    expect([...result.missingItems].sort()).toEqual(['AT_LEAST_3_PRODUCTS_WITH_REAL_PHOTO', 'COMPANY_NAME'])
  })

  it('does not borrow another tenant’s contact, a draft, or a contact expiring today', async () => {
    const h = harness()
    const text = { t: 'text', text: 'office@example.test' } as const
    await h.fact('email', text, { tenantId: other })
    await h.fact('phone', text, { draft: true })
    await h.fact('whatsapp', text, { expiry: '2026-11-30' })
    expect((await h.readiness(other)).hasConfirmedContact).toBe(true)
    expect(await h.readiness()).toMatchObject({ hasConfirmedContact: false, missingItems: expect.arrayContaining(['CONTACT_INFO']) })
  })
})
