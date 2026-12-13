// B7-02: real HTTP handler and migrated DB. Only the logged-in identity and pool are test inputs.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import * as route from '../src/app/api/glossary/do-not-translate/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const url = origin + '/api/glossary/do-not-translate'
const lock = { sourceLocale: 'zh-CN', targetLocale: 'en', sourceTerm: '曜石 AX-72', locked: true }
const unlock = { ...lock, locked: false, target: 'Obsidian AX-72' }
let t: TestDb
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  getDb.mockResolvedValue(t.db)
}, 120_000)
afterAll(async () => {
  await t?.close()
})

async function fixture(status = 'ACTIVE', role = 'EDITOR', suspended = false) {
  const tenantId = randomUUID()
  const userId = randomUUID()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,'Fixture','示例','VN','lighting','1.0',$3)",
      [tenantId, tenantId, status],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [userId, userId + '@example.test'])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES ($1,$2,$3,$4,CASE WHEN $4='SUSPENDED' THEN now() END)", [
      tenantId,
      userId,
      role,
      suspended ? 'SUSPENDED' : 'ACTIVE',
    ])
    await tx.query(
      "INSERT INTO glossary_term(tenant_id,source_locale,source_term,locale,target,do_not_translate) VALUES ($1,'zh-CN',$2,'vi','Other pair',false)",
      [tenantId, lock.sourceTerm],
    )
  })
  const signIn = () => currentSession.mockResolvedValue({ tenantId, userId })
  const state = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const terms = (
        await tx.query(
          'SELECT id,xmin::text AS row_version,source_locale,source_term,locale,target,do_not_translate,origin,updated_at::text AS revision FROM glossary_term WHERE tenant_id=$1 ORDER BY locale,id',
          [tenantId],
        )
      ).rows
      const audit = (
        await tx.query(
          "SELECT actor_type,actor_id,target_type,target_id,metadata FROM audit_log WHERE tenant_id=$1 AND action='glossary.set_lock' ORDER BY id",
          [tenantId],
        )
      ).rows
      return { terms, audit }
    })
  signIn()
  return { tenantId, userId, signIn, state }
}

async function send(value: unknown, status = 200, opts: { origin?: string; type?: string; query?: string; raw?: string } = {}) {
  if (!('POST' in route) || typeof route.POST !== 'function') throw new Error('Missing POST /api/glossary/do-not-translate')
  const request = new Request(url + (opts.query ?? ''), {
    method: 'POST',
    headers: { origin: opts.origin ?? origin, 'content-type': opts.type ?? 'application/json; charset=utf-8' },
    body: opts.raw ?? JSON.stringify(value),
  })
  const response: Response = await route.POST(request)
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toMatch(/\bprivate\b/i)
  expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
  return response.json()
}

