// B6-01 / B1-15: product model numbers are identifiers. Exercise both existing
// extraction paths using synthetic spreadsheet data, not an actual file.
import { expect, it } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

const file = 'fixture-models.csv'
const model = '00012345678901234567'
function fixture() {
  const runtime = createPlatformBackendRuntime({ now: () => new Date('2026-12-13T06:00:00Z') })
  expect(runtime.adapters.profile).toBe('local')
  expect(runtime.adapters.mail.sandbox).toBe(true)
  return runtime
}
it.each([
  ['Model', '00123'],
  ['Model Number', '007aB'],
  ['SKU', model],
  ['model_number', '0024W'],
])('keeps the existing %s identifier %s as text with its original subject and row', (label, identifier) => {
  const { parser, industryRegistry } = fixture()
  expect(industryRegistry.globalAttributes().find((item) => item.key === 'model_number')?.valueType).toBe('text')
  const rows = parser.importExternalSource({
    tenantId: 'fixture-sheet',
    sourceKind: 'SPREADSHEET_EXPORT',
    sourceUrlOrName: file,
    rawHtmlOrText: label + ':   ' + identifier + '   \nPower: 24 W',
  })
  expect(rows).toHaveLength(2)
  for (const [i, row] of rows.entries()) {
    expect(row).toMatchObject({
      tenantId: 'fixture-sheet',
      subjectType: 'PRODUCT',
      subjectRef: identifier,
      provenance: { sourceKind: 'SPREADSHEET_EXPORT', sourceUrl: file, rowOrRegion: 'line:' + (i + 1) },
    })
  }
  expect(rows[1]).toMatchObject({ attributeKey: 'wattage', value: { t: 'number', n: 24, unit: 'W' } })
  expect(rows[0]).toMatchObject({ attributeKey: 'model_number', value: { t: 'text', text: identifier } })
})

it('keeps ordinary quantities, units and amounts numeric and ignores a blank identifier', () => {
  const rows = fixture().parser.importExternalSource({
    tenantId: 'fixture-sheet',
    sourceKind: 'SPREADSHEET_EXPORT',
    sourceUrlOrName: file,
    rawHtmlOrText: 'Model:   \nMOQ: 40\nInput Voltage: 220 V\nPrice: 17.25 USD',
  })
  expect(rows.map(({ attributeKey, value }) => [attributeKey, value])).toStrictEqual([
    ['moq', { t: 'number', n: 40 }],
    ['input_voltage', { t: 'number', n: 220, unit: 'V' }],
    ['price', { t: 'number', n: 17.25, unit: 'USD' }],
  ])
})

it('writes only nonblank model strings as separate original product drafts, preserving provenance and quantities', async () => {
  const { tenancy, orchestration, catalogFacts } = fixture()
  const userId = 'b1150000-0000-4000-8000-000000000042',
    ip = '192.0.2.42'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'models@example.test' })
  const {
    tenant: { id: tenantId },
  } = await tenancy.registerWithOtp({
    userId,
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    tenantSlug: 'fixture-models',
    tenantName: 'Fixture models',
    idempotencyKey: 'register-fixture-models',
  })
  const owner = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'fixture-model-import' })
  const product = (subjectId: string, rawValue: string, attributeKey = 'model_number') => ({
    subjectType: 'PRODUCT' as const,
    subjectId,
    attributeKey,
    rawValue,
  })
  const result = await orchestration.importExternalMaterialsInWizard(owner, {
    tenantId,
    sourceKind: 'SPREADSHEET_EXPORT',
    sourceUrlOrRef: file,
    ownershipAttested: true,
    rawEntries: [
      product('lamp-a', ' 00123 '),
      product('blank', '   '),
      product('lamp-b', '007aB'),
      product('lamp-c', model),
      product('lamp-c', '40', 'moq'),
      product('lamp-b', '24 W', 'wattage'),
    ],
  })
  expect(result.importedCandidateCount).toBe(5)
  const lines = catalogFacts.exportFactsCsv(tenantId).trimEnd().split(/\r?\n/).slice(1)
  expect(lines).toHaveLength(5)
  for (const line of lines) expect(line).toContain(',FILE_EXTRACTED,' + file + ',')
  const ids = lines.map((line) => line.slice(0, line.indexOf(',')))
  const facts = await catalogFacts.readerForTenant(tenantId).getMany(ids)
  expect(facts.size).toBe(5)
  const values = ids.map((id) => {
    const row = facts.get(id)
    expect(row).toMatchObject({ status: 'DRAFT', subjectType: 'PRODUCT' })
    return [row?.subjectId, row?.attributeKey, row?.value]
  })
  expect(values).toStrictEqual([
    ['lamp-a', 'model_number', { t: 'text', text: '00123' }],
    ['lamp-b', 'model_number', { t: 'text', text: '007aB' }],
    ['lamp-c', 'model_number', { t: 'text', text: model }],
    ['lamp-c', 'moq', { t: 'number', n: 40 }],
    ['lamp-b', 'wattage', { t: 'number', n: 24, unit: 'W' }],
  ])
})
