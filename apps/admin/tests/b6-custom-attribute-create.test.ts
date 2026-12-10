// B6-07: test the merchant creation boundary against real migrations/roles; mock only the session and database factory.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '../src/app/api/catalog/custom-attributes/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const origin = 'https://merchant.example.test'
const uri = origin + '/api/catalog/custom-attributes'
const headers = { origin, 'content-type': 'application/json' }
const action = 'custom_attribute.create'
const sample = { key: 'x_test_weight', names: { 'zh-CN': '独有毛重', en: 'Custom gross weight' }, valueType: 'number', unit: 'kg' }
const send = (body: unknown, h: Record<string, string> = headers, path = uri) =>
  POST(new Request(path, { method: 'POST', headers: h, body: JSON.stringify(body) }))
let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
})

async function fixture(role = 'EDITOR', memberStatus = 'ACTIVE', tenantStatus = 'ACTIVE') {
  const tenantId = randomUUID(),
    userId = randomUUID()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,'Maker','工坊','VN','lighting','1.0',$3)",
      [tenantId, 'attr-' + tenantId.slice(0, 12), tenantStatus],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Editor')", [userId, userId + '@example.test'])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES($1,$2,$3,$4,CASE WHEN $4='SUSPENDED' THEN now() END)", [
      tenantId,
      userId,
      role,
      memberStatus,
    ])
  })
  const signIn = () => currentSession.mockResolvedValue({ tenantId, userId })
  const state = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const rows = (
        await tx.query(
          'SELECT id,key,names,value_type,unit,subject_types,enum_options,risk_level,created_by,adopted_key,adopted_at FROM custom_attribute_def WHERE tenant_id=$1 ORDER BY key',
          [tenantId],
        )
      ).rows
      const audit = (
        await tx.query('SELECT actor_type,actor_id,action,target_type,target_id,metadata FROM audit_log WHERE tenant_id=$1 AND action=$2 ORDER BY id', [
          tenantId,
          action,
        ])
      ).rows
      return { rows, audit }
    })
  return { tenantId, userId, signIn, state }
}
const empty = { rows: [], audit: [] }