describe('B7-02 POST /api/glossary/do-not-translate', () => {
  it('an editor locks the exact source term and ordered pair, GET sees it, and a replay is not a second write', async () => {
    const other = await fixture()
    const a = await fixture()
    const untouched = await other.state()
    const before = await a.state()
    expect(await send(lock)).toEqual({ changed: true })
    const saved = await a.state()
    expect(saved.terms).toHaveLength(2)
    expect(saved.terms[0]).toMatchObject({
      source_locale: 'zh-CN',
      source_term: lock.sourceTerm,
      locale: 'en',
      target: lock.sourceTerm,
      do_not_translate: true,
      origin: 'MERCHANT',
    })
    expect(saved.terms[1]).toEqual(before.terms[0])
    const id = saved.terms[0]?.id
    expect(saved.audit).toEqual([
      {
        actor_type: 'USER',
        actor_id: a.userId,
        target_type: 'GLOSSARY_TERM',
        target_id: id,
        metadata: { sourceLocale: 'zh-CN', targetLocale: 'en', locked: true },
      },
    ])
    expect(await send(lock)).toEqual({ changed: false })
    expect(await a.state()).toEqual(saved)
    const inventory = () => route.GET(new Request(url + '?sourceLocale=zh-CN&targetLocale=en')).then((r) => r.json())
    expect(await inventory()).toEqual({ items: [{ id, sourceTerm: lock.sourceTerm }], nextCursor: null })
    other.signIn()
    expect(await inventory()).toEqual({ items: [], nextCursor: null })
    expect(await other.state()).toEqual(untouched)
  })

  it('onboarding editors can unlock only with an explicit translation; subsequent replay is a no-op', async () => {
    const other = await fixture()
    const a = await fixture('ONBOARDING')
    // Both controls already hold this spelling: never unlock a different locale or another tenant.
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO glossary_term(tenant_id,source_locale,source_term,locale,target,do_not_translate) VALUES ($1,'zh-CN',$3,'fr',$3,true),($2,'zh-CN',$3,'en',$3,true)",
        [a.tenantId, other.tenantId, lock.sourceTerm],
      )
    })
    const peer = await other.state()
    const controls = await a.state()
    expect(await send(lock)).toEqual({ changed: true })
    expect(await send(unlock)).toEqual({ changed: true })
    const saved = await a.state()
    expect(saved.terms[0]).toMatchObject({ locale: 'en', target: unlock.target, do_not_translate: false })
    expect(saved.terms.slice(1)).toEqual(controls.terms)
    expect(saved.audit).toHaveLength(2)
    expect(saved.audit).toEqual(
      expect.arrayContaining(
        [true, false].map((locked) => ({
          actor_type: 'USER',
          actor_id: a.userId,
          target_type: 'GLOSSARY_TERM',
          target_id: saved.terms[0]?.id,
          metadata: { sourceLocale: lock.sourceLocale, targetLocale: lock.targetLocale, locked },
        })),
      ),
    )
    expect(await send(unlock)).toEqual({ changed: false })
    expect(await send({ ...unlock, target: 'A different retry' })).toEqual({ changed: false })
    const response = await route.GET(new Request(url + '?sourceLocale=zh-CN&targetLocale=en'))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ items: [], nextCursor: null })
    expect(await other.state()).toEqual(peer)
    expect(await a.state()).toEqual(saved)
  })

  it.each(['SUSPENDED', 'CLOSED'])('an active editor of a %s tenant cannot lock or unlock', async (status) => {
    const a = await fixture(status)
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("INSERT INTO glossary_term(tenant_id,source_locale,source_term,locale,target,do_not_translate) VALUES ($1,'zh-CN',$2,'en',$2,true)", [
        a.tenantId,
        lock.sourceTerm,
      ])
    })
    const before = await a.state()
    expect(await send({ ...lock, sourceTerm: 'New model' }, 403)).toEqual({ code: 'forbidden' })
    expect(await send(unlock, 403)).toEqual({ code: 'forbidden' })
    expect(await a.state()).toEqual(before)
  })

  it('rejects anonymous users, insufficient roles, inactive members and mismatched tenant membership', async () => {
    const viewer = await fixture('ACTIVE', 'VIEWER')
    const former = await fixture('ACTIVE', 'EDITOR', true)
    const a = await fixture()
    for (const f of [viewer, former, a]) {
      const before = await f.state()
      currentSession.mockResolvedValue({ tenantId: f.tenantId, userId: f === a ? viewer.userId : f.userId })
      expect(await send(lock, 403)).toEqual({ code: 'forbidden' })
      expect(await f.state()).toEqual(before)
    }
    currentSession.mockResolvedValue(null)
    expect(await send(lock, 401)).toEqual({ code: 'unauthenticated' })
  })

  it('rejects invalid shapes and identity overrides without changing either tenant or writing an audit', async () => {
    const b = await fixture()
    const a = await fixture()
    const before = [await a.state(), await b.state()]
    for (const invalid of [
      null,
      [],
      { ...lock, locked: 'true' },
      { ...lock, sourceTerm: ' ' },
      { ...lock, sourceLocale: 'xx' },
      { ...lock, targetLocale: 'zh-CN' },
      { ...lock, tenantId: b.tenantId },
      { ...lock, userId: b.userId },
      { ...lock, note: 'unrecognized' },
      { ...lock, locked: false },
      { ...unlock, target: '  ' },
      { ...lock, target: 'Changed' },
    ])
      await send(invalid, 400)
    expect(await send(lock, 400, { raw: '{' })).toEqual({ code: 'invalid_input' })
    await send(lock, 400, { query: '?tenantId=' + b.tenantId })
    expect([await a.state(), await b.state()]).toEqual(before)
  })

  it('requires same-origin JSON', async () => {
    const a = await fixture()
    const before = await a.state()
    expect(await send(lock, 403, { origin: 'https://other.example.test' })).toEqual({ code: 'forbidden' })
    await send(lock, 403, { origin: '' })
    expect(await send(lock, 415, { type: 'text/plain' })).toEqual({ code: 'invalid_input' })
    expect(await a.state()).toEqual(before)
  })

  it('reads the payload limit in bytes: rejects 4097 without writing but accepts a complete 4096-byte JSON body', async () => {
    const a = await fixture()
    const before = await a.state()
    const raw = JSON.stringify(lock)
    const atLimit = raw + ' '.repeat(4096 - new TextEncoder().encode(raw).byteLength)
    expect(await send(lock, 413, { raw: atLimit + ' ' })).toEqual({ code: 'invalid_input' })
    expect(await a.state()).toEqual(before)
    expect(await send(lock, 200, { raw: atLimit })).toEqual({ changed: true })
    expect((await a.state()).audit).toHaveLength(1)
  })
  it('does not return storage details if the connection fails', async () => {
    const a = await fixture()
    const before = await a.state()
    getDb.mockRejectedValueOnce(new Error('synthetic database failure: ' + lock.sourceTerm))
    expect(await send(lock, 503)).toEqual({ code: 'external_unavailable' })
    expect(await a.state()).toEqual(before)
  })
})
