// B2-04 / B6-01: product trade terms have the same floor in the global dictionary
// and after resolving the family and subcategory layers of each default pack.
import { expect, it } from 'vitest'
import {
  APPLIANCE_PACK,
  type AttributeDef,
  createDefaultIndustryRegistry,
  GLOBAL_ATTRIBUTES,
  LIGHTING_PACK,
  resolveAttributesForCategory,
} from '../src/index.ts'

function definitions() {
  const registry = createDefaultIndustryRegistry()
  const sources: (readonly AttributeDef[])[] = [GLOBAL_ATTRIBUTES, registry.globalAttributes()]
  for (const pack of [LIGHTING_PACK, APPLIANCE_PACK]) {
    expect(pack.subcategories.length).toBeGreaterThan(0)
    for (const category of pack.subcategories) {
      sources.push(resolveAttributesForCategory(registry, pack.code, category.code))
    }
  }
  return sources
}

it.each([
  { key: 'material', valueType: 'text' },
  { key: 'moq', valueType: 'number' },
  { key: 'lead_time_days', valueType: 'range' },
])('keeps $key at MEDIUM in the dictionary and both default packs', ({ key, valueType }) => {
  const sources = definitions()
  const result = sources.map((attrs) => attrs.filter((attr) => attr.key === key).map((attr) => [attr.layer, attr.valueType, attr.riskLevel]))
  expect(result).toStrictEqual(sources.map(() => [['GLOBAL', valueType, 'MEDIUM']]))
})

it('preserves the low-risk dimension and colour fields and high-risk certifications', () => {
  for (const attrs of definitions()) {
    const risk = (key: string) => attrs.find((attr) => attr.key === key)?.riskLevel
    expect([risk('dimensions'), risk('color_options'), risk('certifications')]).toStrictEqual(['LOW', 'LOW', 'HIGH'])
  }
})
