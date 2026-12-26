// E3-09: the buyer's bank slip through the running storefront server: host routing, the larger body this one path takes,
// the bytes read back from the database and one waiting limit for both slip routes.
import { createHash } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { startStorefrontServer } from '../src/serve.ts'
import type { RunningStorefrontServer } from '../src/server-runtime.ts'

const uid = (n: number) => `e3f00000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT = uid(1)
const OWNER = uid(11)
const PAYOUT = uid(22)
const WIRE = uid(61)
const WIRE_2 = uid(62)
const TOKEN = 'slip-route-token-0000000001'
const TOKEN_2 = 'slip-route-token-0000000002'
const MIB = 1024 * 1024

let tdb: TestDb
let server: RunningStorefrontServer
let host: string

const png = (size: number, seed = 0) => {
  const bytes = Buffer.alloc(size)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed])
  return bytes
}

/** A real HTTP request over TCP, addressed to the shop's host name */
function send(path: string, contentType: string, payload: Buffer): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    let answered = false
    const req = httpRequest(
      `${server.url}${path}`,
      // A connection per request: the server closes on a refused body, and a reused socket would carry the rest of it.
      { method: 'POST', agent: false, headers: { host, 'content-type': contentType, 'content-length': String(payload.length) } },
      (res) => {
        answered = true
        let body = ''
        res.on('data', (chunk) => (body += chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      },
    )
    // The server may answer and close before it has read the whole refused body.
    req.on('error', (error) => {
      if (!answered) reject(error)
    })
    req.end(payload)
  })
}

async function upload(bytes: Buffer, request = WIRE, token = TOKEN, path = '/_api/payments/wire-slip/file') {
  const form = new FormData()
  for (const [key, value] of Object.entries({ buyerToken: token, paymentRequestId: request, currency: 'USD', amountMinor: '100000' })) form.set(key, value)
  form.set('slip', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), 'slip.png')
  const encoded = new Request('http://local.invalid/', { method: 'POST', body: form })
  return send(path, encoded.headers.get('content-type') ?? '', Buffer.from(await encoded.arrayBuffer()))
}

/** The older route: the buyer states where a file is, without sending it */
const claim = (n: number, request: string, token: string) =>
  send(
    '/_api/payments/wire-slip',
    'application/json',
    Buffer.from(
      JSON.stringify({
        buyerToken: token,
        paymentRequestId: request,
        currency: 'USD',
        amountMinor: 100000,
        slipStorageKey: `claimed/${request}/${n}`,
        slipSha256: createHash('sha256').update(String(n)).digest('hex'),
        slipMimeType: 'image/png',
        slipSizeBytes: 64,
      }),
    ),
  )

const asPlatform = <T>(sql: string, params: unknown[]) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
const stored = () =>
  asPlatform<{ size: number; sha: string }>(
    `SELECT octet_length(content) AS size, encode(sha256(content), 'hex') AS sha FROM bank_transfer_slip_file WHERE payment_request_id = $1::uuid`,
    [WIRE],
  )

const seed = (n: number, wire: string, token: string) => `
    INSERT INTO quote (id, tenant_id, kind, currency, payout_account_id) VALUES ('${uid(40 + n)}', '${TENANT}', 'PROFORMA', 'USD', '${PAYOUT}');
    INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
      VALUES ('${TENANT}', '${uid(40 + n)}', 'Panel light', 1, 100000, 'MANUAL');
    UPDATE quote SET status = 'SENT', approved_by = '${OWNER}', valid_until = now() + interval '30 days',
      public_token_hash = sha256(convert_to('${token}', 'UTF8')) WHERE id = '${uid(40 + n)}';
    INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${TENANT}', '${uid(40 + n)}', '{"seller":"x"}');
    SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
    SET CONSTRAINTS quote_issued_has_version DEFERRED;
    INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
      VALUES ('${uid(50 + n)}', '${TENANT}', '${uid(40 + n)}', 'USD', 100000, '[{"seq":1,"kind":"DEPOSIT","label":"Wire","amount_minor":100000}]', '${OWNER}');
    INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference, currency, amount_minor, expires_at, idempotency_key, created_by)
      VALUES ('${wire}', '${TENANT}', '${uid(50 + n)}', '${uid(40 + n)}', 1, 'DEPOSIT', 'Wire', 'BANK_TRANSFER', '${PAYOUT}', 'BT-5H2K7WQ${n}', 'USD', 100000, now() + interval '14 days', 'idem-slip-route-0000${n}', '${OWNER}');`

beforeAll(async () => {
  tdb = await createTestDb({ files: loadMigrations() })
  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
      VALUES ('${TENANT}', 'slip-route', 'Slip Route Ltd', 'Slip', 'VN', 'lighting', '1.0', 'ACTIVE');
    INSERT INTO user_account (id, email, display_name) VALUES ('${OWNER}', 'owner@slip.test', 'Owner');
    INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${TENANT}', '${OWNER}', 'OWNER', 'ACTIVE');
    RESET ROLE;
    SET ROLE app_user;
    SET app.tenant_id = '${TENANT}';
    SET app.user_id = '${OWNER}';
    INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint, created_by, created_mfa_at, cooling_off_until)
      VALUES ('${PAYOUT}', '${TENANT}', 'Slip', 'Test Bank', 'VN', 'USD', '8899', decode(repeat('b2', 40), 'hex'), sha256('slip-bank'::bytea), '${OWNER}', now(), now());
    RESET ROLE;
    ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
    SET ROLE app_platform;
    UPDATE payout_account SET status = 'ACTIVE', created_at = now() - interval '25 hours', cooling_off_until = now() - interval '1 hour',
      activated_at = now() - interval '1 hour', activated_by = '${OWNER}' WHERE id = '${PAYOUT}';
    RESET ROLE;
    ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;
    SET ROLE app_user;
    ${seed(1, WIRE, TOKEN)}
    ${seed(2, WIRE_2, TOKEN_2)}
    RESET ROLE;
    RESET app.tenant_id;
    RESET app.user_id;
  `)

  const runtime = createPlatformBackendRuntime()
  host = runtime.siteEngine.allocatePlatformSubdomain(TENANT, 'slip-route')
  const demo = buildDemoCompileInput()
  const release = createStaticSiteRenderer().compileStaticSiteRelease({ ...demo, tenantId: TENANT, releaseId: 'rel-slip-1', baseUrl: `https://${host}` })
  await runtime.siteEngine.publishStaticRelease({ tenantId: TENANT, releaseId: 'rel-slip-1', trustLevel: 'T2', files: release.files })
  server = await startStorefrontServer({
    port: 0,
    host: '127.0.0.1',
    env: {},
    runtime,
    pgEdge: {
      edgeDb: createEntryDb(tdb.appDriver, 'edge'),
      resolveSiteTarget: ({ hostname, pointer }) => ({
        tenantId: pointer.tenantId,
        siteId: uid(71),
        releaseId: pointer.releaseId,
        canonicalSiteUrl: `https://${hostname}`,
      }),
    },
  })
}, 180_000)

