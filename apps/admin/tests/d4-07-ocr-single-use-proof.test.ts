import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createMerchantSessionInDb } from '@platform/db-repositories/merchant-auth-pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), token: '' }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => (mocks.token ? { value: mocks.token } : undefined) }) }))

import { GET as listContacts } from '@/app/api/crm/contacts/route'
import { POST as scan } from '@/app/api/customers/card-scan/route'
import { POST as save } from '@/app/api/customers/card-scan/save/route'
import { configureAdminAuthBackend } from '@/server/auth'
import { CARD_OCR_PROOF_TTL_MS, signCardOcrProof, verifyCardOcrProof } from '@/server/card-ocr'

const ORIGIN = 'https://merchant.neutral.test'
const image = readFileSync(new URL('./fixtures/card-classic.jpg', import.meta.url))
const fixtureCredential = ['fixture', 'vision', 'not', 'live'].join('-')
type Actor = { tenantId: string; userId: string; token: string }
type ScanResult = { read: boolean; fields: Record<string, string>; ocrToken: string }
type SaveResponse = { status?: string; contactId?: string; reason?: string }

describe('D4-07 atomic single-use OCR proof through authenticated card routes', () => {
  let db: TestDb
  let a: Actor
  let otherUser: Actor
  let b: Actor
  let providerCalls = 0

  async function sql<T extends Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> {
    return db.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(query, params)).rows
    })
  }

  async function createTenant(): Promise<string> {
    const id = randomUUID()
    await sql(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Synthetic fixture','Synthetic fixture','MY','lighting','1.0','ACTIVE')",
      [id, `receipt-${id.slice(0, 8)}`],
    )
    return id
  }

  async function createActor(tenantId: string, role: 'OWNER' | 'ADMIN'): Promise<Actor> {
    const userId = randomUUID()
    const email = `actor-${userId}@fixture.invalid`
    await sql("INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES($1,$2,'Synthetic fixture',now())", [userId, email])
    await sql("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,$3,'ACTIVE')", [tenantId, userId, role])
    const session = await createMerchantSessionInDb(db.db, { userId, email, loginMethod: 'EMAIL_CODE', idleTtlSec: 3600 })
    return { tenantId, userId, token: session.token }
  }

  async function upload(): Promise<ScanResult> {
    const form = new FormData()
    form.set('image', new File([new Uint8Array(image)], 'fixture.jpg', { type: 'image/jpeg' }))
    const response = await scan(new Request(`${ORIGIN}/api/customers/card-scan`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
    expect(response.status).toBe(200)
    const body = (await response.json()) as ScanResult
    expect(body.read).toBe(true)
    expect(body.ocrToken).toBeTruthy()
    expect(body.fields.email).toBe('maya@northstar.invalid')
    return body
  }

  async function submit(body: unknown): Promise<{ http: number; body: SaveResponse }> {
    const response = await save(
      new Request(`${ORIGIN}/api/customers/card-scan/save`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    return { http: response.status, body: (await response.json()) as SaveResponse }
  }

  beforeAll(async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('GOOGLE_VISION_API_KEY', fixtureCredential)
    vi.stubEnv('SESSION_SECRET', ['fixture', 'proof', 'secret'].join('-'))
    db = await createTestDb()
    const tenantId = await createTenant()
    a = await createActor(tenantId, 'OWNER')
    otherUser = await createActor(tenantId, 'ADMIN')
    b = await createActor(await createTenant(), 'OWNER')
    mocks.getDb.mockResolvedValue(createEntryDb(db.appDriver, 'admin'))
    configureAdminAuthBackend({ db: db.db })
    mocks.token = a.token
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe('https://vision.googleapis.com/v1/images:annotate')
        const data = JSON.parse(String(init?.body)) as { requests: Array<{ image: { content: string }; features: Array<{ type: string }> }> }
        expect(data.requests[0]?.features[0]?.type).toBe('DOCUMENT_TEXT_DETECTION')
        expect(Buffer.from(data.requests[0]?.image.content ?? '', 'base64')).toEqual(image)
        providerCalls += 1
        return Response.json({
          responses: [{ fullTextAnnotation: { text: 'MAYA CHEN\nNORTHSTAR LIGHTING LTD\nSales Director\nmaya@northstar.invalid\n+14155550134' } }],
        })
      }),
    )
  }, 90_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await db?.close()
  })

  it('rejects changed and concurrent replays, permits exact normalized replay, and consumes even an already-existing contact receipt', async () => {
    const original = await upload()
    const request = { ...original.fields, country: 'US', fromPhoto: true, ocrToken: original.ocrToken }
    const invalid = await submit({ ...request, email: 'invalid email' })
    expect(invalid.http).toBe(400)
    // The first valid submit may legitimately edit the extracted fields.
    const first = await submit({ ...request, name: 'Maya Chen reviewed' })
    expect(first.http).toBe(201)
    expect(first.body.contactId).toBeTruthy()
    const same = await submit({ ...request, name: ' Maya Chen reviewed ', email: ' MAYA@NORTHSTAR.INVALID ', country: 'us' })
    expect(same).toMatchObject({ http: 200, body: { status: 'exists', contactId: first.body.contactId } })
    const changedName = await submit({ ...request, name: 'Changed after save' })
    expect(changedName).toMatchObject({ http: 409, body: { reason: 'ocr_unverified' } })
    const changedEmail = await submit({ ...request, name: 'Other identity', email: 'other@second.invalid' })
    expect(changedEmail.http).toBe(409)
    expect(await sql('SELECT id,name,email,source FROM contact WHERE tenant_id=$1', [a.tenantId])).toEqual([
      { id: first.body.contactId, name: 'Maya Chen reviewed', email: 'maya@northstar.invalid', source: 'CARD_OCR' },
    ])
    expect(await sql('SELECT id FROM company WHERE tenant_id=$1', [a.tenantId])).toHaveLength(1)
    expect(await sql("SELECT id FROM audit_log WHERE tenant_id=$1 AND action='contact.card_ocr'", [a.tenantId])).toHaveLength(1)

    // Another user in the same tenant and a second tenant cannot consume or replay a proof.
    mocks.token = otherUser.token
    expect((await submit(request)).http).toBe(409)
    mocks.token = b.token
    expect((await submit(request)).http).toBe(409)
    expect(await sql('SELECT id FROM contact WHERE tenant_id=$1', [b.tenantId])).toEqual([])
    mocks.token = a.token

    // Parallel actual saves with one fresh photo receipt and two different identities:
    // exactly one new contact wins, the other is rejected, no second company or audit.
    const concurrent = await upload()
    const shared = { ...concurrent.fields, fromPhoto: true, ocrToken: concurrent.ocrToken }
    const x = { ...shared, name: 'First concurrent', company: 'First concurrent ltd', email: 'first@concurrent-a.invalid' }
    const y = { ...shared, name: 'Second concurrent', company: 'Second concurrent ltd', email: 'second@concurrent-b.invalid' }
    const raced = await Promise.all([submit(x), submit(y)])
    expect(raced.map((result) => result.http).sort()).toEqual([201, 409])
    const winning = raced[0]?.http === 201 ? 0 : 1
    const won = raced[winning]
    const winnerInput = winning === 0 ? x : y
    expect(await submit(winnerInput)).toMatchObject({ http: 200, body: { status: 'exists', contactId: won?.body.contactId } })
    expect(await sql('SELECT id FROM contact WHERE tenant_id=$1', [a.tenantId])).toHaveLength(2)
    expect(await sql('SELECT id FROM company WHERE tenant_id=$1', [a.tenantId])).toHaveLength(2)
    expect(await sql("SELECT id FROM audit_log WHERE tenant_id=$1 AND action='contact.card_ocr'", [a.tenantId])).toHaveLength(2)

    // A new successful scan that deduplicates on an existing email still consumes its own receipt.
    const fresh = await upload()
    const duplicate = { ...fresh.fields, fromPhoto: true, ocrToken: fresh.ocrToken }
    expect(await submit(duplicate)).toMatchObject({ http: 200, body: { status: 'exists', contactId: first.body.contactId } })
    expect(await submit(duplicate)).toMatchObject({ http: 200, body: { status: 'exists', contactId: first.body.contactId } })
    expect((await submit({ ...duplicate, email: 'must-not-create@fixture.invalid' })).http).toBe(409)
    expect(await sql('SELECT id FROM contact WHERE tenant_id=$1', [a.tenantId])).toHaveLength(2)
    // Only a dedupe receipt is recorded; no false contact-created action/provenance.
    expect(await sql("SELECT id FROM audit_log WHERE tenant_id=$1 AND action='contact.card_ocr'", [a.tenantId])).toHaveLength(2)

    const manual = await submit({ name: 'Manual fixture', email: 'manual@fixture.invalid', fromPhoto: false, ocrToken: original.ocrToken })
    expect(manual.http).toBe(201)
    expect(await sql('SELECT source FROM contact WHERE id=$1', [manual.body.contactId])).toEqual([{ source: 'MANUAL' }])
    expect(await sql("SELECT id FROM audit_log WHERE tenant_id=$1 AND action='contact.manual_add'", [a.tenantId])).toHaveLength(1)
    const list = await listContacts(new Request(`${ORIGIN}/api/crm/contacts?page=1`))
    expect(list.status).toBe(200)
    const listBody = JSON.stringify(await list.json())
    expect(listBody).toContain('Maya Chen reviewed')
    expect(listBody).toContain('CARD_OCR')
    expect(providerCalls).toBe(3)
  }, 90_000)

  it('issues distinct tenant/user-scoped proofs even in the same millisecond and rejects tampering or expiry', () => {
    const nowMs = Date.now()
    const claims = { tenantId: a.tenantId, userId: a.userId, nowMs }
    const first = signCardOcrProof(claims)
    const second = signCardOcrProof(claims)
    expect(first).not.toBe(second)
    expect(verifyCardOcrProof(first, claims)).toBe(true)
    expect(verifyCardOcrProof(second, claims)).toBe(true)
    expect(verifyCardOcrProof(first, { ...claims, tenantId: b.tenantId })).toBe(false)
    expect(verifyCardOcrProof(second, { ...claims, userId: otherUser.userId })).toBe(false)
    expect(verifyCardOcrProof(`${first}x`, claims)).toBe(false)
    expect(verifyCardOcrProof(first, { ...claims, nowMs: nowMs + CARD_OCR_PROOF_TTL_MS + 1 })).toBe(false)
  })
})
