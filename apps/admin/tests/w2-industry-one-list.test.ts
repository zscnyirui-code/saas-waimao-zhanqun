// The ten trades are one list: whatever is made per trade (demos, templates, themes, product fields, packs in the
// database, the website) exists for exactly the trades sign-up offers.
import { BUILTIN_DEMOS, TRADE_HEADLINES } from '@platform/renderer/builtin-demos'
import { FULL_BUILTIN_SITE_TEMPLATES } from '@platform/renderer/builtin-site-templates'
import { getThemesForIndustry } from '@platform/renderer/builtin-themes'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createDefaultIndustryRegistry } from '../../../packages/industry-packs/src/index.ts'
import { MARKETING_INDUSTRY_IDS } from '../../www/src/components/join-handoff'
import { OFFERED_INDUSTRY_PACKS, registryPackCode } from '../src/server/industry-pack-choice.ts'
import { onPlatform, TEN } from './w2-industry-kit'

interface Industries {
  SIGNUP_INDUSTRIES: readonly string[]
  parseIndustry: (value: unknown) => string | undefined
}
const list = async () => (await import(/* @vite-ignore */ new URL('../../../packages/core/src/industries.ts', import.meta.url).href)) as unknown as Industries
const sorted = (codes: Iterable<string>) => [...new Set(codes)].sort()

describe('one list of trades', () => {
  let tdb: TestDb
  const { sql } = onPlatform(() => tdb)
  beforeAll(async () => {
    tdb = await createTestDb()
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('is the list of the demos, two for each trade', async () => {
    const offered = sorted((await list()).SIGNUP_INDUSTRIES)
    expect(offered).toEqual(TEN)
    expect(sorted(BUILTIN_DEMOS.map((d) => d.industry))).toEqual(offered)
    for (const code of offered)
      expect(
        BUILTIN_DEMOS.filter((d) => d.industry === code),
        code,
      ).toHaveLength(2)
    expect(sorted(Object.keys(TRADE_HEADLINES))).toEqual(offered)
  })

  it('is the list of the templates, and each trade has a theme and product fields of its own', async () => {
    const offered = sorted((await list()).SIGNUP_INDUSTRIES)
    expect(sorted(FULL_BUILTIN_SITE_TEMPLATES.map((t) => t.industry))).toEqual(offered)
    const dictionaries = createDefaultIndustryRegistry().list()
    for (const code of offered) {
      expect(getThemesForIndustry(code).length, code).toBeGreaterThan(0)
      expect(
        dictionaries.map((p) => p.code),
        code,
      ).toContain(registryPackCode(code))
    }
  })

  it('is what the setup wizard lets an owner change between', async () => {
    expect(sorted(OFFERED_INDUSTRY_PACKS)).toEqual(sorted((await list()).SIGNUP_INDUSTRIES))
  })

  it('is what the website offers, whichever of its two codes it uses for small appliances', async () => {
    const { parseIndustry, SIGNUP_INDUSTRIES } = await list()
    const known = MARKETING_INDUSTRY_IDS.map((id) => parseIndustry(id))
    expect(known).not.toContain(undefined)
    expect(sorted(known as string[])).toEqual(sorted(SIGNUP_INDUSTRIES))
  })

  it('has an enabled pack with a published version and both names in a migrated database', async () => {
    const rows = await sql<{ code: string; en: string; zh: string }>(
      `SELECT p.code, p.names ->> 'en' AS en, p.names ->> 'zh-CN' AS zh FROM industry_pack p
        WHERE p.enabled AND EXISTS (SELECT 1 FROM pack_version v WHERE v.pack_id = p.id AND v.status = 'PUBLISHED')`,
    )
    for (const code of TEN) {
      const row = rows.find((r) => r.code === code)
      expect(row?.en, code).toBeTruthy()
      expect(row?.zh, code).toBeTruthy()
    }
  })
})
