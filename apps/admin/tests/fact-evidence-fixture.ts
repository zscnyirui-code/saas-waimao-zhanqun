// Shared by the fact-evidence tests: a migrated database, workspaces with every role, uploaded files,
// and a fetch that hands page requests to the real /api/merchant/facts route handlers.
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb } from '../../../packages/db/src/testing'

export const ADMIN_ORIGIN = 'https://admin.neutral-host.test'
const FACT_ROUTES = resolve(dirname(fileURLToPath(import.meta.url)), '../src/app/api/merchant/facts')

export type Session = { tenantId: string; userId: string }
export type Role = 'OWNER' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER'
export type Workspace = Record<Role, Session>
export type EvidenceRow = {
  tenant_id: string
  kind: string
  source_file_id: string | null
  certificate_id: string | null
  note: string | null
  check_status: string
  created_by: string | null
}

type Handler = (request: Request, context: { params: Promise<{ factId: string }> }) => Promise<Response>

/** The route file Next would pick for this address; null when there is none. */
async function factHandler(pathname: string, method: string): Promise<{ handler: Handler; factId: string } | null> {
  const parts = pathname
    .replace(/^\/api\/merchant\/facts\/?/, '')
    .split('/')
    .filter(Boolean)
  const [first = '', action] = parts
  let file = 'route.ts'
  if (first && existsSync(resolve(FACT_ROUTES, first, 'route.ts'))) file = `${first}/route.ts`
  else if (first) file = action ? `[factId]/${action}/route.ts` : '[factId]/route.ts'
  const full = resolve(FACT_ROUTES, file)
  if (!existsSync(full)) return null
  const handler = ((await import(/* @vite-ignore */ full)) as Record<string, Handler | undefined>)[method]
  return handler ? { handler, factId: first } : null
}

export async function callFactRoute(path: string, init?: RequestInit): Promise<Response> {
  const url = new URL(path, ADMIN_ORIGIN)
  const method = (init?.method ?? 'GET').toUpperCase()
  const route = url.pathname.startsWith('/api/merchant/facts') ? await factHandler(url.pathname, method) : null
  if (!route) return Response.json({ code: 'not_found' }, { status: 404 })
  // a browser-like test window drops the Origin header from a real Request
  const request = {
    url: url.href,
    method,
    headers: new Headers({ origin: ADMIN_ORIGIN, 'content-type': 'application/json' }),
    body: init?.body === undefined ? null : new Response(String(init.body)).body,
  } as unknown as Request
  return route.handler(request, { params: Promise.resolve({ factId: route.factId }) })
}

export async function openFactEvidenceDb() {
  const tdb = await createTestDb()
  const db = createEntryDb(tdb.appDriver, 'admin')

  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const one = async (text: string, params: unknown[] = []) => String((await sql<{ id: string }>(text, params))[0]?.id)

  async function workspace(slug: string): Promise<Workspace> {
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    const out = {} as Workspace
    for (const role of ['OWNER', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as const) {
      const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${role.toLowerCase()}@${slug}.test`])
      await one("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE') RETURNING id", [tenantId, userId, role])
      out[role] = { tenantId, userId }
    }
    return out
  }

  const file = (ws: Workspace, fileName: string, scan: 'CLEAN' | 'PENDING' | 'REJECTED' = 'CLEAN') =>
    one(
      `INSERT INTO source_file (tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by, scan_status, scan_reason)
       VALUES ($1, 'PDF', $2, 'application/pdf', 12, $3, $4, $5, $6, $7) RETURNING id`,
      [
        ws.OWNER.tenantId,
        fileName,
        `${randomUUID()}${randomUUID()}`.replaceAll('-', ''),
        `intake/${ws.OWNER.tenantId}/${fileName}`,
        ws.OWNER.userId,
        scan,
        scan === 'REJECTED' ? 'virus found: Test-Signature' : null,
      ],
    )

  const draft = (ws: Workspace, attributeKey: string, text: string, extra: { risk?: string; sourceFileId?: string } = {}) =>
    one(
      `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, source_file_id, risk_level, status)
       VALUES ($1, 'COMPANY', $2, jsonb_build_object('t', 'text', 'text', $3::text), $4, $5, $6, 'DRAFT') RETURNING id`,
      [ws.OWNER.tenantId, attributeKey, text, extra.sourceFileId ? 'EXTRACTED' : 'OWNER_INPUT', extra.sourceFileId ?? null, extra.risk ?? 'MEDIUM'],
    )

  /** A value confirmed before this rule existed. */
  const confirmed = (ws: Workspace, attributeKey: string, text: string) =>
    db.asTenant({ ...ws.OWNER, actor: 'MEMBER' }, async (tx) => {
      const res = await tx.query<{ id: string }>(
        `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
         VALUES ($1, 'COMPANY', $2, jsonb_build_object('t', 'text', 'text', $3::text), 'OWNER_INPUT', 'CONFIRMED', $4, now()) RETURNING id`,
        [ws.OWNER.tenantId, attributeKey, text, ws.OWNER.userId],
      )
      return String(res.rows[0]?.id)
    })

  const status = async (factId: string) => (await sql<{ status: string }>('SELECT status FROM fact WHERE id = $1', [factId]))[0]?.status
  const evidence = (factId: string) =>
    sql<EvidenceRow>(
      `SELECT tenant_id, kind, source_file_id, certificate_id, note, check_status, created_by FROM fact_evidence WHERE fact_id = $1 ORDER BY created_at, id`,
      [factId],
    )
  const evidenceTotal = async (ws: Workspace) =>
    (await sql<{ n: number }>('SELECT count(*)::int AS n FROM fact_evidence WHERE tenant_id = $1', [ws.OWNER.tenantId]))[0]?.n
  const confirmations = async (factId: string) =>
    (await sql<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE action = 'fact.confirm' AND target_id::text = $1", [factId]))[0]?.n

  return { tdb, db, sql, workspace, file, draft, confirmed, status, evidence, evidenceTotal, confirmations }
}
