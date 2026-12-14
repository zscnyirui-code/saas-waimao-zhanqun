// I1-06 / A3-02 / B6-15 / B7-01. Explicit local ops transitions and glossary seeding.
// Not a rollout service, automatic upgrade, real translation, browser or external call.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { listMerchantGlossaryTerms } from '@platform/db-repositories/merchant-glossary-list'
import { seedGlossaryFromSelectedPack } from '@platform/db-repositories/pack-glossary-seed'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as preview } from '../src/app/api/merchant/industry-pack/upgrade-preview/route'
import { GET as directory } from '../src/app/api/merchant/industry-packs/route'
import { POST as confirm } from '../src/app/api/onboarding/industry/route'
import { POST as open } from '../src/app/api/onboarding/session/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const owner = () => ({ tenantId: randomUUID(), userId: randomUUID() })
type Owner = ReturnType<typeof owner>
const origin = 'https://merchant.example.test'
const packCode = 'i1_sample_lamps'
const original = { packCode, version: '1.0', status: 'PUBLISHED', publishedAt: '2026-02-01T12:00:00.000Z' }
const successor = { packCode, version: '2.0', status: 'PUBLISHED', publishedAt: '2026-02-04T12:00:00.000Z' }
const retired = { ...successor, status: 'RETIRED' }

async function checked(response: Response) {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return response.json()
}

async function expectPreview(member: Owner, pinned: typeof original, showSuccessor = false) {
  currentSession.mockResolvedValue(member)
  const candidates = showSuccessor ? [{ version: '2.0', publishedAt: successor.publishedAt, addedCategoryCount: '1', removedCategoryCount: '0' }] : []
  const response = await preview(new Request(origin + '/api/merchant/industry-pack/upgrade-preview'))
  expect(await checked(response)).toStrictEqual({ pinned, candidates, hasMore: false })
}

const resume = async () => checked(await open(new Request(origin + '/api/onboarding/session', { method: 'POST', headers: { origin } })))

async function choose(member: Owner) {
  currentSession.mockResolvedValue(member)
  const initial = await resume()
  expect(initial).toStrictEqual({ session: { id: expect.any(String), status: 'IN_PROGRESS', currentStep: 'INDUSTRY', completedSteps: [] } })
  const sessionId: string = initial.session.id
  const page: { packs: { code: string }[] } = await checked(await directory(new Request(origin + '/api/merchant/industry-packs?limit=100')))
  const options = page.packs.filter((p) => p.code === packCode)
  expect(options).toStrictEqual([{ code: packCode, names: { en: 'Demo lights', 'zh-CN': '样例灯饰' } }])

  // Submit just the chosen code, never the version. The same body is reused after retirement.
  const body = JSON.stringify({ sessionId, industryCode: options[0]?.code, businessType: 'manufacturer' })
  const submit = async (changed: boolean) => {
    currentSession.mockResolvedValue({ ...member })
    const response = await confirm(
      new Request(origin + '/api/onboarding/industry', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body }),
    )
    expect(await checked(response)).toStrictEqual({ changed })
    expect(await resume()).toStrictEqual({ session: { id: sessionId, status: 'IN_PROGRESS', currentStep: 'MARKETS', completedSteps: ['INDUSTRY'] } })
  }
  await submit(true)
  return { member, replay: () => submit(false) }
}

it('新版退役前后：原店撤下升级候选、已选新版的店不退版，新店回到旧版；延后初始化词库仍各取所选版本', async () => {
  const db = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const ops = createEntryDb(db.appDriver, 'ops')
    const admin = createEntryDb(db.appDriver, 'admin')
    getDb.mockResolvedValue(admin)
    const staffId = randomUUID()
    const a = owner()
    const b = owner()
    const c = owner()
    const pack = randomUUID()
    const v1 = randomUUID()
    const v2 = randomUUID()

    await db.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'ops@example.test','Ops')", [staffId])
      await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'OPERATIONS')", [staffId])
      for (const member of [a, b, c]) {
        await tx.query(
          `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
          VALUES ($1,$2,'Fixture','示例','MY',NULL,NULL,'ONBOARDING')`,
          [member.tenantId, 'lamps-' + member.tenantId.slice(0, 12)],
        )
        await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Owner')", [member.userId, member.userId + '@example.test'])
        await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [member.tenantId, member.userId])
      }
    })
    await ops.asPlatform({ staffId, reason: '准备两版示例目录' }, async (tx) => {
      await tx.query(`INSERT INTO industry_pack(id,code,names) VALUES ($1,$2,'{"en":"Demo lights","zh-CN":"样例灯饰"}')`, [pack, packCode])
      await tx.query(
        `INSERT INTO pack_version(id,pack_id,version,based_on_version_id,changelog)
        VALUES ($1,$2,'1.0',NULL,'{"en":"Original"}'),($3,$2,'2.0',$1,'{"en":"Wall lights"}')`,
        [v1, pack, v2],
      )
      await tx.query(
        `INSERT INTO pack_category(pack_version_id,code,names) VALUES
        ($1,'pendant','{"en":"Pendant","zh-CN":"吊灯"}'),($2,'pendant','{"en":"Pendant","zh-CN":"吊灯"}'),
        ($2,'wall','{"en":"Wall","zh-CN":"壁灯"}')`,
        [v1, v2],
      )
      await tx.query(
        `INSERT INTO pack_term(pack_version_id,source_locale,source_term,locale,target) VALUES
        ($1,'zh-CN','吊灯','en','Pendant lamp'),($2,'zh-CN','吊灯','en','Pendant light')`,
        [v1, v2],
      )
    })
    const publish = (id: string, publishedAt: string) =>
      ops.asPlatform({ staffId, reason: '启用示例行业版本' }, async (tx) => {
        const result = await tx.query("UPDATE pack_version SET status='PUBLISHED',published_at=$2,published_by=$3 WHERE id=$1 AND status='DRAFT'", [
          id,
          publishedAt,
          staffId,
        ])
        expect(result.rowCount).toBe(1)
      })

    await publish(v1, original.publishedAt)
    const early = await choose(a)
    await expectPreview(a, original)
    await publish(v2, successor.publishedAt)
    await expectPreview(a, original, true)
    const middle = await choose(b)
    await expectPreview(b, successor)
    await ops.asPlatform({ staffId, reason: '退役示例行业新版' }, async (tx) => {
      const result = await tx.query("UPDATE pack_version SET status='RETIRED' WHERE id=$1 AND status='PUBLISHED'", [v2])
      expect(result.rowCount).toBe(1)
    })
    await expectPreview(a, original)
    await expectPreview(b, retired)
    const late = await choose(c)
    await expectPreview(c, original)

    const pair = { sourceLocale: 'zh-CN', targetLocale: 'en' }
    for (const [shop, pin, target] of [
      [middle, retired, 'Pendant light'],
      [late, original, 'Pendant lamp'],
      [early, original, 'Pendant lamp'],
    ] as const) {
      const { member } = shop
      await shop.replay()
      await expectPreview(member, pin)
      const terms = () => listMerchantGlossaryTerms(admin, member, pair)
      expect(await terms()).toStrictEqual({ terms: [], nextSourceTerm: null })
      expect(await seedGlossaryFromSelectedPack(admin, member)).toBe(1)
      const expected = { terms: [{ sourceTerm: '吊灯', target }], nextSourceTerm: null }
      expect(await terms()).toStrictEqual(expected)
      expect(await seedGlossaryFromSelectedPack(admin, member)).toBe(0)
      expect(await terms()).toStrictEqual(expected)
    }
  } finally {
    await db.close()
  }
}, 120_000)
