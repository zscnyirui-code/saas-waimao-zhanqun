// B2-09, C6-02: a certification written into page, product or article text needs a checked certificate of the merchant's
// own. Without one the site is not published and the publish checks say which sentence. Real migrations and publishing.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST as marketing } from '@/app/api/r3/marketing/route'
import { CERTIFICATION_SCHEMES, classifyHighRiskCategory } from '@/lib/fact-evidence-rule'
import { articlesNeedingCertificate, certificationClaimsIn, certificationFindings } from '@/server/certification-claims'
import { runPublishRelease } from '@/server/editor-publish'
import { readFactTracking } from '@/server/fact-tracking'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft } from '@/server/pages'
import { listDraftCertificationFindings, rollbackSiteRelease, triggerExplicitSitePublish } from '@/server/site-releases'
import { openFactEvidenceDb, type Workspace } from './fact-evidence-fixture'

const CLAIM = 'Our ETL certified and ISO 14001 certified lights carry CE certified marks.'
const NOTHING = { own: [], partner: [] }

describe('which sentences name a certification with no checked certificate', () => {
  it('finds the reproduced sentence in English and Chinese', () => {
    expect(
      certificationClaimsIn(CLAIM, NOTHING)
        .map((c) => c.name)
        .sort(),
    ).toEqual(['CE', 'ETL', 'ISO 14001'])
    expect(certificationClaimsIn('我们的灯具通过CE认证。', NOTHING).map((c) => c.name)).toContain('CE')
  })
  it('leaves drawings, model numbers and standard numbers alone', () => {
    for (const text of ['ISO view of the housing', 'Model UL-200 and CE-2 housing', 'Glare limits follow EN 12464-1.'])
      expect(certificationClaimsIn(text, NOTHING), text).toEqual([])
  })
  it('accepts a checked certificate of the merchant, and a partner only with the partner wording', () => {
    expect(certificationClaimsIn('CE certified.', { own: ['CE'], partner: [] })).toEqual([])
    expect(certificationClaimsIn('CE certified.', { own: [], partner: ['CE'] })).toHaveLength(1)
    expect(certificationClaimsIn('Manufactured by certified partner (CE).', { own: [], partner: ['CE'] })).toEqual([])
    expect(certificationClaimsIn('Manufactured by certified partner (CE).', NOTHING)).toHaveLength(1)
  })
})

