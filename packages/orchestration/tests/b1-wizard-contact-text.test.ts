// A3-03/16, B1-15: a company contact is text, not a quantity.
// Only impossible fixture strings in a local spreadsheet import; no reachability check.
import { expect, it } from 'vitest'
import { createPlatformBackendRuntime, type OnboardingSourceImportInput } from '../src/index.ts'

const now = '2026-12-13T08:00:00Z'
const file = 'fixture-contact.csv'
const zeros = '0000000000000000000000'
async function importSheet(rawEntries: OnboardingSourceImportInput['rawEntries'], expected: number) {
  const runtime = createPlatformBackendRuntime({ now: () => new Date(now) })
  expect(runtime.adapters.profile).toBe('local')
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const { tenancy, catalogFacts, orchestration } = runtime
  const userId = 'b1150000-0000-4000-8000-000000000055',
    ip = '192.0.2.55'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'import-fixture@example.test' })
  const {
    tenant: { id: tenantId },
  } = await tenancy.registerWithOtp({
    userId,
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    tenantSlug: 'fixture-contact',
    tenantName: 'Import fixture',
    idempotencyKey: 'register-fixture-contact',
  })
  const owner = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'contact-import' })
  const result = await orchestration.importExternalMaterialsInWizard(owner, {
    tenantId,
    sourceKind: 'SPREADSHEET_EXPORT',
    sourceUrlOrRef: file,
    ownershipAttested: true,
    rawEntries,
  })
  expect(result.importedCandidateCount).toBe(expected)
  const lines = catalogFacts.exportFactsCsv(tenantId).trimEnd().split(/\r?\n/).slice(1)
  expect(lines).toHaveLength(expected)
  for (const line of lines) expect(line).toContain(',FILE_EXTRACTED,' + file + ',')
  const ids = lines.map((line) => line.slice(0, line.indexOf(',')))
  const facts = await catalogFacts.readerForTenant(tenantId).getMany(ids)
  expect(facts.size).toBe(expected)
  const rows = ids.map((id) => facts.get(id))
  const readiness = () => orchestration.checkMinimumReadiness(tenantId)
  const confirm = (factId: string) => catalogFacts.confirmFact({ tenantId, actor: { type: 'USER', id: userId }, factId, confirmedAtIso: now })
  return { rows, readiness, confirm }
}

it.each([
  ['contact_phone', zeros],
  ['phone', zeros],
  ['whatsapp', zeros],
  ['Contact_Phone', zeros],
  ['WhatsApp', '+000 (000)  000-0000 ext. 000'],
])('preserves COMPANY %s as trimmed text and counts it only after review', async (key, text) => {
  const { rows, readiness, confirm } = await importSheet(
    [{ subjectType: 'COMPANY', subjectId: null, attributeKey: ' ' + key + ' ', rawValue: '  ' + text + '  ' }],
    1,
  )
  const [draft] = rows
  if (!draft) throw new Error('expected imported company draft')
  expect(draft).toMatchObject({ subjectType: 'COMPANY', subjectId: null, attributeKey: key, status: 'DRAFT' })
  expect.soft(draft.value).toStrictEqual({ t: 'text', text })
  expect(await readiness()).toMatchObject({ hasConfirmedContact: false, missingItems: expect.arrayContaining(['CONTACT_INFO']) })
  const { confirmed } = await confirm(draft.id)
  expect(confirmed).toMatchObject({ status: 'CONFIRMED', sourceKind: 'FILE_EXTRACTED', sourceFileId: file })
  const reviewed = await readiness()
  expect(reviewed).toMatchObject({ hasConfirmedContact: true, ready: false, qualifiedProductCount: 0 })
  expect(reviewed.missingItems).not.toContain('CONTACT_INFO')
})

it('filters blank contacts and keeps non-company fields, quantities, units and model IDs distinct', async () => {
  const { rows, readiness } = await importSheet(
    [
      { subjectType: 'COMPANY', attributeKey: 'phone_count', rawValue: '02' },
      { subjectType: 'COMPANY', attributeKey: 'phone', rawValue: '  ' },
      { subjectType: 'PRODUCT', subjectId: 'part', attributeKey: 'phone', rawValue: zeros },
      { subjectType: 'PRODUCT', subjectId: 'part', attributeKey: 'moq', rawValue: '25' },
      { subjectType: 'PRODUCT', subjectId: 'part', attributeKey: 'wattage', rawValue: '24 W' },
      { subjectType: 'PRODUCT', subjectId: 'part', attributeKey: 'model_number', rawValue: ' 0009 ' },
    ],
    5,
  )
  expect(rows.map((row) => [row?.subjectType, row?.subjectId, row?.attributeKey, row?.value, row?.status])).toStrictEqual([
    ['COMPANY', null, 'phone_count', { t: 'number', n: 2 }, 'DRAFT'],
    ['PRODUCT', 'part', 'phone', { t: 'number', n: 0 }, 'DRAFT'],
    ['PRODUCT', 'part', 'moq', { t: 'number', n: 25 }, 'DRAFT'],
    ['PRODUCT', 'part', 'wattage', { t: 'number', n: 24, unit: 'W' }, 'DRAFT'],
    ['PRODUCT', 'part', 'model_number', { t: 'text', text: '0009' }, 'DRAFT'],
  ])
  expect((await readiness()).hasConfirmedContact).toBe(false)
})
