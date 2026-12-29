// B3 / C1: a specification the merchant added by hand reads on public pages as the name the merchant typed, never as
// its stored key. Real generate and publish.

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { contrastRatio } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { publishReleaseAction } from '@/app/editor/publish-action'
import { factLabel } from '@/server/marketing-evidence'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'

type Row = { label: string; value: unknown }
type Doc = { content: { type: string; props: { id: string; source?: { rows?: Row[] } } }[] }

describe('names of specifications the merchant added', () => {
  let tdb: TestDb
  let root: string
  let who: { tenantId: string; userId: string }
  const facts: Record<string, string> = {}

  const sql = <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const one = async (text: string, params: unknown[] = []) => String((await sql<{ id: string }>(text, params))[0]?.id)

  // the fact ledger only takes a confirmation from the signed-in member himself
  const confirm = (text: string, params: unknown[]) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [params[0], params[3]])
      return String((await tx.query<{ id: string }>(text, params)).rows[0]?.id)
    })

  const about = async () =>
    (
      await sql<{ id: string; v: number; draft: { locales: Record<string, Doc> } }>(
        "SELECT id, draft_version AS v, draft_data AS draft FROM page WHERE tenant_id = $1 AND page_type = 'ABOUT'",
        [who.tenantId],
      )
    )[0] as { id: string; v: number; draft: { locales: Record<string, Doc> } }
  const rowsOf = (doc: Doc | undefined) => doc?.content.find((b) => b.props.id === 'company-facts')?.props.source?.rows ?? []
  const labelsOf = (doc: Doc | undefined) =>
    rowsOf(doc)
      .map((r) => r.label)
      .sort()

  async function html(dir = root): Promise<Map<string, string>> {
    const out = new Map<string, string>()
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) for (const [k, v] of await html(file)) out.set(k, v)
      else if (file.endsWith('.html')) out.set(file, await readFile(file, 'utf8'))
    }
    return out
  }
  // the newest release's page wins: releases are written to their own directories
  const companyPages = async (lang: 'en' | 'zh-CN') =>
    [...(await html())].filter(
      ([file]) => file.endsWith(lang === 'en' ? '/company/index.html' : '/zh-CN/company/index.html') && (lang !== 'en' || !file.includes('/zh-CN/')),
    )

  const publish = async () => {
    const page = await about()
    const site = await one('SELECT id FROM site WHERE tenant_id = $1', [who.tenantId])
    const out = await publishReleaseAction(page.draft.locales.en as never, 'en', { siteId: site, pageId: page.id, expectedDraftVersion: page.v })
    expect(out, JSON.stringify(out)).toMatchObject({ ok: true })
  }

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'spec-labels-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'sites.neutral-host.test')
    resetDefaultStorefrontPublishBundle()
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('harbor', 'Harbor Lighting Co., Ltd.', 'Harbor Tools', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    const userId = await one("INSERT INTO user_account (email, display_name) VALUES ('owner@harbor.test', 'Owner') RETURNING id")
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
    await sql(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en','zh-CN'])`, [tenantId])
    who = { tenantId, userId }
    for (const [key, names, value] of [
      ['x_ip_rating', { en: 'IP rating', 'zh-CN': '防护等级' }, { t: 'text', text: 'IP65' }],
      ['x_power', { en: 'Power' }, { t: 'text', text: '50 W' }],
    ] as const) {
      await sql(
        `INSERT INTO custom_attribute_def (tenant_id, created_by, key, names, subject_types, value_type, risk_level)
         VALUES ($1, $2, $3, $4::jsonb, ARRAY['COMPANY'], 'text', 'LOW')`,
        [tenantId, userId, key, JSON.stringify(names)],
      )
      facts[key] = await confirm(
        `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
         VALUES ($1, 'COMPANY', $2, $3::jsonb, 'OWNER_INPUT', 'CONFIRMED', $4, now()) RETURNING id`,
        [tenantId, key, JSON.stringify(value), userId],
      )
    }
    mocks.session.mockResolvedValue(who)
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    resetDefaultStorefrontPublishBundle()
    await tdb?.close()
    await rm(root, { recursive: true, force: true })
  })

  it('generates the company table with the typed names, per language', async () => {
    await generateOnboardingDraft(await mocks.getDb(), who, { builtinThemeId: 'lighting-studio' } as never)
    const page = await about()
    expect(labelsOf(page.draft.locales.en)).toEqual(['IP rating', 'Power'])
    expect(labelsOf(page.draft.locales['zh-CN'])).toEqual(['Power', '防护等级'])
  })

  it('publishing repairs a draft that holds the stored keys and leaves the merchant own wording', async () => {
    const page = await about()
    const stale = structuredClone(page.draft)
    for (const doc of Object.values(stale.locales)) {
      for (const row of rowsOf(doc)) {
        const power = (row.value as { $fact: string }).$fact === facts.x_power
        row.label = power ? 'Rated output (our test)' : 'x ip rating'
      }
    }
    await sql('UPDATE page SET draft_data = $1::jsonb, draft_version = draft_version + 1 WHERE id = $2', [JSON.stringify(stale), page.id])
    await publish()
    const en = (await companyPages('en')).map(([, text]) => text).join('\n')
    const zh = (await companyPages('zh-CN')).map(([, text]) => text).join('\n')
    expect(en).toContain('IP rating')
    expect(zh).toContain('防护等级')
    for (const text of [en, zh]) {
      expect(text).toContain('Rated output (our test)')
      expect(text).not.toMatch(/x ip rating|x power/i)
    }
  })

  // buyer pages set eyebrow labels and links in the brand colour: on a light page an amber brand is unreadable there
  it('brand-coloured labels on the buyer pages reach 4.5:1, and buttons keep the brand colour', async () => {
    const buyerPages = async () =>
      [...(await html())].filter(([file]) => /\/(quote|privacy-center)\/index\.html$/.test(file) && !file.includes('/zh-CN/')).map(([, text]) => text)
    const wear = async (primary: string) => {
      await sql("UPDATE site SET settings = jsonb_set(settings, '{theme,overrides}', $1::jsonb) WHERE tenant_id = $2", [
        JSON.stringify({ color: { primary, onPrimary: '#000000', background: '#ffffff', surface: '#ffffff', text: '#111827' } }),
        who.tenantId,
      ])
      await rm(root, { recursive: true, force: true })
      resetDefaultStorefrontPublishBundle()
      await publish()
      return buyerPages()
    }
    const rule = /a, \.bt-eyebrow, \.bcp-footer-link, \.bcp-footer-cookie-btn \{ color: (#[0-9a-f]{6}); \}/

    const amber = await wear('#f59e0b')
    expect(amber.length).toBeGreaterThanOrEqual(2)
    for (const page of amber) {
      expect(page).toContain('--bt-primary: #f59e0b;')
      const label = rule.exec(page)?.[1] ?? '#ffffff'
      expect(contrastRatio(label, '#ffffff')).toBeGreaterThanOrEqual(4.5)
    }

    // a colour that already reads adds nothing to the page
    for (const page of await wear('#1d4ed8')) expect(page).not.toMatch(rule)
  })

  it('other places that only have the key never show its prefix', () => {
    expect(factLabel('x_power')).toBe('Power')
  })
})
