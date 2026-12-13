// B1-08 / B1-15 -> B2-01: a sourced, structured value still needs a known subject.
import { FACT_SUBJECT_TYPES, type FactSubjectType, type FactValue } from '@platform/core'
import { expect, it } from 'vitest'
import { createIntakeParserEngine, type ExtractedCandidateFact } from '../src/index.ts'

const examples: Record<FactSubjectType, FactValue> = {
  COMPANY: { t: 'list', items: ['EU', 'JP'] },
  BRAND: { t: 'text', text: 'Fixture', lang: 'en' },
  PRODUCT: { t: 'range', min: 2, max: 6, unit: 'days' },
  VARIANT: { t: 'number', n: 40, unit: 'W' },
  CERTIFICATE: { t: 'date', date: '2032-02-29' },
  CASE: { t: 'enum', code: 'sample' },
  FACTORY: { t: 'boolean', b: false },
}
const candidate = (subjectType: FactSubjectType, n: number): ExtractedCandidateFact => ({
  id: 'item-' + n,
  tenantId: 'fixture-import',
  subjectType,
  subjectRef: 'entity-' + n,
  attributeKey: 'field_' + n,
  value: examples[subjectType],
  confidence: 0.9,
  provenance: { sourceKind: 'SPREADSHEET_EXPORT', sourceFileId: 'fixture-sheet', rowOrRegion: 'Specs!C' + n },
})
const filter = (rows: readonly Partial<ExtractedCandidateFact>[]) => createIntakeParserEngine().filterValidCandidateFacts(rows)

it('preserves every canonical subject with its own typed value, source and input order', () => {
  const rows = [...FACT_SUBJECT_TYPES].reverse().map((subject, i) => candidate(subject, i + 2))
  const expected = structuredClone(rows)
  expect(filter(rows)).toStrictEqual({ accepted: expected, discardedCount: 0 })
})
it.each(['WAREHOUSE', 'product', 'Variant', ' PRODUCT '])('drops the noncanonical subject %j instead of remapping it or its neighbours', (raw) => {
  const good = candidate('PRODUCT', 2)
  const next = candidate('VARIANT', 4)
  const expected = structuredClone([good, next])
  const bad = { ...candidate('PRODUCT', 3), subjectType: raw as FactSubjectType }
  expect(filter([good, bad, next])).toStrictEqual({ accepted: expected, discardedCount: 1 })
})
it('counts missing and unsupported subjects independently alongside an unsourced row', () => {
  const { subjectType: _omitted, ...missing } = candidate('BRAND', 3)
  const invalid = { ...candidate('FACTORY', 4), subjectType: 'SITE' as FactSubjectType }
  const { provenance: _absent, ...unsourced } = candidate('PRODUCT', 5)
  const first = candidate('CERTIFICATE', 2)
  const last = candidate('CASE', 6)
  const expected = structuredClone([first, last])
  expect(filter([first, missing, invalid, unsourced, last])).toStrictEqual({ accepted: expected, discardedCount: 3 })
})
