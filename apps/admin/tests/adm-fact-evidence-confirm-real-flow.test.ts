// B2-05, B2-06: a fact that needs evidence is confirmed only together with stored evidence. Real routes, real migrations.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { isHighRiskOriginOrCertFact } from '@/app/facts/adjudicate/fact-adjudicate-model'
import { confirmMerchantDraftFact } from '@/server/merchant-catalog-ledger'
import { callFactRoute, openFactEvidenceDb, type Session, type Workspace } from './fact-evidence-fixture'

type StoredEvidenceView = { kind: string; fileName: string | null; reference: string | null; checkStatus: string }
type FactView = { id: string; status: string; riskLevel: string; evidence?: StoredEvidenceView[] }

const REF = 'CO-VN-2026-88901'

describe('confirming a fact that needs evidence', () => {
  let env: Awaited<ReturnType<typeof openFactEvidenceDb>>
  let outsider: Workspace
  let n = 0
  const fresh = () => env.workspace(`evidence-${++n}`)

  const call = async (who: Session, path: string, body?: unknown) => {
    ctx.session = who
    const res = await callFactRoute(path, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) })
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }
  const confirm = (who: Session, factId: string, body: unknown = {}) => call(who, `/api/merchant/facts/${factId}/confirm`, body)
  const withFile = (sourceFileId: string, reference = REF) => ({ evidence: { sourceFileId, reference } })
  const ledger = async (who: Session) => (await call(who, '/api/merchant/facts')).body.items as FactView[]

  beforeAll(async () => {
    env = await openFactEvidenceDb()
    ctx.getDb.mockResolvedValue(env.db)
    outsider = await env.workspace('evidence-outsider')
  }, 180_000)
  afterAll(async () => {
    await env?.tdb.close()
  })

  it('stores the picked file and the number, then confirms, and the ledger still shows both', async () => {
    const ws = await fresh()
    const fileId = await env.file(ws, 'origin-certificate.pdf')
    const created = await call(ws.OWNER, '/api/merchant/facts', {
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'country_of_origin',
      value: { t: 'text', text: 'Made in Vietnam' },
    })
    expect(created.status).toBe(201)
    const { id } = created.body.fact as FactView

    const res = await confirm(ws.OWNER, id, withFile(fileId))
    expect(res.status).toBe(200)
    expect(res.body.fact).toMatchObject({ id, status: 'CONFIRMED' })
    expect(await env.evidence(id)).toEqual([
      {
        tenant_id: ws.OWNER.tenantId,
        kind: 'ORIGIN_PROOF',
        source_file_id: fileId,
        certificate_id: null,
        note: REF,
        check_status: 'PENDING',
        created_by: ws.OWNER.userId,
      },
    ])
    expect((await ledger(ws.OWNER)).find((f) => f.id === id)).toMatchObject({
      status: 'CONFIRMED',
      evidence: [{ kind: 'ORIGIN_PROOF', fileName: 'origin-certificate.pdf', reference: REF, checkStatus: 'PENDING' }],
    })
  })

  it('stores a certificate number with its file without inventing a registered certificate', async () => {
    const ws = await fresh()
    const fileId = await env.file(ws, 'tuv.pdf', 'PENDING') // not scanned yet is not refused
    const id = await env.draft(ws, 'certificate_no', 'TUV-CE-2026-5509')
    expect((await confirm(ws.EDITOR, id, withFile(fileId, 'TUV-CE-2026-5509'))).status).toBe(200)
    const rows = await env.evidence(id)
    expect(rows).toMatchObject([
      { source_file_id: fileId, certificate_id: null, note: 'TUV-CE-2026-5509', check_status: 'PENDING', created_by: ws.EDITOR.userId },
    ])
    expect(['TEST_REPORT', 'REGISTRATION', 'OTHER']).toContain(rows[0]?.kind)
    expect(await env.sql('SELECT 1 FROM certificate WHERE tenant_id = $1', [ws.OWNER.tenantId])).toEqual([])
  })

  it('refuses without evidence, by the same rule the page uses, and leaves ordinary facts alone', async () => {
    const ws = await fresh()
    const keys = ['country_of_origin', 'made_in', 'certificate_no', 'rohs_report', 'export_compliance', 'workshop_summary', 'moq_default', 'housing_material']
    const seen: Record<string, unknown> = {}
    const wanted: Record<string, unknown> = {}
    for (const key of keys) {
      const id = await env.draft(ws, key, 'as stated')
      const needs = isHighRiskOriginOrCertFact({ attributeKey: key, riskLevel: 'MEDIUM' })
      const res = await confirm(ws.OWNER, id)
      seen[key] = [res.status, res.body.reason ?? null, await env.status(id)]
      wanted[key] = needs ? [409, 'evidence_required', 'DRAFT'] : [200, null, 'CONFIRMED']
    }
    expect(seen).toEqual(wanted)
    expect(await env.evidenceTotal(ws)).toBe(0)

    // the server function itself refuses, not only this route
    const direct = await env.draft(ws, 'place_of_origin', 'Vietnam')
    await expect(confirmMerchantDraftFact(env.db, ws.OWNER, direct)).rejects.toMatchObject({ code: 'conflict' })
    expect(await env.status(direct)).toBe('DRAFT')
  })

  it('does not take the file a value was read from as its evidence', async () => {
    const ws = await fresh()
    const id = await env.draft(ws, 'country_of_origin', 'Vietnam', { sourceFileId: await env.file(ws, 'brochure.pdf') })
    expect(await confirm(ws.OWNER, id)).toMatchObject({ status: 409, body: { reason: 'evidence_required' } })
    expect(await env.status(id)).toBe('DRAFT')
  })

  it('refuses a number without a file, a file without a usable number, and stores nothing', async () => {
    const ws = await fresh()
    const fileId = await env.file(ws, 'co.pdf')
    const id = await env.draft(ws, 'country_of_origin', 'Vietnam')
    for (const evidence of [
      { reference: REF },
      { sourceFileId: fileId },
      { sourceFileId: fileId, reference: ' 1 ' },
      { sourceFileId: 'co.pdf', reference: REF },
    ]) {
      expect(await confirm(ws.OWNER, id, { evidence }), JSON.stringify(evidence)).toMatchObject({ status: 400, body: { code: 'invalid_input' } })
    }
    expect(await env.status(id)).toBe('DRAFT')
    expect(await env.evidence(id)).toEqual([])
  })

  it('refuses a file of another workspace and a rejected file, and the current value stays in force', async () => {
    const ws = await fresh()
    const current = await env.confirmed(ws, 'country_of_origin', 'Malaysia')
    const id = await env.draft(ws, 'country_of_origin', 'Vietnam')
    const foreign = await confirm(ws.OWNER, id, withFile(await env.file(outsider, 'theirs.pdf')))
    expect(foreign).toMatchObject({ status: 404, body: { code: 'not_found' } })
    // the answer does not tell that the file exists elsewhere
    expect(await confirm(ws.OWNER, id, withFile('00000000-0000-4000-8000-00000000dead'))).toEqual(foreign)
    expect(await confirm(ws.OWNER, id, withFile(await env.file(ws, 'infected.pdf', 'REJECTED')))).toMatchObject({
      status: 409,
      body: { code: 'conflict', reason: 'evidence_file_rejected' },
    })
    expect(await env.status(id)).toBe('DRAFT')
    expect(await env.status(current)).toBe('CONFIRMED')
    expect(await env.evidence(id)).toEqual([])
  })

  it('offers only usable files of the own workspace', async () => {
    const ws = await fresh()
    const clean = await env.file(ws, 'clean.pdf')
    const waiting = await env.file(ws, 'waiting.pdf', 'PENDING')
    await env.file(ws, 'infected.pdf', 'REJECTED')
    const res = await call(ws.OWNER, '/api/merchant/facts/evidence-files')
    expect(res.status).toBe(200)
    const files = res.body.files as { id: string; fileName: string }[]
    expect(files.map((f) => [f.id, f.fileName]).sort()).toEqual(
      [
        [clean, 'clean.pdf'],
        [waiting, 'waiting.pdf'],
      ].sort(),
    )
    const other = await call(outsider.OWNER, '/api/merchant/facts/evidence-files')
    expect((other.body.files as { id: string }[]).map((f) => f.id)).not.toContain(clean)
  })

  it('answers 404 to another workspace and 403 to SALES, FINANCE and VIEWER, with or without evidence', async () => {
    const ws = await fresh()
    const fileId = await env.file(ws, 'co.pdf')
    const id = await env.draft(ws, 'country_of_origin', 'Vietnam')
    expect((await confirm(outsider.OWNER, id, withFile(await env.file(outsider, 'own.pdf')))).status).toBe(404)
    expect((await confirm(outsider.OWNER, id)).status).toBe(404)
    for (const role of ['SALES', 'FINANCE', 'VIEWER'] as const) {
      expect([role, (await confirm(ws[role], id, withFile(fileId))).status]).toEqual([role, 403])
      expect([role, (await confirm(ws[role], id)).status]).toEqual([role, 403])
      expect([role, (await call(ws[role], '/api/merchant/facts/evidence-files')).status]).toEqual([role, 403])
    }
    expect(await env.status(id)).toBe('DRAFT')
    expect(await env.evidence(id)).toEqual([])
  })

  it('stores one row and one confirmation when the request is sent twice at once and again later', async () => {
    const ws = await fresh()
    const fileId = await env.file(ws, 'co.pdf')
    const id = await env.draft(ws, 'country_of_origin', 'Vietnam')
    const both = await Promise.all([confirm(ws.OWNER, id, withFile(fileId)), confirm(ws.OWNER, id, withFile(fileId))])
    expect(both.map((r) => r.status)).toContain(200)
    await confirm(ws.OWNER, id, withFile(fileId))
    expect(await env.evidence(id)).toHaveLength(1)
    expect(await env.confirmations(id)).toBe(1)
    expect(await env.status(id)).toBe('CONFIRMED')
  })

  it('accepts evidence that is already attached, but not when its file is gone, rejected or found not to match', async () => {
    const ws = await fresh()
    const attach = (factId: string, fileId: string, check = 'PENDING') =>
      env.sql(
        `INSERT INTO fact_evidence (tenant_id, fact_id, kind, source_file_id, note, check_status, checked_at, check_result, created_by)
         VALUES ($1, $2, 'ORIGIN_PROOF', $3, $4, $5, CASE WHEN $5 = 'PENDING' THEN NULL ELSE now() END, CASE WHEN $5 = 'PENDING' THEN NULL ELSE '{}'::jsonb END, $6)`,
        [ws.OWNER.tenantId, factId, fileId, REF, check, ws.OWNER.userId],
      )
    const attached = await env.draft(ws, 'country_of_origin', 'Vietnam')
    await attach(attached, await env.file(ws, 'kept.pdf'))
    expect((await confirm(ws.OWNER, attached)).status).toBe(200)
    expect(await env.evidence(attached)).toHaveLength(1)

    const gone = await env.draft(ws, 'place_of_origin', 'Vietnam')
    const goneFile = await env.file(ws, 'gone.pdf')
    await attach(gone, goneFile)
    await env.sql('DELETE FROM source_file WHERE id = $1', [goneFile])
    const rejected = await env.draft(ws, 'origin_country', 'Vietnam')
    await attach(rejected, await env.file(ws, 'late-virus.pdf', 'REJECTED'))
    const failed = await env.draft(ws, 'made_in', 'Vietnam')
    await attach(failed, await env.file(ws, 'mismatch.pdf'), 'FAILED')
    for (const id of [gone, rejected, failed]) {
      expect(await confirm(ws.OWNER, id)).toMatchObject({ status: 409, body: { reason: 'evidence_required' } })
      expect(await env.status(id)).toBe('DRAFT')
    }
  })

  it('still needs a passed check for a high-risk fact, and says so instead of claiming the evidence was stored', async () => {
    const ws = await fresh()
    const fileId = await env.file(ws, 'award.pdf')
    const id = await env.draft(ws, 'industry_ranking', 'No. 1', { risk: 'HIGH' })
    expect(await confirm(ws.OWNER, id)).toMatchObject({ status: 409, body: { reason: 'evidence_required' } })
    expect(await confirm(ws.OWNER, id, withFile(fileId))).toMatchObject({ status: 409, body: { reason: 'evidence_not_checked' } })
    expect(await env.status(id)).toBe('DRAFT')
    expect(await env.evidence(id)).toEqual([]) // one transaction: refused means nothing kept
    await env.sql(
      `INSERT INTO fact_evidence (tenant_id, fact_id, kind, source_file_id, check_status, checked_at, check_result) VALUES ($1, $2, 'OTHER', $3, 'PASSED', now(), '{}')`,
      [ws.OWNER.tenantId, id, fileId],
    )
    expect((await confirm(ws.OWNER, id)).status).toBe(200)
  })
})
