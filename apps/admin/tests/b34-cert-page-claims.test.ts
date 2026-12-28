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
import { POST as siteRollback } from '@/app/api/site/releases/[releaseId]/rollback/route'
import { parsePublishReleaseOutcome } from '@/app/onboarding/preflight/preflight-done-model'
import { parseRollbackBlockedFindings } from '@/app/site/releases/qa/release-qa-rollback-model'
import { CERTIFICATION_SCHEMES, classifyHighRiskCategory } from '@/lib/fact-evidence-rule'
import { articlesNeedingCertificate, certificationClaimsIn, certificationFindings } from '@/server/certification-claims'
import { runPublishRelease } from '@/server/editor-publish'
import { readFactTracking } from '@/server/fact-tracking'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft } from '@/server/pages'
import { loadF6ContentHubWorkspace } from '@/server/r3-marketing-store'
import { listDraftCertificationFindings, rollbackSiteRelease, triggerExplicitSitePublish } from '@/server/site-releases'
import { openFactEvidenceDb, type Workspace } from './fact-evidence-fixture'

const CLAIM = 'Our ETL certified and ISO 14001 certified lights carry CE certified marks.'
const NOTHING = { own: [], partner: [] }

const found = (text: string, level: 'block' | 'warn', backing: Parameters<typeof certificationClaimsIn>[1] = NOTHING, badge = true) =>
  certificationClaimsIn(text, backing, { badge })
    .filter((c) => c.level === level)
    .map((c) => c.name)

