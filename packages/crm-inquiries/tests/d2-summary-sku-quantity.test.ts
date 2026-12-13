// D2-02/07. Summary of already-stored samples only; never submit an inquiry or contact a buyer.
import type { TenantContext } from '@platform/core'
import { expect, it, vi } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'
import { getRegisteredCrmServiceStore, type MutableInquiry } from '../src/store.ts'

const sales: TenantContext = {
  tenantId: 'sample-shop',
  userId: 'sample-sales',
  membershipId: 'sample-member',
  role: 'SALES',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'summary-read',
  ip: null,
  country: null,
}
const catalog = 'Please quote the 18 W lamp from the 2026 catalog. The desk model is also 18 W.'

function snapshot(fields: Partial<MutableInquiry>) {
  const offline = vi.fn((): never => {
    throw new Error('Summary reads only local inquiry data')
  })
  const audit = { record: vi.fn(async () => {}) }
  const deps = { audit, walletForTenant: offline, factsForTenant: offline }
  const crm = createCrmInquiriesService({
    ...deps,
    get mail(): never {
      return offline()
    },
  })
  const store = getRegisteredCrmServiceStore(crm)
  if (!store) throw new Error('No local store')
  const row: MutableInquiry = {
    id: 'sample-inquiry',
    tenantId: sales.tenantId,
    contactId: 'sample-contact',
    status: 'NEW',
    intentTier: 'NORMAL',
    intentReasons: [],
    spamScore: 0,
    quarantinedAsSpam: false,
    syntheticProbe: false,
    assignedToUserId: sales.userId,
    buyerName: 'Sample Buyer',
    buyerEmail: 'sample@buyer.example',
    buyerPhone: null,
    inferredCompanyDomain: null,
    buyerCountry: null,
    productIds: ['lamp'],
    mergedSubmissionCount: 1,
    message: catalog,
    sourceSocialPostId: null,
    createdAtIso: '2026-12-14T09:00:00Z',
    firstRespondedAtIso: null,
    ...fields,
  }
  store.inquiriesById.set(row.id, row)
  const before = structuredClone(store.inquiriesById)
  const hub = createNotificationsAndCrmProHub({
    ...deps,
    crm,
    get mail(): never {
      return offline()
    },
    channelSender: offline,
    outboundWebhookSender: offline,
    resolveWebhookHostIps: offline,
  })
  return (ctx = sales) => {
    try {
      return hub.summarizeAndDetectInquiryLanguage(ctx, row.id)
    } finally {
      expect(store.inquiriesById).toStrictEqual(before)
      expect(audit.record).not.toHaveBeenCalled()
      expect(offline).not.toHaveBeenCalled()
    }
  }
}

it.each([
  { message: catalog, requestedQuantity: 84, locale: 'en', expected: '84' },
  { message: 'Hola, necesitamos una cotización para la lámpara.', requestedQuantity: 3, locale: 'es', expected: '3' },
  { message: 'Bitte ein Angebot für das Modell von 2026.', requestedQuantity: 0.75, locale: 'de', expected: '0.75' },
])('prefers the stored $expected without inventing a unit ($locale)', ({ message, requestedQuantity, locale, expected }) => {
  const original = snapshot({ message })()
  expect(original.detectedLocale).toBe(locale)
  expect(original.coreRequirements).toContain('Products requested: lamp')
  expect(original.suggestedClarifyingQuestions.length).toBeGreaterThan(0)
  const read = snapshot({ message, requestedQuantity })
  expect(read()).toStrictEqual({ ...original, mentionedQuantities: [expected] })
})

it('keeps recognized units in order without duplicates, even when the stored value differs', () => {
  const read = snapshot({ message: 'Hola, necesitamos 75 unidades, 12 sets y 75 unidades del catálogo 2026.', requestedQuantity: 84 })
  expect(read()).toMatchObject({ detectedLocale: 'es', mentionedQuantities: ['75 unidades', '12 sets'] })
})

it.each([
  { name: 'multiple products', productIds: ['lamp', 'bracket'], mergedSubmissionCount: 1 },
  { name: 'no product', productIds: [], mergedSubmissionCount: 1 },
  { name: 'merged single-product history', productIds: ['lamp'], mergedSubmissionCount: 2 },
])('retains the original bare-number fallback for $name', ({ productIds, mergedSubmissionCount }) => {
  const read = snapshot({ productIds, mergedSubmissionCount, requestedQuantity: 84 })
  expect(read().mentionedQuantities).toStrictEqual(['18', '2026'])
})

it.each([0, -2, Number.NaN, Number.POSITIVE_INFINITY])('ignores a non-positive or non-finite stored value: %s', (requestedQuantity) => {
  expect(snapshot({ requestedQuantity })().mentionedQuantities).toStrictEqual(['18', '2026'])
})

it('keeps the no-value fallback, existing read permission and first reply timestamp', () => {
  const read = snapshot({ firstRespondedAtIso: '2026-12-14T10:00:00Z' })
  expect(read({ ...sales, role: 'VIEWER' }).mentionedQuantities).toStrictEqual(['18', '2026'])
  expect(() => read({ ...sales, role: 'EDITOR' })).toThrowError(expect.objectContaining({ code: 'forbidden' }))
  expect(() => read({ ...sales, tenantId: 'other-shop' })).toThrowError(expect.objectContaining({ code: 'not_found' }))
  expect(snapshot({ message: 'Please quote the lamp.' })().mentionedQuantities).toStrictEqual([])
})
