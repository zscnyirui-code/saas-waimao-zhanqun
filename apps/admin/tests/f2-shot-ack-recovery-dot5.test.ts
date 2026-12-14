// F2-09：同样的失败回执，落库结果不一定相同。只在本地事务边界制造故障，读回和重试都显式调用后台路由。
import { randomUUID } from 'node:crypto'
import { CommitOutcomeUnknownError, type Queryable } from '@platform/db'
import { createTestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { POST } from '@/app/api/merchant/content-plans/[planId]/shot-list/[itemId]/dismiss/route'
import { GET } from '@/app/api/merchant/content-plans/[planId]/shot-list/route'
import { createDb } from '../../../packages/db/src/client.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

type Shot = {
  id: string
  description: string
  guidance: string
  status: string
  resolved_by: string | null
  resolved_at: Date | null
  created_at: Date
  updated_at: Date
  version: string
}

async function read(tx: Queryable, id: string) {
  const {
    rows: [row],
  } = await tx.query<Shot>(
    'SELECT id, description, guidance, status, resolved_by, resolved_at, created_at, updated_at, xmin::text AS version FROM shot_list_item WHERE id=$1',
    [id],
  )
  if (!row) throw new Error('Expected the fixture shot')
  return row
}

function visible(shot: Shot) {
  return {
    id: shot.id,
    description: shot.description,
    guidance: shot.guidance,
    aspectRatio: null,
    status: shot.status,
    createdAt: shot.created_at.toISOString(),
    resolvedAt: shot.resolved_at?.toISOString() ?? null,
  }
}

async function check(response: Response, status: number, body: unknown) {
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(await response.json()).toEqual(body)
}

it('after identical dismiss errors, reads back both shots and writes only the rolled-back one on explicit retry', async () => {
  const t = await createTestDb({ engine: 'bridge', files: loadMigrations(), cache: false })
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No outbound requests in this fixture'))
  try {
    const disconnect = t.breakConnections
    if (!disconnect) throw new Error('Expected the local in-memory pg bridge')
    const tenantId = randomUUID()
    const planId = randomUUID()
    const editor = randomUUID()
    const manager = randomUUID()
    const first = 'f2000004-0000-4000-8000-000000000001'
    const second = 'f2000004-0000-4000-8000-000000000002'
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,'f2-ack','Fixture','样例','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'editor@example.test','Editor'),($2,'admin@example.test','Admin')", [
        editor,
        manager,
      ])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'EDITOR'),($1,$3,'ADMIN')", [tenantId, editor, manager])
      await tx.query("INSERT INTO content_plan(id,tenant_id,week_start) VALUES ($1,$2,'2026-01-05')", [planId, tenantId])
      await tx.query("INSERT INTO shot_list_item(id,tenant_id,content_plan_id,description,guidance) VALUES ($1,$3,$4,'灯座','近景'),($2,$3,$4,'灯罩','侧面')", [
        first,
        second,
        tenantId,
        planId,
      ])
    })
    const origin = 'https://merchant.example.test'
    const endpoint = `${origin}/api/merchant/content-plans/${planId}/shot-list`
    const dismiss = (itemId: string) =>
      POST(new Request(`${endpoint}/${itemId}/dismiss`, { method: 'POST', headers: { origin } }), { params: Promise.resolve({ planId, itemId }) })
    const checkList = async (a: Shot, b: Shot) =>
      check(await GET(new Request(endpoint), { params: Promise.resolve({ planId }) }), 200, { items: [visible(a), visible(b)], nextCursor: null })
    const db = createDb(t.appDriver, { entry: 'admin' })
    getDb.mockResolvedValue(db)
    currentSession.mockResolvedValue({ tenantId, userId: editor })
    const stored = (id: string) => db.asTenant({ tenantId, userId: editor, actor: 'MEMBER', readOnly: true }, (tx) => read(tx, id))
    const a = await stored(first)
    const b = await stored(second)
    for (const shot of [a, b]) expect(shot).toMatchObject({ status: 'OPEN', resolved_by: null, resolved_at: null })
    await checkList(a, b)

    // 在真实事务中留存 UPDATE 后的记录，避免把根本没执行写入的 503 误当成回滚。
    const interrupt = async (id: string, phase: 'before' | 'after') => {
      const staged: Shot[] = []
      const driver = {
        ...t.appDriver,
        transaction: async <T>(fn: (q: Queryable) => Promise<T>): Promise<T> => {
          await t.appDriver.transaction(async (q) => {
            await fn(q)
            staged.push(await read(q, id))
            if (phase === 'before') throw new Error('Synthetic failure before commit')
          })
          throw new CommitOutcomeUnknownError(new Error('Synthetic lost commit acknowledgement'))
        },
      }
      getDb.mockResolvedValueOnce(createDb(driver, { entry: 'admin' }))
      await check(await dismiss(id), 503, { error: 'external_unavailable' })
      expect(staged).toMatchObject([{ id, status: 'DISMISSED', resolved_by: editor, resolved_at: expect.any(Date) }])
      await disconnect()
      return staged[0]
    }

    await interrupt(first, 'before')
    await checkList(a, b)
    expect(await stored(first)).toEqual(a)
    const committed = await interrupt(second, 'after')
    const saved = await stored(second)
    expect(saved).toEqual(committed)
    expect(saved.version).not.toBe(b.version)
    await checkList(a, saved)

    // 另一位获授权成员显式重试，不能覆盖先前已提交的编辑及处理时间。
    currentSession.mockResolvedValue({ tenantId, userId: manager })
    await check(await dismiss(second), 200, { item: visible(saved) })
    expect(await stored(second)).toEqual(saved)
    expect(await stored(first)).toEqual(a)
    const retry = await dismiss(first)
    const repaired = await stored(first)
    expect(repaired).toMatchObject({ id: first, status: 'DISMISSED', resolved_by: manager, resolved_at: expect.any(Date) })
    expect(repaired.version).not.toBe(a.version)
    await check(retry, 200, { item: visible(repaired) })
    await checkList(repaired, saved)
    expect(await stored(second)).toEqual(saved)
    const effects = await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query(
        'SELECT (SELECT count(*)::int FROM asset) AS assets, (SELECT count(*)::int FROM social_post) AS posts, (SELECT count(*)::int FROM render_job) AS renders, (SELECT count(*)::int FROM workflow_run) AS jobs',
      )
    })
    expect(effects.rows).toEqual([{ assets: 0, posts: 0, renders: 0, jobs: 0 }])
    expect(outbound).not.toHaveBeenCalled()
  } finally {
    outbound.mockRestore()
    await t.close()
  }
}, 120_000)
