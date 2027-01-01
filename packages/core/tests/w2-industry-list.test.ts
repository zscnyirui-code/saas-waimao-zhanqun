// The one list of trades a merchant can choose at sign-up, and how an untrusted value becomes one of them.
import { describe, expect, it } from 'vitest'

const TEN = [
  'auto_parts',
  'beauty_personal_care',
  'building_materials',
  'electronics',
  'furniture',
  'lighting',
  'machinery',
  'packaging',
  'small_appliance',
  'textiles',
]
interface Industries {
  SIGNUP_INDUSTRIES: readonly string[]
  parseIndustry: (value: unknown) => string | undefined
}
/** Read when a test runs; the file is what `@platform/core/industries` resolves to */
const load = () => import(/* @vite-ignore */ new URL('../src/industries.ts', import.meta.url).href) as Promise<Industries>

describe('the trades of sign-up', () => {
  it('are these ten, each once', async () => {
    const { SIGNUP_INDUSTRIES } = await load()
    expect([...SIGNUP_INDUSTRIES].sort()).toEqual(TEN)
  })

  it('are read from outside values by exact code only', async () => {
    const { parseIndustry } = await load()
    for (const code of TEN) expect(parseIndustry(code)).toBe(code)
  })

  it('accept the old website value for small appliances', async () => {
    const { parseIndustry } = await load()
    expect(parseIndustry('appliances')).toBe('small_appliance')
  })

  it.each(
    [
      'chemicals',
      'appliance',
      'Lighting',
      'other',
      '',
      'constructor',
      'toString',
      '__proto__',
      'hasOwnProperty',
      null,
      undefined,
      0,
      true,
      ['lighting'],
      [['appliances']],
      { lighting: 1 },
      { toString: () => 'lighting' },
    ].map((value) => ({ value })),
  )('turn $value into nothing', async ({ value }) => {
    const { parseIndustry } = await load()
    expect(parseIndustry(value)).toBeUndefined()
  })
})
