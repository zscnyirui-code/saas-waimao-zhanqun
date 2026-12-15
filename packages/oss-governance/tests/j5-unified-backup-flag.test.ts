// J5-10 / I6-04: only the offline declaration, never evidence of a backup or recovery.
import { describe, expect, it } from 'vitest'
import { auditSelfHostedSpecs, createOssGovernanceEngine, loadDefaultSelfHostedSpecs, type SelfHostedContainerSpec } from '../src/index.ts'

// Exercise the JSON boundary in memory. An undefined property is absent on disk.
function manifest(rows: readonly unknown[]): readonly SelfHostedContainerSpec[] {
  return JSON.parse(JSON.stringify(rows)) as SelfHostedContainerSpec[]
}

const inventory = loadDefaultSelfHostedSpecs()

describe.each([
  { entry: 'auditSelfHostedSpecs', audit: auditSelfHostedSpecs },
  { entry: 'governance engine', audit: createOssGovernanceEngine().auditSelfHostedSpecs },
])('J5-10: $entry', ({ audit }) => {
  it('keeps the nine explicit boolean opt-ins compliant and unchanged', () => {
    const specs = manifest(inventory)
    expect(specs).toHaveLength(9)
    for (const spec of specs) expect(spec.includedInUnifiedBackup).toBe(true)
    expect(audit(specs)).toMatchObject({ compliant: true, checkedServices: 9, violations: [] })
    expect(specs).toEqual(inventory)
  })

  for (const flag of [false, 'false', 'true', '', 0, 1, -1, 0.5, {}, [], [true], null, undefined]) {
    it('reports only umami for ' + (JSON.stringify(flag) ?? 'an absent flag'), () => {
      const specs = manifest(inventory.map((spec) => (spec.key === 'umami' ? { ...spec, includedInUnifiedBackup: flag } : spec)))
      const result = audit(specs)
      expect(result.compliant).toBe(false)
      expect(result.checkedServices).toBe(9)
      expect(result.violations).toMatchObject([{ ruleId: 'J5-10', serviceKey: 'umami' }])
    })
  }

  it('collects every affected service and an independent fallback violation in a reordered manifest', () => {
    const specs = manifest(
      inventory.toReversed().map((spec) => ({
        ...spec,
        includedInUnifiedBackup: spec.key === 'logto' ? false : 'true',
        fallbackBuiltinModule: spec.key === 'novu' ? '' : spec.fallbackBuiltinModule,
      })),
    )
    const result = audit(specs)
    expect(result.compliant).toBe(false)
    expect(result.checkedServices).toBe(9)
    expect(result.violations.map(({ serviceKey, ruleId }) => serviceKey + ':' + ruleId).sort()).toEqual(
      [...inventory.map((spec) => spec.key + ':J5-10'), 'novu:J5-14'].sort(),
    )
  })
})