afterAll(async () => {
  await server?.close()
  await tdb?.close()
})

describe('E3-09 slip upload through the storefront server', () => {
  it('takes a 4.9 MB file and keeps its bytes', async () => {
    const bytes = png(Math.floor(4.9 * MIB))
    expect(await upload(bytes)).toMatchObject({ status: 202 })
    expect(await stored()).toEqual([{ size: bytes.length, sha: createHash('sha256').update(bytes).digest('hex') }])
  })

  it('refuses a 5.1 MB file as too large and stores nothing', async () => {
    expect((await upload(png(Math.floor(5.1 * MIB), 1))).status).toBe(413)
    expect(await stored()).toHaveLength(1)
  })

  it('keeps the small body limit on every other path', async () => {
    expect((await upload(png(2 * MIB), WIRE, TOKEN, '/_api/payments/wire-slip')).status).toBe(413)
  })

  it('lets at most three buyer claims wait on a request, whichever route they came through', async () => {
    const statuses: number[] = []
    for (const n of [1, 2, 3, 4, 5]) statuses.push((await claim(n, WIRE_2, TOKEN_2)).status)
    expect(statuses).toEqual([202, 202, 202, 409, 409])
    expect((await upload(png(64, 2), WIRE_2, TOKEN_2)).status).toBe(409)
  })

  it('counts a sent file and named claims together', async () => {
    // The first request holds one file: two more claims fit, the next does not.
    expect([(await claim(6, WIRE, TOKEN)).status, (await claim(7, WIRE, TOKEN)).status, (await claim(8, WIRE, TOKEN)).status]).toEqual([202, 202, 409])
  })

  it('tells the seller once per claim it accepted', async () => {
    const [count] = await asPlatform<{ claims: number; told: number }>(
      `SELECT (SELECT count(*)::int FROM bank_transfer_claim WHERE payment_request_id = $1::uuid) AS claims,
              (SELECT count(*)::int FROM notification WHERE event_type = 'payment.slip_uploaded' AND payload->>'payment_request_id' = $1::uuid::text) AS told`,
      [WIRE_2],
    )
    expect(count).toEqual({ claims: 3, told: 3 })
  })
})