describe('an honest merchant is never locked out, and no scheme slips through', () => {
  const names = (text: string, badge = true) => certificationClaimsIn(text, NOTHING, { badge }).map((c) => c.name)
  it('reads an ambiguous short mark only beside a claim word, in a list of marks, or alone on a badge', () => {
    for (const text of [
      'REACH US TODAY',
      'CE QUE NOUS FAISONS',
      'Housing in UL 94 V-0 plastic.',
      'CE Lighting Sdn Bhd',
      'SGS Lights Ltd',
      'Ce certificat de garantie est joint.',
      'Lieferung bis Freitag.',
      'FDA rules change often.',
    ])
      expect(names(text), text).toEqual([])
    expect(names('CE and RoHS tested')).toContain('CE')
    expect(names('UL Listed driver')).toEqual(['UL'])
    expect(names('Complies with REACH.')).toEqual(['REACH'])
    expect(names('产品通过CE认证')).toEqual(['CE'])
    expect(names('CE-zertifiziert')).toEqual(['CE'])
    for (const text of ['本品有CE標誌。', '附CE 證書。', '產品具備CE認證']) expect(names(text), text).toEqual(['CE'])
    expect(names('本產品沒有CE認證。')).toEqual([])
    expect(names('CE')).toEqual(['CE'])
    expect(names('CE', false)).toEqual([])
  })
  it('lets a plain denial pass', () => {
    for (const text of ['We do not hold a CE mark.', 'There is no CE certificate.', '本产品没有CE认证。', 'This lamp is not UL listed.'])
      expect(names(text), text).toEqual([])
    expect(names('Not only CE certified.')).toEqual(['CE'])
  })
  it('knows the schemes the fact ledger knows, in any spelling', () => {
    const schemes = 'VDE GS WRAS NSF FSC GOTS Halal KC BIS EAC cETLus BRCGS AS9100 Intertek ATEX CSA INMETRO ENEC'.split(' ')
    for (const scheme of schemes) {
      expect(names(`${scheme} certified`), scheme).toHaveLength(1)
      expect(classifyHighRiskCategory({ attributeKey: `x_${scheme.toLowerCase()}`, riskLevel: 'LOW' }), scheme).toBe('certification')
    }
    for (const text of ['ISO-9001 certified', 'iso 9001', 'ce certified', 'rohs compliant', '3C认证']) expect(names(text), text).toHaveLength(1)
    for (const s of CERTIFICATION_SCHEMES) expect(classifyHighRiskCategory({ attributeKey: s.attr, riskLevel: 'LOW' }), s.attr).toBe('certification')
  })
  it("never counts the workspace's own names as a claim", () => {
    const own = { ...NOTHING, names: ['Halal Foods Sdn Bhd', 'ETL-Mark II'] }
    expect(certificationClaimsIn('© 2026 Halal Foods Sdn Bhd', own)).toEqual([])
    expect(certificationClaimsIn('The ETL-Mark II fitting.', own)).toEqual([])
    expect(certificationClaimsIn('Halal certified by Halal Foods Sdn Bhd', own)).toHaveLength(1)
  })
  it('reads the pieces of one formatted paragraph together', () => {
    const rich = { content: { blocks: [{ type: 'p', children: [{ text: 'Our lamps are ' }, { text: 'CE', bold: true }, { text: ' certified.' }] }] } }
    const found = certificationFindings([{ where: { kind: 'page', name: '/' }, locale: 'en', content: rich }], NOTHING, 'en')
    expect(found.map((f) => f.message).join()).toContain('Our lamps are CE certified.')
  })
})

