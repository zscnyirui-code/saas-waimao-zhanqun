// B4-07/13: reconnect only between completed requests, using node-postgres over in-memory PGlite.
// The delayed retry is an exact replay for a different locale, not a competing edit or a lost commit.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import type { MerchantProductCopy as Copy } from '@platform/db-repositories/merchant-product-copy'
import { expect, it, vi } from 'vitest'
import { GET, PUT } from '@/app/api/merchant/products/[productId]/copy/[locale]/route'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const cn: Copy = { locale: 'zh-CN', title: '阅读灯', description: null, sellingPoints: ['柔和，不刺眼', '灯头可调'], applications: ['书房', '卧室'] }
const tw: Copy = { locale: 'zh-TW', title: '閱讀燈', description: '', sellingPoints: ['燈頭可調', '光線柔和'], applications: ['書房', '臥室'] }
const en: Copy = {
  locale: 'en',
  title: 'Reading light',
  description: 'Adjustable lamp for desks.',
  sellingPoints: ['Soft, even light', 'Adjustable "leaf" shade', 'Soft, even light'],
  applications: ['Home office', 'Study, library'],
}

it('三语草稿重连后按已读值更正英文标题，再重放先前的中文首建，四版文案及审计不变', async () => {
  const fixture = await createTestDb({ engine: 'bridge', files: loadMigrations(), cache: false })
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Offline fixture'))
  try {
    const { breakConnections } = fixture
    if (!breakConnections || fixture.kind !== 'pg') throw Error('Expected the in-process pg bridge')
    const member = { tenantId: randomUUID(), userId: randomUUID() }
    const { tenantId, userId } = member
    currentSession.mockResolvedValue(member)
    const open = () => createEntryDb(fixture.appDriver, 'admin')
    getDb.mockImplementation(async () => open())
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,'lighting-copy','Sample','示例','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'owner@copies.example.test','Fixture')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE')", [tenantId, userId])
    })
    const product = await createExtendedPgRepositories(open()).upsertProductInDb({
      ...member,
      nameZh: '书桌灯样品',
      sku: 'LIGHT-007',
      modelNo: 'Desk',
      slug: 'desk-light',
      status: 'DRAFT',
    })
    const productId = product.id
    const origin = 'https://merchant.example.test'
    const url = origin + '/api/merchant/products/' + productId + '/copy/'
    async function read(locale: Copy['locale'], expected: Copy | null): Promise<Copy | null> {
      const res = await GET(new Request(url + locale), { params: Promise.resolve({ productId, locale }) })
      expect(res.status).toBe(200)
      const result = await res.json()
      expect(result).toStrictEqual({ copy: expected })
      return result.copy
    }
    function edit(expected: Copy | null, next: Copy) {
      const locale = next.locale
      const body = JSON.stringify({ expected, next })
      return async (changed: boolean) => {
        const req = new Request(url + locale, { method: 'PUT', headers: { origin, 'content-type': 'application/json' }, body })
        const res = await PUT(req, { params: Promise.resolve({ productId, locale }) })
        expect(res.status).toBe(200)
        expect(await res.json()).toStrictEqual({ changed })
      }
    }

    // History is an independent database observation, not part of the public response.
    const history = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        const versions = await tx.query(
          "SELECT revision,author_id,snapshot->'copies' AS copies FROM product_revision WHERE tenant_id=$1 AND product_id=$2 ORDER BY revision",
          [tenantId, productId],
        )
        const audits = await tx.query(
          "SELECT a.id,a.actor_id,a.target_id,a.metadata,c.locale FROM audit_log a JOIN product_copy c ON c.id=a.target_id AND c.tenant_id=a.tenant_id WHERE a.tenant_id=$1 AND c.product_id=$2 AND a.action='product_copy.save' ORDER BY c.locale,a.id",
          [tenantId, productId],
        )
        return { versions: versions.rows, audits: audits.rows }
      })

    const saveCn = edit(await read('zh-CN', null), cn)
    const saveEn = edit(await read('en', null), en)
    const saveTw = edit(await read('zh-TW', null), tw)
    await saveCn(true)
    await saveEn(true)
    await breakConnections()
    await read('zh-CN', cn)
    const baseline = await read('en', en)
    if (!baseline) throw Error('English draft not found after reconnect')
    await read('zh-TW', null)
    await saveTw(true)
    // The English baseline predates the Traditional Chinese save. Preserve commas, quotes and duplicate items.
    const revised = { ...en, title: 'Adjustable reading light' }
    await edit(baseline, { ...baseline, title: revised.title })(true)
    const saved = await history()
    expect(saved.versions).toStrictEqual([[cn], [en, cn], [en, cn, tw], [revised, cn, tw]].map((copies, i) => ({ revision: i + 1, author_id: userId, copies })))
    expect(saved.audits).toMatchObject(['en', 'en', 'zh-CN', 'zh-TW'].map((locale) => ({ actor_id: userId, locale, metadata: { locale } })))
    expect(new Set(saved.audits.map((row) => row.target_id)).size).toBe(3)
    await breakConnections()
    await saveCn(false)
    await saveTw(false)
    for (const copy of [revised, cn, tw]) await read(copy.locale, copy)
    expect(await history()).toStrictEqual(saved)
    expect(outbound).not.toHaveBeenCalled()
  } finally {
    outbound.mockRestore()
    await fixture.close()
  }
}, 120_000)