describe('what a sentence says about certifications, at two levels', () => {
  it.each([
    'All lamps have CE and are SGS tested',
    'CE® certified',
    'Lampes certifié CE',
    'Leuchten sind CE-geprüft und CE-konform',
    'Lámparas con certificado CE',
    'Con certificado UL y FCC',
    '产品有CE，具有FDA级材料',
    'CE tested',
    'UL rated',
    'CE (LVD) certificate',
    'LVD/EMC/CE',
    'marquage CE',
    'certificación CE',
    'CE認証取得',
    'CE RoHS UL LED High Bay 150W',
    'ISO 9001 High Bay',
    'High Bay CE marking RoHS',
    'FSC Certified Paperboard',
    'CE',
    'Manufactured by certified partner (CE).',
    'Our ISO 13485 plant.',
    '本品通过CE認證。',
  ])('blocks: %s', (text) => {
    expect(found(text, 'block').length, text).toBeGreaterThan(0)
  })

  it.each([
    'ATEX zone lamps',
    'HACCP kitchen',
    'kosher salt grinder',
    'Line for halal food',
    'RoHS',
    'Not yet CE certified',
    'Do you have a CE certificate? Not yet.',
    '正在申请CE认证',
    'CE marking is not available',
    'CE certificate on request',
    'Lamps for CE markets',
    'Welcome to RoHS Tech',
    'CB',
    'DLC coated blades cut the profile.',
    'SGS inspection before shipment is welcome.',
    'We can help you apply for FCC certification',
  ])('warns and does not block: %s', (text) => {
    const badge = text !== 'CB' && text !== 'RoHS'
    expect([found(text, 'block', NOTHING, badge), found(text, 'warn', NOTHING, badge).length > 0], text).toEqual([[], true])
  })

  it.each([
    'Surface to ISO 2768, screws ISO 4762, bearings ISO 5211, filter ISO 4548.',
    'Screws to ISO 4014, tolerances to ISO 2768.',
    'ISO 6346',
    'Protective Standard Class (e.g., EN ISO 20471 / NFPA 2112)',
    'Glare limits follow EN 12464-1.',
    'Housing in UL 94 V-0 plastic.',
    'ISO view of the housing',
    'Model UL-200 and CE-2 housing',
    'REACH US TODAY',
    'CE QUE NOUS FAISONS',
    'Ce certificat de garantie est joint.',
    'Lieferung bis Freitag.',
    'There is no CE or RoHS certificate.',
    '本产品没有CE认证。',
    'We do not claim FDA approval',
  ])('says nothing: %s', (text) => {
    expect(certificationClaimsIn(text, NOTHING), text).toEqual([])
  })

  it("says nothing about the workspace's own names, wherever they stand whole", () => {
    const own = { ...NOTHING, names: ['KC', 'UL-Listed Lighting', 'Halal Foods', 'CE Lighting Sdn Bhd'] }
    for (const text of ['KC', '© 2026 KC', 'UL-Listed Lighting welcomes you', 'Halal Foods welcomes you', 'CE Lighting Sdn Bhd'])
      expect(certificationClaimsIn(text, own), text).toEqual([])
    expect(found('All lamps are KC certified.', 'block', own)).toEqual(['KC'])
    expect(found('Halal certified by Halal Foods', 'block', own)).toEqual(['Halal'])
  })

  it('knows a company by its name without the legal ending', () => {
    for (const legal of ['CE Lighting Co., Ltd.', 'CE Lighting Sdn Bhd', 'CE Lighting Limited', 'CE Lighting Inc.', 'CE Lighting GmbH']) {
      expect(certificationClaimsIn('Lights from CE Lighting.', { ...NOTHING, names: [legal] }, { badge: false }), legal).toEqual([])
    }
    expect(found('CE Lighting lamps are CE certified.', 'block', { ...NOTHING, names: ['CE Lighting Co., Ltd.'] })).toEqual(['CE'])
  })

  // the walker's sentences and the earlier ones, in one table
  const WORKSPACE = { own: [], partner: [], names: ['KC', 'CE Lighting'] }
  it.each([
    ['Tools with DLC coating', 'warn'],
    ['End mills with DLC coating are sold separately.', 'warn'],
    ['PoE switch with PSE ports', 'warn'],
    ['AC adapter with UL plug', 'warn'],
    ['Trucks with CB radios', 'warn'],
    ['CE certification is not included', 'warn'],
    ['Lamps have CE.', 'block'],
    ['Products with CE, RoHS', 'block'],
    ['Lamps with CE mark', 'block'],
    ['We have CE certification.', 'block'],
    ['产品有CE', 'block'],
    ['Work with KC for your next shop.', 'none'],
    ['We work with KC.', 'none'],
    ['Lights from CE Lighting.', 'none'],
    ['All lamps are KC certified.', 'block'],
    ['ISO/IEC 27001 certified', 'block'],
    ['OEKO-TEX Standard 100 certified', 'block'],
    ['We are an ISO-certified manufacturer', 'warn'],
    ['We have no CE certificate', 'none'],
    ['We do not hold a CE mark.', 'none'],
    ['Not yet CE certified', 'warn'],
    ['CE certificates can be supplied by the buyer', 'warn'],
    ['CE认证可由买家提供', 'warn'],
    ['本产品不含CE认证', 'none'],
    ['不带CE认证', 'none'],
    ['CE certified, supplied by the buyer’s agent', 'block'],
  ])('%s -> %s', (text, level) => {
    const claims = certificationClaimsIn(text, WORKSPACE, { badge: false })
    expect(claims.some((c) => c.level === 'block') ? 'block' : claims.length ? 'warn' : 'none', text).toBe(level)
  })

  it('accepts a checked certificate of the merchant, and a partner only with the partner wording', () => {
    expect(certificationClaimsIn('CE certified.', { own: ['CE'], partner: [] })).toEqual([])
    expect(found('CE certified.', 'block', { own: [], partner: ['CE'] })).toHaveLength(1)
    expect(certificationClaimsIn('Manufactured by certified partner (CE).', { own: [], partner: ['CE'] })).toEqual([])
  })

  it('names the partner that holds the certificate, offers the allowed words, and leads to the place', () => {
    const backing = { own: [], partner: ['ISO 9001'], holders: [{ holder: 'Ningbo Partner Works', schemes: ['ISO 9001'] }] }
    const [finding] = certificationFindings(
      [{ where: { kind: 'page', name: '/', href: '/editor?pageId=1' }, locale: 'en', content: 'We are ISO 9001 certified.' }],
      backing,
      'en',
    )
    expect(finding?.message).toContain('Home page')
    expect(finding?.message).toContain('belongs to Ningbo Partner Works')
    expect(finding?.message).toContain('"Manufactured by certified partner under ISO 9001."')
    expect(finding?.message).not.toContain('with no checked certificate')
    expect(finding?.fixUrl).toBe('/editor?pageId=1')
    expect(certificationClaimsIn('Manufactured by certified partner under ISO 9001.', backing)).toEqual([])
  })

  it('knows the schemes the fact ledger knows, in any spelling', () => {
    const schemes = 'VDE GS WRAS NSF FSC GOTS Halal KC BIS EAC cETLus BRCGS AS9100 Intertek ATEX CSA INMETRO ENEC'.split(' ')
    for (const scheme of schemes) {
      expect(found(`${scheme} certified`, 'block'), scheme).toHaveLength(1)
      expect(classifyHighRiskCategory({ attributeKey: `x_${scheme.toLowerCase()}`, riskLevel: 'LOW' }), scheme).toBe('certification')
    }
    for (const text of ['ISO-9001 certified', 'iso 9001', 'ce certified', 'rohs compliant', '3C认证']) expect(found(text, 'block'), text).toHaveLength(1)
    for (const s of CERTIFICATION_SCHEMES) expect(classifyHighRiskCategory({ attributeKey: s.attr, riskLevel: 'LOW' }), s.attr).toBe('certification')
  })

  it('reads the pieces of one formatted paragraph together, and words each level', () => {
    const rich = { content: { blocks: [{ type: 'p', children: [{ text: 'Our lamps are ' }, { text: 'CE', bold: true }, { text: ' certified.' }] }] } }
    const where = { kind: 'page' as const, name: '/' }
    const [blocker, warning] = certificationFindings(
      [
        { where, locale: 'en', content: rich },
        { where, locale: 'en', content: 'ATEX zone lamps' },
      ],
      NOTHING,
      'en',
    )
    expect(blocker).toMatchObject({ severity: 'BLOCKER', message: expect.stringContaining('Our lamps are CE certified.') })
    expect(warning).toMatchObject({ severity: 'WARNING', code: 'certification_mention' })
    expect(warning?.message).toContain('If this says you hold the certificate, add it on Facts and wait for the check')
    expect(certificationFindings([{ where, locale: 'en', content: rich }], NOTHING, 'en', { rollback: true })[0]?.message).toContain(
      'Edit the page and publish instead',
    )
  })
})