describe('publishing a page with such a sentence', () => {
  let env: Awaited<ReturnType<typeof openFactEvidenceDb>>
  let ws: Workspace
  let root = ''

  const describeHome = (text: string) =>
    env.sql(
      `UPDATE page SET draft_version = draft_version + 1, draft_data = jsonb_set(draft_data, '{locales,en,root,props,description}', to_jsonb($2::text))
        WHERE tenant_id = $1 AND page_type = 'HOME'`,
      [ws.OWNER.tenantId, text],
    )
  const releases = async () => (await env.sql<{ n: number }>('SELECT count(*)::int AS n FROM site_release WHERE tenant_id = $1', [ws.OWNER.tenantId]))[0]?.n

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'b34-claims-'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    env = await openFactEvidenceDb()
    ctx.getDb.mockResolvedValue(env.db)
    ws = await env.workspace('claim-pages')
    ctx.session = ws.OWNER
    await env.sql('INSERT INTO company_profile (tenant_id) VALUES ($1)', [ws.OWNER.tenantId])
    await generateOnboardingDraft(env.db, ws.OWNER, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
  }, 180_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await env?.tdb.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('blocks, names the page, the sentence and the certification, and shows it before publishing', async () => {
    await describeHome(CLAIM)
    const before = await releases()
    const draft = await listDraftCertificationFindings(env.db, ws.OWNER, 'en')
    expect(draft).toHaveLength(1)
    expect(draft[0]).toMatchObject({ severity: 'BLOCKER', code: 'unchecked_certification_claim', fixUrl: '/facts' })
    for (const part of [CLAIM, 'ISO 14001', 'ETL', 'CE', 'page /']) expect(draft[0]?.message).toContain(part)

    const outcome = await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')
    expect(outcome).toMatchObject({ ok: false, code: 'validation_failed', findings: [{ code: 'unchecked_certification_claim' }] })
    expect(await releases()).toBe(before)
  }, 60_000)

  it('publishes once the sentence is gone', async () => {
    await describeHome('Lights for warehouses. ISO view of the housing on request.')
    expect(await listDraftCertificationFindings(env.db, ws.OWNER, 'en')).toEqual([])
    expect(await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')).toMatchObject({ ok: true })
  }, 60_000)

  it('blocks a publish from the page editor too', async () => {
    await describeHome('我们的灯具通过CE认证。')
    const draft = await loadHomeDraft(env.db, ws.OWNER, 'en')
    if (draft.status !== 'ok' || !draft.page) throw new Error('no home draft')
    const before = await releases()
    const result = await runPublishRelease(draft.page, 'en', {
      target: { siteId: draft.siteId, pageId: draft.pageId, expectedDraftVersion: draft.draftVersion },
    })
    expect(result).toMatchObject({ ok: false, code: 'validation_failed' })
    expect(JSON.stringify(result)).toContain('names CE, with no checked certificate')
    expect(await releases()).toBe(before)
  }, 60_000)

  it('leaves a published article off the site while its certification has no standing check, and brings it back', async () => {
    await describeHome('Lights for warehouses.')
    const added = await env.confirmed(ws, 'cert_ce', 'CE certified')
    const file = await env.file(ws, 'ce.pdf')
    await env.sql(
      `INSERT INTO fact_evidence (tenant_id, fact_id, kind, source_file_id, check_status, check_result, checked_at, created_by)
       VALUES ($1, $2, 'TEST_REPORT', $3, 'PASSED', '{}', now(), $4)`,
      [ws.OWNER.tenantId, added, file, ws.OWNER.userId],
    )
    expect(await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')).toMatchObject({ ok: true })

    const form = async (fields: Record<string, string>) => {
      const body = new FormData()
      for (const [k, v] of Object.entries(fields)) body.set(k, v)
      const origin = 'https://admin.neutral-host.test'
      return marketing(new Request(`${origin}/api/r3/marketing`, { method: 'POST', headers: { origin, accept: 'application/json' }, body }))
    }
    const title = 'Choosing high bay lights'
    await form({ action: 'create_article', title, summary: 'For warehouse buyers.', bodyMarkdown: 'Our high bay lights are CE certified.' })
    const articleId = String((await env.sql<{ id: string }>('SELECT id FROM content_hub_article WHERE tenant_id = $1', [ws.OWNER.tenantId]))[0]?.id)
    const published = await form({ action: 'one_click_publish_article', articleId, factIds: added })
    expect(published.status, await published.clone().text()).toBeLessThan(400)
    const onSite = async () =>
      (
        await env.sql<{ found: boolean }>(
          `SELECT v.spec::text LIKE '%' || $2 || '%' AS found FROM site s JOIN site_release r ON r.id = s.current_release_id
             JOIN site_spec_version v ON v.id = r.spec_version_id WHERE s.tenant_id = $1`,
          [ws.OWNER.tenantId, title],
        )
      )[0]?.found
    expect(await onSite()).toBe(true)
    expect(await articlesNeedingCertificate_()).toEqual([])

    const used = async () => (await readFactTracking(env.db, ws.OWNER)).used.find((f) => f.factId === added)
    expect(await used()).toMatchObject({ notShown: false })
    await env.sql("UPDATE fact_evidence SET check_status = 'FAILED' WHERE fact_id = $1", [added])
    expect(await used()).toMatchObject({ notShown: true })
    expect(await articlesNeedingCertificate_()).toMatchObject([{ title, names: expect.arrayContaining(['CE']) }])
    const without = await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')
    expect(without).toMatchObject({ ok: true })
    expect(without.ok && without.leftOut?.join()).toContain(`The article "${title}" was left out`)
    expect(await onSite()).toBe(false)

    await env.sql("UPDATE fact_evidence SET check_status = 'PASSED' WHERE fact_id = $1", [added])
    const draft = await loadHomeDraft(env.db, ws.OWNER, 'en')
    if (draft.status !== 'ok' || !draft.page) throw new Error('no home draft')
    const again = await runPublishRelease(draft.page, 'en', {
      target: { siteId: draft.siteId, pageId: draft.pageId, expectedDraftVersion: draft.draftVersion },
    })
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true })
    expect(await onSite()).toBe(true)
  }, 120_000)

  it('shows no issuer when the merchant recorded none', async () => {
    const factId = await env.confirmed(ws, 'cert_ukca', 'UKCA')
    const file = await env.file(ws, 'ukca.pdf')
    const certificate = (
      await env.sql<{ id: string }>(
        `INSERT INTO certificate (tenant_id, scheme_code, cert_number, holder_name, holder_is_self, claim_scope, valid_until, source_file_id, created_by)
         VALUES ($1, 'UKCA', 'UKCA-9', 'Claim Pages Co', true, 'AS_HOLDER', '2099-01-01', $2, $3) RETURNING id`,
        [ws.OWNER.tenantId, file, ws.OWNER.userId],
      )
    )[0]?.id
    await env.sql(
      `INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id, check_status, check_result, checked_at, created_by)
       VALUES ($1, $2, 'CERTIFICATE', $3, 'PASSED', '{}', now(), $4)`,
      [ws.OWNER.tenantId, factId, certificate, ws.OWNER.userId],
    )
    const release = await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')
    if (!release.ok) throw new Error(JSON.stringify(release))
    const page = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith(path.join('factory', 'index.html')))
      .map((f) => readFileSync(path.join(root, f), 'utf8'))
      .find((html) => html.includes('UKCA-9'))
    expect(page).toBeTruthy()
    expect(page).not.toContain('Self-declaration')
  }, 60_000)

  it("shows the checklist what publishing blocks: a product fact's value, named with its product", async () => {
    const product = (
      await env.sql<{ id: string }>(`INSERT INTO product (tenant_id, slug, name_zh, status) VALUES ($1, 'bay-lamp', 'Bay lamp', 'ACTIVE') RETURNING id`, [
        ws.OWNER.tenantId,
      ])
    )[0]?.id
    const fact = await env.db.asTenant({ ...ws.OWNER, actor: 'MEMBER' }, async (tx) => {
      const res = await tx.query<{ id: string }>(
        `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, status, confirmed_by, confirmed_at)
         VALUES ($1, 'PRODUCT', $2, 'housing_material', '{"t":"text","text":"FDA approved aluminium"}', 'OWNER_INPUT', 'CONFIRMED', $3, now()) RETURNING id`,
        [ws.OWNER.tenantId, product, ws.OWNER.userId],
      )
      return String(res.rows[0]?.id)
    })
    const draft = await listDraftCertificationFindings(env.db, ws.OWNER, 'en')
    expect(draft.map((f) => f.message).join()).toContain('product Bay lamp')
    expect(draft[0]?.fixUrl).toBe('/facts')
    expect(await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')).toMatchObject({ ok: false, findings: draft })
    await env.sql("UPDATE fact SET status = 'SUPERSEDED' WHERE id = $1", [fact])
    expect(await listDraftCertificationFindings(env.db, ws.OWNER, 'en')).toEqual([])
  }, 60_000)

  it('does not bring a refused claim back with a rollback', async () => {
    const factId = await env.confirmed(ws, 'cert_etl', 'ETL certified')
    const file = await env.file(ws, 'etl.pdf')
    await env.sql(
      `INSERT INTO fact_evidence (tenant_id, fact_id, kind, source_file_id, check_status, check_result, checked_at, created_by)
       VALUES ($1, $2, 'TEST_REPORT', $3, 'PASSED', '{}', now(), $4)`,
      [ws.OWNER.tenantId, factId, file, ws.OWNER.userId],
    )
    await describeHome('Our lights are ETL certified.')
    const withClaim = await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')
    if (!withClaim.ok) throw new Error(JSON.stringify(withClaim))
    await describeHome('Lights for warehouses.')
    expect(await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')).toMatchObject({ ok: true })
    await env.sql("UPDATE fact_evidence SET check_status = 'FAILED' WHERE fact_id = $1", [factId])

    const before = await releases()
    const back = await rollbackSiteRelease(env.db, ws.OWNER, withClaim.release.id)
    expect(back).toMatchObject({ ok: false, code: 'validation_failed' })
    expect(JSON.stringify(back)).toContain('Our lights are ETL certified.')
    expect(await releases()).toBe(before)
  }, 90_000)

  const articlesNeedingCertificate_ = () => env.db.asTenant({ ...ws.OWNER, actor: 'MEMBER' }, (tx) => articlesNeedingCertificate(tx, ws.OWNER.tenantId))
})
