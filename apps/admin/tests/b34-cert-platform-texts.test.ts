// B2-09: what the platform prints from checked certificates is never a finding, and a partner's certificate is only
// ever shown with its holder.

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const ctx = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { listDraftCertificationFindings, triggerExplicitSitePublish } from '@/server/site-releases'
import { openFactEvidenceDb, type Workspace } from './fact-evidence-fixture'

const HOLDER = 'Bright Factory Ltd'

describe('a full publish with own, partner, expired and taken-back certificates', () => {
  let env: Awaited<ReturnType<typeof openFactEvidenceDb>>
  let ws: Workspace
  let root = ''
  let pages: { file: string; html: string }[] = []

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'b34-platform-'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    env = await openFactEvidenceDb()
    ctx.getDb.mockResolvedValue(env.db)
    ws = await env.workspace('platform-texts')
    const { tenantId, userId } = ws.OWNER
    await env.sql('INSERT INTO company_profile (tenant_id) VALUES ($1)', [tenantId])
    const productId = (
      await env.sql<{ id: string }>(`INSERT INTO product (tenant_id, slug, name_zh, status) VALUES ($1, 'bay', 'Bay lamp', 'ACTIVE') RETURNING id`, [tenantId])
    )[0]?.id as string
    const certificate = async (scheme: string, number: string, holder: string, scope: 'AS_HOLDER' | 'MADE_BY_HOLDER', validUntil: string, check = 'PASSED') => {
      const file = await env.file(ws, `${number}.pdf`)
      const id = (
        await env.sql<{ id: string }>(
          `INSERT INTO certificate (tenant_id, scheme_code, cert_number, holder_name, holder_is_self, claim_scope, valid_until, source_file_id, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [tenantId, scheme, number, holder, scope === 'AS_HOLDER', scope, validUntil, file, userId],
        )
      )[0]?.id as string
      for (const subject of [null, productId]) {
        const factId = await env.db.asTenant({ ...ws.OWNER, actor: 'MEMBER' }, async (tx) => {
          const res = await tx.query<{ id: string }>(
            `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, status, confirmed_by, confirmed_at)
             VALUES ($1, $2, $3, $4, jsonb_build_object('t', 'text', 'text', $5::text), 'OWNER_INPUT', 'CONFIRMED', $6, now()) RETURNING id`,
            [tenantId, subject ? 'PRODUCT' : 'COMPANY', subject, `cert_${scheme.toLowerCase()}`, scheme.replace('ISO9001', 'ISO 9001'), userId],
          )
          return String(res.rows[0]?.id)
        })
        await env.sql(
          `INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id, check_status, check_result, checked_at, created_by)
           VALUES ($1, $2, 'CERTIFICATE', $3, $4, '{}', now(), $5)`,
          [tenantId, factId, id, check, userId],
        )
      }
    }
    await certificate('CE', 'CE-OWN-1', 'Platform Texts Co', 'AS_HOLDER', '2099-01-01')
    await certificate('ISO9001', 'ISO-PARTNER-1', HOLDER, 'MADE_BY_HOLDER', '2099-01-01')
    await certificate('ROHS', 'ROHS-OLD-1', 'Platform Texts Co', 'AS_HOLDER', '2020-01-01')
    await certificate('UL', 'UL-BACK-1', 'Platform Texts Co', 'AS_HOLDER', '2099-01-01', 'FAILED')
    await generateOnboardingDraft(env.db, ws.OWNER, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
  }, 180_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await env?.tdb.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('publishes: nothing the platform printed is a finding', async () => {
    expect((await listDraftCertificationFindings(env.db, ws.OWNER, 'en')).map((f) => f.message)).toEqual([])
    const out = await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')
    expect(out).toMatchObject({ ok: true })
    pages = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.html'))
      .map((file) => ({ file, html: readFileSync(path.join(root, file), 'utf8') }))
    expect(pages.length).toBeGreaterThan(3)
  }, 120_000)

  it("shows the partner's certificate only with the holder's name, and never an expired or taken-back one", () => {
    for (const { file, html } of pages) {
      for (const gone of ['ROHS-OLD-1', 'UL-BACK-1']) expect(html, file).not.toContain(gone)
      if (html.includes('ISO 9001') || html.includes('ISO9001')) expect(html, file).toContain(HOLDER)
    }
  })

  it("gives the catalog the holder of the partner's certificate, in each language", async () => {
    const site = (await env.sql<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1', [ws.OWNER.tenantId]))[0]?.id as string
    const assembled = await assembleMerchantSiteSpecFromDb({ db: env.db, session: ws.OWNER, siteId: site, activeLocale: 'en', storefrontTarget: null })
    expect(assembled.buyerPages?.catalog?.certificationHolders).toEqual({ 'ISO 9001': `Manufactured by certified partner (${HOLDER})` })
    expect(assembled.buyerPages?.localized?.['zh-CN']?.certificationHolders?.['ISO 9001']).toContain(HOLDER)
  })

  it('accepts the sentence the refusal recommends, and still refuses the unqualified one', async () => {
    const describeHome = (text: string) =>
      env.sql(
        `UPDATE page SET draft_version = draft_version + 1, draft_data = jsonb_set(draft_data, '{locales,en,root,props,description}', to_jsonb($2::text))
          WHERE tenant_id = $1 AND page_type = 'HOME'`,
        [ws.OWNER.tenantId, text],
      )
    await describeHome('We are ISO 9001 certified.')
    const [refused] = await listDraftCertificationFindings(env.db, ws.OWNER, 'en')
    expect(refused?.message).toContain(`belongs to ${HOLDER}`)
    const offered = refused?.message.match(/Write "([^"]+)"/)?.[1] as string
    await describeHome(offered)
    expect(await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')).toMatchObject({ ok: true })
  }, 120_000)
})
