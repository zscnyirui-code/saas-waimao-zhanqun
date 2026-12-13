// B3-02: two authorized members edit the same company profile from one starting snapshot.
// Payment methods here are labels only. Only the session source and local database factory are substituted.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { PUT as saveMethods } from '../src/app/api/company/trade-terms/payment-methods/route'
import { GET as readTerms } from '../src/app/api/company/trade-terms/route'
import { GET as readIncoterms, PUT as saveIncoterms } from '../src/app/api/merchant/company/trade-terms/incoterms/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const termsUrl = origin + '/api/merchant/company/trade-terms/incoterms'
const methodsUrl = origin + '/api/company/trade-terms/payment-methods'
function put(url: string, body: unknown) {
  return new Request(url, { method: 'PUT', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
}
async function ok(response: Response) {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toContain('no-store')
  return response.json()
}

it('两位成员从同一份档案分别保存贸易术语和付款方式，交叉重试不回退邻项也不重复审计', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const tenantId = randomUUID()
    const owner = { tenantId, userId: randomUUID() }
    const editor = { tenantId, userId: randomUUID() }
    const initial = {
      incoterms: ['EXW'],
      payment_methods: ['T/T'],
      ports: ['Da Nang', 'Hai Phong'],
      sample_policy: 'Sample on request',
      warranty: '12 months',
      after_sales: 'Remote support',
    }
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
         VALUES ($1,'terms-fixture','Fixture','示例','VN','lighting','1.0','ACTIVE')`,
        [tenantId],
      )
      for (const [member, role] of [
        [owner, 'OWNER'],
        [editor, 'EDITOR'],
      ] as const) {
        await tx.query('INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,$3)', [member.userId, role.toLowerCase() + '@example.test', role])
        await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,$3,'ACTIVE')", [tenantId, member.userId, role])
      }
      await tx.query('INSERT INTO company_profile(tenant_id,trade_terms) VALUES ($1,$2::jsonb)', [tenantId, JSON.stringify(initial)])
    })
    getDb.mockResolvedValue(fixture.db)
    const snapshot = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        const profile = await tx.query('SELECT trade_terms, updated_at::text AS stamp, xmin::text AS xid FROM company_profile WHERE tenant_id=$1', [tenantId])
        const audit = await tx.query('SELECT id, actor_type, actor_id, action, target_id, metadata FROM audit_log WHERE tenant_id=$1 ORDER BY action,id', [
          tenantId,
        ])
        const effects = await tx.query(
          `SELECT (SELECT count(*)::int FROM quote WHERE tenant_id=$1) AS quotes,
          (SELECT count(*)::int FROM payment_plan WHERE tenant_id=$1) AS plans,
          (SELECT count(*)::int FROM event_outbox WHERE tenant_id=$1) AS events`,
          [tenantId],
        )
        return { profile: profile.rows[0], audit: audit.rows, effects: effects.rows[0] }
      })

    currentSession.mockResolvedValue(owner)
    const baseline = await ok(await readIncoterms(new Request(termsUrl)))
    expect(baseline).toEqual({ incoterms: initial.incoterms, revision: expect.any(String) })
    currentSession.mockResolvedValue(editor)
    const before = await ok(await readTerms())
    expect(before).toEqual({ tradeTerms: initial })
    const incoterms = ['FOB', 'CIF', 'FCA']
    const paymentMethods = ['信用证（L/C）', 'T/T']
    const ownerEdit = { expectedRevision: baseline.revision, incoterms }
    const editorEdit = { expectedPaymentMethods: before.tradeTerms.payment_methods, paymentMethods }

    currentSession.mockResolvedValue(owner)
    const saved = await ok(await saveIncoterms(put(termsUrl, ownerEdit)))
    expect(saved).toEqual({ incoterms, revision: expect.any(String) })
    expect(saved.revision).not.toBe(baseline.revision)
    expect(await ok(await readTerms())).toEqual({ tradeTerms: { ...initial, incoterms } })

    // No refresh: the editor's payment field is still current even though the owner changed the profile.
    currentSession.mockResolvedValue(editor)
    expect(await ok(await saveMethods(put(methodsUrl, editorEdit)))).toEqual({ paymentMethods, changed: true })
    const combined = { ...initial, incoterms, payment_methods: paymentMethods }
    expect(await ok(await readTerms())).toEqual({ tradeTerms: combined })
    const written = await snapshot()
    expect(written.profile).toMatchObject({ trade_terms: combined })
    expect(written.audit).toEqual([
      { id: expect.any(String), actor_type: 'USER', actor_id: owner.userId, action: 'brand.trade_terms.set', target_id: tenantId, metadata: null },
      {
        id: expect.any(String),
        actor_type: 'USER',
        actor_id: editor.userId,
        action: 'company_profile.payment_methods.set',
        target_id: tenantId,
        metadata: { field: 'payment_methods' },
      },
    ])
    expect(written.effects).toEqual({ quotes: 0, plans: 0, events: 0 })

    currentSession.mockResolvedValue(owner)
    const latest = await ok(await readIncoterms(new Request(termsUrl)))
    expect(latest.incoterms).toEqual(incoterms)
    expect(await ok(await saveIncoterms(put(termsUrl, ownerEdit)))).toEqual(latest)
    expect(await ok(await readTerms())).toEqual({ tradeTerms: combined })
    currentSession.mockResolvedValue(editor)
    expect(await ok(await saveMethods(put(methodsUrl, editorEdit)))).toEqual({ paymentMethods, changed: false })
    expect(await ok(await readTerms())).toEqual({ tradeTerms: combined })
    expect(await snapshot()).toEqual(written)
  } finally {
    await fixture.close()
  }
}, 120_000)