describe('the preflight screen', () => {
  it('keeps the link to the place a finding is about', () => {
    const answer = (fixUrl: string) => {
      const out = parsePublishReleaseOutcome(422, {
        ok: false,
        code: 'validation_failed',
        findings: [{ severity: 'WARNING', code: 'certification_mention', message: 'm', fixUrl }],
      })
      return !out.ok && out.kind === 'validation_failed' ? out.findings[0] : undefined
    }
    for (const href of [
      '/editor?pageId=6a8a0165-d6ad-4ac7-ba41-543c89ab91bb&locale=en',
      '/facts?product=0e884324-2857-4750-ac5d-f76c0bd41e99',
      '/products/new-sku?tab=copy&product=0e884324-2857-4750-ac5d-f76c0bd41e99',
      '/products/catalog',
    ])
      expect(answer(href)).toMatchObject({ severity: 'WARNING', fixHref: href })
    expect(answer('https://elsewhere.test/x')?.fixHref).not.toContain('elsewhere')
  })
})

describe('the rollback refusal', () => {
  it('keeps the same links as the release list', () => {
    for (const fixUrl of [
      '/editor?pageId=6a8a0165-d6ad-4ac7-ba41-543c89ab91bb&locale=en',
      '/facts?product=0e884324-2857-4750-ac5d-f76c0bd41e99',
      '/products/new-sku?tab=copy&product=0e884324-2857-4750-ac5d-f76c0bd41e99',
      '/products/catalog',
    ])
      expect(parseRollbackBlockedFindings({ findings: [{ code: 'unchecked_certification_claim', message: 'm', fixUrl }] })[0]?.fixHref).toBe(fixUrl)
    expect(parseRollbackBlockedFindings({ findings: [{ code: 'x', message: 'm', fixUrl: 'https://elsewhere.test' }] })[0]?.fixHref).toBe('/facts')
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
    expect(draft[0]).toMatchObject({ severity: 'BLOCKER', code: 'unchecked_certification_claim', fixUrl: expect.stringMatching(/^\/editor\?pageId=/) })
    for (const part of [CLAIM, 'ISO 14001', 'ETL', 'CE', 'Home page']) expect(draft[0]?.message).toContain(part)

    const outcome = await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')
    expect(outcome).toMatchObject({ ok: false, code: 'validation_failed', findings: [{ code: 'unchecked_certification_claim' }] })
    expect(await releases()).toBe(before)
  }, 60_000)

  it('publishes once the sentence is gone', async () => {
    await describeHome('Lights for warehouses. ISO view of the housing on request.')
    expect(await listDraftCertificationFindings(env.db, ws.OWNER, 'en')).toEqual([])
    expect(await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')).toMatchObject({ ok: true })
  }, 60_000)

  it('publishes with a warning, and shows it before and after', async () => {
    await describeHome('Lamps for ATEX zones.')
    const draft = await listDraftCertificationFindings(env.db, ws.OWNER, 'en')
    expect(draft).toMatchObject([{ severity: 'WARNING', code: 'certification_mention', fixUrl: expect.stringMatching(/^\/editor\?pageId=[0-9a-f-]{36}/) }])
    const out = await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')
    expect(out).toMatchObject({ ok: true, notices: [{ text: draft[0]?.message, href: draft[0]?.fixUrl }] })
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

    // a mark it only mentions is shown in Marketing and never takes it off the site
    await env.sql("UPDATE content_hub_article SET summary = 'For warehouse buyers. ATEX zones too.' WHERE id = $1", [articleId])
    expect(await articlesNeedingCertificate_()).toEqual([])
    const listed = (await loadF6ContentHubWorkspace(ws.OWNER, 'en')).articles.find((a) => a.id === articleId)
    expect(listed).toMatchObject({ needsCertificate: [], certificateMentions: ['ATEX'] })

    const used = async () => (await readFactTracking(env.db, ws.OWNER)).used.find((f) => f.factId === added)
    expect(await used()).toMatchObject({ notShown: false })
    await env.sql("UPDATE fact_evidence SET check_status = 'FAILED' WHERE fact_id = $1", [added])
    expect(await used()).toMatchObject({ notShown: true })
    expect(await articlesNeedingCertificate_()).toMatchObject([{ title, names: expect.arrayContaining(['CE']) }])
    const without = await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')
    expect(without).toMatchObject({ ok: true })
    expect(without.ok && without.notices?.map((n) => n.text).join()).toContain(`The article "${title}" was left out`)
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
    expect(draft[0]?.fixUrl).toMatch(/^\/facts\?product=[0-9a-f-]{36}$/)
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

    const origin = 'https://admin.neutral-host.test'
    const other = await siteRollback(
      new Request(`${origin}/api/site/releases/x/rollback`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}' }),
      { params: Promise.resolve({ releaseId: withClaim.release.id }) },
    )
    expect(other.status).toBe(422)
    expect(await other.text()).toContain('Our lights are ETL certified.')
    expect(await releases()).toBe(before)
  }, 90_000)

  const articlesNeedingCertificate_ = () => env.db.asTenant({ ...ws.OWNER, actor: 'MEMBER' }, (tx) => articlesNeedingCertificate(tx, ws.OWNER.tenantId))
})
