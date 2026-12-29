// B2-09: the text the platform writes on a product card is copied to other places and is not marked, so it never
// names a certificate: the badges and the specification table do, and they leave with the certificate.

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { decideCertificateCheckInDb, listCertificateChecksInDb } from '../../ops/src/server/ops-certificate-checks.ts'
import { withoutLapsedCertificates } from '../../renderer/src/certificate-marks.ts'

const ctx = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { listDraftLanguageNotices, triggerExplicitSitePublish } from '@/server/site-releases'
import { openFactEvidenceDb, type Workspace } from './fact-evidence-fixture'

describe('product cards and an ended certificate', () => {
  let env: Awaited<ReturnType<typeof openFactEvidenceDb>>
  let root = ''
  const pages: Record<string, string> = {}
  let ws: Workspace

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'b37-card-'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    env = await openFactEvidenceDb()
    ctx.getDb.mockResolvedValue(env.db)
    ws = await env.workspace('card')
    const { tenantId, userId } = ws.OWNER
    await env.sql('INSERT INTO company_profile (tenant_id) VALUES ($1)', [tenantId])
    const product = (
      await env.sql<{ id: string }>(`INSERT INTO product (tenant_id, slug, name_zh, status) VALUES ($1, 'bay', 'Bay lamp', 'ACTIVE') RETURNING id`, [tenantId])
    )[0]?.id
    const fact = await env.db.asTenant({ ...ws.OWNER, actor: 'MEMBER' }, async (tx) => {
      const res = await tx.query<{ id: string }>(
        `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, status, confirmed_by, confirmed_at)
         VALUES ($1, 'PRODUCT', $2, 'cert_ul', '{"t":"text","text":"UL 1598 listed"}', 'OWNER_INPUT', 'CONFIRMED', $3, now()) RETURNING id`,
        [tenantId, product, userId],
      )
      return res.rows[0]?.id
    })
    const certificate = (
      await env.sql<{ id: string }>(
        `INSERT INTO certificate (tenant_id, scheme_code, cert_number, holder_name, holder_is_self, claim_scope, valid_until, source_file_id, created_by)
         VALUES ($1, 'UL', 'UL-NO-1', 'Card Co', true, 'AS_HOLDER', current_date + 20, $2, $3) RETURNING id`,
        [tenantId, await env.file(ws, 'ul.pdf'), userId],
      )
    )[0]?.id
    await env.sql(
      `INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id, check_status, check_result, checked_at, created_by)
       VALUES ($1, $2, 'CERTIFICATE', $3, 'PASSED', '{}', now(), $4)`,
      [tenantId, fact, certificate, userId],
    )
    await generateOnboardingDraft(env.db, ws.OWNER, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    const out = await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')
    if (!out.ok) throw new Error(JSON.stringify(out))
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.html')))
      pages[file.split(path.sep).slice(3).join('/')] = readFileSync(path.join(root, file), 'utf8')
  }, 180_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await env?.tdb.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('names the certificate nowhere once it is over', () => {
    expect(Object.values(pages).join('')).toContain('UL 1598 listed')
    const left = Object.entries(pages)
      .filter(([, html]) => withoutLapsedCertificates(html, '2099-01-01', new Map()).includes('UL 1598'))
      .map(([file]) => file)
    expect(left).toEqual([])
  })

  it('warns before publishing that a live certificate waiting for its check would leave the site', async () => {
    const before = await listDraftLanguageNotices(env.db, ws.OWNER, 'en')
    expect(before.filter((n) => n.text.includes('UL'))).toEqual([])
    await env.sql(`UPDATE certificate SET issuer = 'Edited' WHERE tenant_id = $1`, [ws.OWNER.tenantId])
    for (const [ui, words] of [
      ['en', 'it leaves the site'],
      ['zh-CN', '会从网站上撤下'],
    ] as const) {
      const notices = await listDraftLanguageNotices(env.db, ws.OWNER, ui)
      expect(notices.some((n) => n.text.includes('UL') && n.text.includes(words))).toBe(true)
    }
    // one that staff refused is hidden already, also after an edit set the check back to waiting
    const staff = (await env.sql<{ id: string }>(`SELECT user_id AS id FROM staff_account LIMIT 1`))[0]?.id as string
    const ops = createEntryDb(env.tdb.appDriver, 'ops')
    const waiting = (await listCertificateChecksInDb(ops, { staffId: staff })).find((c) => c.number === 'UL-NO-1')
    await decideCertificateCheckInDb(ops, { staffId: staff, ref: waiting?.ref, version: waiting?.version, decision: 'REFUSE', reason: 'wrong number' })
    await env.sql(`UPDATE certificate SET issuer = 'Edited again' WHERE tenant_id = $1`, [ws.OWNER.tenantId])
    expect((await listDraftLanguageNotices(env.db, ws.OWNER, 'en')).filter((n) => n.text.includes('UL'))).toEqual([])
    // passed again and edited once more: it is warned about again
    const again = (await listCertificateChecksInDb(ops, { staffId: staff })).find((c) => c.number === 'UL-NO-1')
    await decideCertificateCheckInDb(ops, { staffId: staff, ref: again?.ref, version: again?.version, decision: 'PASS', reason: '' })
    await env.sql(`UPDATE certificate SET issuer = 'Edited last' WHERE tenant_id = $1`, [ws.OWNER.tenantId])
    expect((await listDraftLanguageNotices(env.db, ws.OWNER, 'en')).some((n) => n.text.includes('UL'))).toBe(true)
    const out = await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')
    expect(out).toMatchObject({ ok: true })
    // the new release does not carry it, so there is nothing left to warn about
    expect((await listDraftLanguageNotices(env.db, ws.OWNER, 'en')).filter((n) => n.text.includes('UL'))).toEqual([])
  }, 120_000)
})