describe('B6-07 POST /api/catalog/custom-attributes', () => {
  it('creates a tenant-owned, medium-risk numeric definition; the audit contains only administrative metadata', async () => {
    const a = await fixture(),
      b = await fixture()
    a.signIn()
    const response = await send(sample)
    expect(response.status).toBe(201)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const { id } = await response.json()
    expect(typeof id).toBe('string')
    const state = await a.state()
    expect(state.rows).toEqual([
      {
        id,
        key: sample.key,
        names: sample.names,
        value_type: 'number',
        unit: 'kg',
        subject_types: ['PRODUCT', 'VARIANT'],
        enum_options: null,
        risk_level: 'MEDIUM',
        created_by: a.userId,
        adopted_key: null,
        adopted_at: null,
      },
    ])
    expect(state.audit).toEqual([{ actor_type: 'USER', actor_id: a.userId, action, target_type: 'custom_attribute_def', target_id: id, metadata: {} }])
    expect(await b.state()).toEqual(empty)
  })
  it('supports explicit HIGH and canonical localized enum choices and subject types', async () => {
    const a = await fixture('OWNER')
    a.signIn()
    const enumOptions = [
      { code: 'warm_white', names: { en: 'Warm white', 'zh-CN': '暖白' } },
      { code: 'blue', names: { en: 'Blue' } },
    ]
    const res = await send({ key: 'x_light_color', names: { en: 'Light color' }, valueType: 'enum', enumOptions, subjectTypes: ['PRODUCT'], riskLevel: 'HIGH' })
    expect(res.status).toBe(201)
    expect((await a.state()).rows).toMatchObject([
      { value_type: 'enum', enum_options: enumOptions, unit: null, subject_types: ['PRODUCT'], risk_level: 'HIGH', created_by: a.userId },
    ])
  })
  it('a conflicting duplicate cannot overwrite or add an audit; another tenant may use the same key', async () => {
    const a = await fixture(),
      b = await fixture()
    a.signIn()
    expect((await send(sample)).status).toBe(201)
    const before = await a.state()
    expect((await send({ ...sample, names: { en: 'Different meaning' }, riskLevel: 'HIGH' })).status).toBe(409)
    expect(await a.state()).toEqual(before)
    b.signIn()
    expect((await send({ ...sample, names: { en: 'Another tenant' } })).status).toBe(201)
    expect((await b.state()).rows).toMatchObject([{ key: sample.key, names: { en: 'Another tenant' }, created_by: b.userId }])
    expect(await a.state()).toEqual(before)
  })
  it('requires a session, an active membership with write permission, and a writable tenant', async () => {
    currentSession.mockResolvedValue(null)
    expect((await send(sample)).status).toBe(401)
    expect(getDb).not.toHaveBeenCalled()
    for (const args of [['VIEWER'], ['EDITOR', 'SUSPENDED'], ['OWNER', 'ACTIVE', 'SUSPENDED']]) {
      const a = await fixture(...args)
      a.signIn()
      expect((await send(sample)).status).toBe(403)
      expect(await a.state()).toEqual(empty)
    }
    const a = await fixture(),
      b = await fixture()
    currentSession.mockResolvedValue({ tenantId: b.tenantId, userId: a.userId })
    expect((await send(sample)).status).toBe(403)
    expect(await b.state()).toEqual(empty)
  })
  it('rejects untyped, cross-origin and malformed requests before opening a database connection', async () => {
    const a = await fixture()
    a.signIn()
    expect((await send(sample, { 'content-type': 'application/json' })).status).toBe(403)
    expect((await send(sample, { ...headers, origin: 'https://other.example.test' })).status).toBe(403)
    expect((await send(sample, { ...headers, 'content-type': 'text/plain' })).status).toBe(415)
    expect((await POST(new Request(uri, { method: 'POST', headers, body: '{' }))).status).toBe(400)
    expect((await send(sample, headers, uri + '?tenantId=' + a.tenantId)).status).toBe(400)
    expect(getDb).not.toHaveBeenCalled()
    expect(await a.state()).toEqual(empty)
  })
  it('rejects invalid attributes as a whole without storing input, lowering risk or accepting platform-only fields', async () => {
    const a = await fixture()
    a.signIn()
    const variant = { code: 'warm_white', names: { en: 'Warm white' } }
    for (const patch of [
      { key: 'gross_weight' },
      { key: 'x_Bad Key' },
      { names: {} },
      { names: { en: '  ' } },
      { names: { notALocale: 'X' } },
      { names: { en: 42 } },
      { valueType: 'nonexistent' },
      { valueType: 'text', unit: 'kg' },
      { unit: ' '.repeat(2) },
      { unit: 'x'.repeat(33) },
      { riskLevel: 'LOW' },
      { riskLevel: 'UNKNOWN' },
      { subjectTypes: [] },
      { subjectTypes: ['UNKNOWN'] },
      { enumOptions: [variant] },
      { valueType: 'enum', unit: undefined },
      { valueType: 'enum', unit: undefined, enumOptions: ['warm_white'] },
      { valueType: 'enum', unit: undefined, enumOptions: [variant, variant] },
      { tenantId: randomUUID() },
      { createdBy: a.userId },
      { adoptedKey: 'weight' },
      { adoptedAt: '2025-01-01T00:00:00Z' },
    ])
      expect((await send({ ...sample, ...patch })).status).toBe(400)
    expect(await a.state()).toEqual(empty)
  })
  it('rolls back the definition on audit write failure', async () => {
    const a = await fixture()
    a.signIn()
    await t.admin.exec(
      `ALTER TABLE audit_log ADD CONSTRAINT test_b6_attribute_creation_audit CHECK (tenant_id <> '${a.tenantId}'::uuid OR action <> '${action}') NOT VALID`,
    )
    try {
      const r = await send(sample)
      expect(r.status).toBe(503)
      expect(await r.json()).toEqual({ code: 'external_unavailable' })
      expect(await a.state()).toEqual(empty)
    } finally {
      await t.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT test_b6_attribute_creation_audit')
    }
  })
})
