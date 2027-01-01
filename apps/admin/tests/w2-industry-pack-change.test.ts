// The owner of a new workspace can move it to any of the ten trades while nothing rests on the first one, and the setup
// wizard always shows the trade that is stored. Real route handler, migrations and database roles on PGlite.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { onPlatform, SAYS, type Shop, TEN } from './w2-industry-kit'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }))

import { getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { POST } from '@/app/api/onboarding/industry-pack/route'
import { IndustryPackChoice } from '@/app/onboarding/industry-pack-choice'
import { OnboardingWizard } from '@/app/onboarding/onboarding-wizard'
import { changeIndustryPack, readIndustryPackChoice } from '@/server/industry-pack-choice'
import { readWizardState } from '@/server/onboarding-wizard'

const ORIGIN = 'https://admin.neutral-host.test'

describe('changing between the ten trades', () => {
  let tdb: TestDb
  const { sql, openShop, addMember } = onPlatform(() => tdb)
  beforeAll(async () => {
    process.env.DATABASE_URL ??= 'postgresql://local-pglite/test'
    tdb = await createTestDb()
    getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  const change = (who: { tenantId: string; userId: string }, industryCode: unknown) => {
    currentSession.mockResolvedValue({ tenantId: who.tenantId, userId: who.userId })
    return POST(
      new Request(`${ORIGIN}/api/onboarding/industry-pack`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ industryCode }),
      }),
    )
  }
  const stateOf = async (shop: Shop) =>
    (
      await sql<{ pack: string; status: string | null; theme: { id: string; overrides?: object } | null }>(
        `SELECT t.industry_pack AS pack, v.status, s.settings -> 'theme' AS theme FROM tenant t JOIN site s ON s.tenant_id = t.id
           LEFT JOIN pack_version v ON v.pack_code = t.industry_pack AND v.version = t.industry_pack_version WHERE t.id = $1`,
        [shop.tenantId],
      )
    )[0]

  it('offers the ten trades, each with both names', async () => {
    const choice = await readIndustryPackChoice(await getDb(), (await openShop('offer', 'furniture')) as never)
    expect(choice).toMatchObject({ current: 'furniture', isOwner: true, blockers: [] })
    expect(choice?.options.map((o) => o.code).sort()).toEqual(TEN)
    for (const { code, names } of choice?.options ?? []) {
      expect(names.en, code).toMatch(SAYS[code]?.[0] as RegExp)
      expect(names['zh-CN'], code).toMatch(SAYS[code]?.[1] as RegExp)
    }
  })

  it('moves one workspace through every trade: pack, version, saved style and audit entry, and no other workspace', async () => {
    const shop = await openShop('mover', 'lighting', { settings: { theme: { id: 'lighting-studio', overrides: { color: { primary: '#123456' } } } } })
    const other = await openShop('stayer', 'lighting', { settings: { theme: { id: 'lighting-studio' } } })
    const before = await stateOf(other)
    let from = 'lighting'
    for (const code of [...TEN.filter((c) => c !== 'lighting'), 'lighting']) {
      const res = await change(shop, code)
      expect(res.status, `${code} ${await res.clone().text()}`).toBe(200)
      const now = await stateOf(shop)
      expect(now, code).toMatchObject({ pack: code, status: 'PUBLISHED' })
      expect(getBuiltinThemeById(String(now?.theme?.id))?.industry, code).toBe(code)
      expect(now?.theme, code).not.toHaveProperty('overrides')
      expect(
        await sql("SELECT metadata ->> 'from' AS f, metadata ->> 'to' AS t FROM audit_log WHERE tenant_id = $1 AND metadata ->> 'to' = $2", [
          shop.tenantId,
          code,
        ]),
        code,
      ).toEqual([{ f: from, t: code }])
      from = code
    }
    // choosing the same trade again does nothing
    expect((await change(shop, 'lighting')).status).toBe(200)
    expect(await sql("SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'tenant.industry_pack.changed'", [shop.tenantId])).toHaveLength(10)
    expect(await stateOf(other)).toEqual(before)
    expect(await sql("SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'tenant.industry_pack.changed'", [other.tenantId])).toEqual([])
  })

  it.each([
    ['chemicals', 1],
    ['appliance', 2],
    ['appliances', 3],
    ['constructor', 4],
    ['__proto__', 5],
  ])('refuses %s, which is no trade of the list (guard)', async (code, n) => {
    const shop = await openShop(`odd-${n}`, 'furniture')
    expect((await change(shop, code)).status).toBe(422)
    expect(await stateOf(shop)).toMatchObject({ pack: 'furniture' })
  })

  it('is fixed once a product exists, for that workspace only', async () => {
    const [shop, free] = [await openShop('seller', 'furniture'), await openShop('free', 'furniture')]
    await sql("INSERT INTO product (tenant_id, name_zh, slug, status) VALUES ($1, '椅子', 'chair', 'DRAFT')", [shop.tenantId])
    const res = await change(shop, 'textiles')
    expect([res.status, (await res.json()).code]).toEqual([409, 'conflict'])
    expect(await stateOf(shop)).toMatchObject({ pack: 'furniture' })
    expect((await readIndustryPackChoice(await getDb(), shop as never))?.blockers).toEqual(['product'])
    expect((await change(free, 'textiles')).status).toBe(200)
  })

  it('is the decision of the owner alone (guard)', async () => {
    const shop = await openShop('owned', 'furniture')
    const stranger = await openShop('stranger', 'lighting')
    for (const role of ['ADMIN', 'EDITOR', 'SALES']) {
      const userId = await addMember(shop.tenantId, role)
      expect((await change({ tenantId: shop.tenantId, userId }, 'machinery')).status, role).toBe(403)
    }
    await expect(changeIndustryPack(await getDb(), { tenantId: shop.tenantId, userId: stranger.userId } as never, 'machinery')).rejects.toThrow()
    expect(await stateOf(shop)).toMatchObject({ pack: 'furniture' })
  })

  it.each(['en', 'zh-CN'] as const)('the wizard shows the stored trade as the chosen one and never speaks of two industries only (%s)', async (locale) => {
    for (const code of ['furniture', 'machinery', 'small_appliance', 'lighting']) {
      const shop = await openShop(`shown-${locale.toLowerCase()}-${code.replaceAll('_', '-')}`, code)
      const choice = await readIndustryPackChoice(await getDb(), shop as never)
      if (!choice) throw new Error('no choice')
      const html = renderToStaticMarkup(h(IndustryPackChoice, { locale, choice }))
      const checked = [...html.matchAll(/<input[^>]*type="radio"[^>]*>/g)].map((m) => m[0]).filter((tag) => /\schecked/.test(tag))
      expect(checked, code).toHaveLength(1)
      expect(checked[0], code).toContain(`value="${code}"`)
      expect(html).not.toMatch(/only two|two industr|neither|两套|两个行业|两者/i)

      const wizard = renderToStaticMarkup(h(OnboardingWizard, { locale, saved: await readWizardState(await getDb(), shop as never), step: 'industry' }))
      expect(wizard, code).toMatch(SAYS[code]?.[locale === 'en' ? 0 : 1] as RegExp)
      if (code === 'furniture') expect(wizard).not.toMatch(/lighting|灯饰|照明|appliance|小家电/i)
    }
  })
})
