// `_place` and `_motion` on a block live through everything a merchant does with a page: save and reload, going back to a
// version, a copy of a section or page, an AI edit, a translation, the form settings, Preview and publishing. Real
// migrations, real page functions. A page without them is stored and drawn as it always was.
import { createHash } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { ComponentData, PageData } from '@platform/sitespec'
import type { Config } from '@puckeditor/core'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { demoHomePage } from '../src/app/editor/demo-page'
import { reviewAiProposal } from '../src/editor/ai-edit'
import { withNewIds } from '../src/editor/editor-plugins'
import { buildPuckConfig } from '../src/editor/puck-config'
import { fromPuckData, toPuckData } from '../src/editor/puck-data'
import { thumbnailBlock, thumbnailHtml } from '../src/editor/section-thumbnail'
import {
  compileHistoricalReleaseSnapshotFromDb,
  compileSitePreviewWithPersistedInquirySettings,
  compileSiteReleaseHtmlWithPersistedInquirySettings,
  saveMerchantSiteInquirySettings,
} from '../src/server/c3-inquiry-settings'
import { duplicateSitePage, restorePageVersion } from '../src/server/editor-lifecycle'
import { readInquiryFieldInventory } from '../src/server/inquiry-field-inventory'
import { normalizePageDataForCompile } from '../src/server/merchant-site-compile'
import { createHomeDraft, loadHomeDraft, loadPageDraft, saveDraft } from '../src/server/pages'
import { loadSiteTranslation, savePageTranslation, setSecondLocale } from '../src/server/site-translation'

const seen = vi.hoisted(() => ({ compiled: [] as unknown[] }))
// The real compiler, with a note of what it was given
vi.mock('@platform/renderer/compiler', async (original) => {
  const real = await original<typeof import('@platform/renderer/compiler')>()
  const compileStaticSiteRelease: typeof real.compileStaticSiteRelease = (input, registry) => {
    seen.compiled.push(input)
    return real.compileStaticSiteRelease(input, registry)
  }
  return { ...real, compileStaticSiteRelease }
})

const TODAY = '2026-12-31'
const PLACE = { cols: 2, rows: 3 }
const BOTH = { _place: PLACE, _motion: 'stagger' }
const block = (type: string, id: string, extra: Record<string, unknown> = {}): ComponentData => {
  const def = FULL_BLOCK_REGISTRY.get(type)
  return { type, props: { id, _v: def?.version, ...(structuredClone(def?.defaults) as Record<string, unknown>), ...extra } } as ComponentData
}
const pageOf = (...content: ComponentData[]) => ({ root: { props: { title: 'Home' } }, content }) as PageData
const grid = (own: Record<string, unknown> = {}) =>
  block('Grid', 'g-1', { items: [block('Hero', 'h-1', { headline: 'Lamps', ...own }), block('Hero', 'h-2', { headline: 'Drivers' })], ...own })
const plainPage = () => pageOf(grid(), block('InquiryForm', 'f-1'))
/** On a container, on a block in it, and on the form */
const settledPage = () => pageOf(grid(BOTH), block('InquiryForm', 'f-1', BOTH))

const settingsOf = (page: unknown): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  const visit = (v: unknown): void => {
    if (v === null || typeof v !== 'object') return
    const props = (v as { props?: Record<string, unknown> }).props
    if (props && typeof props.id === 'string' && ('_place' in props || '_motion' in props)) out[props.id] = { _place: props._place, _motion: props._motion }
    for (const child of Object.values(v)) visit(child)
  }
  visit(page)
  return out
}
const ALL = { 'g-1': BOTH, 'h-1': BOTH, 'f-1': BOTH }

let tdb: TestDb
let db: Db
const owner = { tenantId: '', userId: '' }
const outsider = { tenantId: '', userId: '' }
let siteId = ''
let pageId = ''

async function sql<T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, [...params])).rows
  })
}
const idOf = async (text: string, params: readonly unknown[] = []) => String((await sql<{ id: string }>(text, params))[0]?.id)

async function seed(slug: string, who: typeof owner) {
  who.tenantId = await idOf(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'Lumen Export Co Ltd', '流明出口', 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    [slug],
  )
  who.userId = await idOf('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id', [`${slug}@example.test`, 'Owner'])
  await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [who.tenantId, who.userId])
  return idOf("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id", [who.tenantId])
}

async function draft() {
  const loaded = await loadHomeDraft(db, owner, 'en')
  if (loaded.status !== 'ok' || !loaded.page) throw new Error('no home page')
  return { page: loaded.page, version: loaded.draftVersion }
}
async function save(data: unknown, baseVersion?: number) {
  return saveDraft(db, owner, { pageId, locale: 'en', baseVersion: baseVersion ?? (await draft()).version, data, requiredBlockIds: [] })
}
async function mustSave(page: PageData): Promise<number> {
  const saved = await save(toPuckData(page))
  if (!saved.ok) throw new Error(JSON.stringify(saved))
  return saved.draftVersion
}
/** What the static compiler was given for the home page, in one language */
const compiledHome = () => {
  const input = seen.compiled.at(-1) as { site: { pages: { type: string; document: { locales: Record<string, PageData> } }[] } } | undefined
  return input?.site.pages.find((p) => p.type === 'HOME')?.document.locales.en
}

beforeAll(async () => {
  tdb = await createTestDb()
  siteId = await seed('w2-kept', owner)
  await seed('w2-other', outsider)
  db = createEntryDb(tdb.appDriver, 'admin')
  await createHomeDraft(db, owner, siteId, 'en', demoHomePage('en'))
  pageId = await idOf("SELECT id FROM page WHERE tenant_id = $1 AND page_type = 'HOME'", [owner.tenantId])
  await mustSave(plainPage())
}, 120_000)
beforeEach(() => {
  seen.compiled.length = 0
})
afterAll(async () => {
  await tdb?.close()
})

describe('saving', () => {
  it('keeps them for the next visit, on a container, inside it and on the form', async () => {
    await mustSave(settledPage())
    expect(settingsOf((await draft()).page)).toEqual(ALL)
    expect(settingsOf((await loadPageDraft(db, owner, pageId, 'en'))?.page)).toEqual(ALL)
  })

  it('the same save sent twice counts once', async () => {
    const { version } = await draft()
    expect(await save(settledPage(), version)).toEqual({ ok: true, draftVersion: version + 1 })
    expect(await save(plainPage(), version)).toEqual({ ok: false, conflict: true, currentVersion: version + 1 })
    expect(settingsOf((await draft()).page)).toEqual(ALL)
  })

  it('another merchant neither sees nor changes them', async () => {
    const version = await mustSave(settledPage())
    expect(await loadPageDraft(db, outsider, pageId, 'en')).toBeNull()
    const theirs = saveDraft(db, outsider, { pageId, locale: 'en', baseVersion: version, data: plainPage(), requiredBlockIds: [] })
    await expect(theirs).rejects.toMatchObject({ code: 'not_found' })
    expect((await draft()).version).toBe(version)
    expect(settingsOf((await draft()).page)).toEqual(ALL)
  })

  it.each([
    ['_place', { cols: 5 }],
    ['_place', { rows: 0 }],
    ['_place', { cols: 2, left: 1 }],
    ['_motion', 'spin'],
  ])('refuses %s %j, says which block, and leaves the draft alone', async (key, value) => {
    await mustSave(settledPage())
    const { version } = await draft()
    const bad = block('Spacer', 'sp-9', { [key]: value })
    for (const page of [pageOf(...plainPage().content, bad), pageOf(...plainPage().content, block('Section', 's-1', { children: [bad] }))]) {
      const res = await save(page)
      if (res.ok || !('issues' in res)) throw new Error('was not refused')
      expect(res.issues.some((i) => /\/content\/2\b|sp-9/.test(i) && i.includes(key))).toBe(true)
    }
    expect((await draft()).version).toBe(version)
    expect(settingsOf((await draft()).page)).toEqual(ALL)
  })

  it('going back to a version brings them back', async () => {
    const first = await mustSave(settledPage())
    const second = await mustSave(plainPage())
    expect(settingsOf((await draft()).page)).toEqual({})
    expect(await restorePageVersion(db, owner, { pageId, targetVersion: first, baseVersion: second })).toMatchObject({ ok: true })
    expect(settingsOf((await draft()).page)).toEqual(ALL)
  })
})

describe('copies and other hands', () => {
  it('a copy of a section has them under new ids', () => {
    const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', requiredBlockIds: [] }) as Config
    const [copy] = withNewIds([grid(BOTH)] as never, config)
    const child = (copy?.props.items as ComponentData[])[0]
    expect(copy?.props).toMatchObject(BOTH)
    expect(child?.props).toMatchObject(BOTH)
    expect(copy?.props.id).not.toBe('g-1')
    expect(child?.props.id).not.toBe('h-1')
    expect(fromPuckData(pageOf(grid(BOTH), copy as never), FULL_BLOCK_REGISTRY)).toMatchObject({ ok: true })
  })

  it('a copy of the page has them', async () => {
    await mustSave(settledPage())
    const copy = await duplicateSitePage(db, owner, { sourcePageId: pageId, newRoute: '/w2-copy' })
    expect(settingsOf((await loadPageDraft(db, owner, copy.pageId, 'en'))?.page)).toEqual(ALL)
  })

  const review = (ops: unknown, page = settledPage()) =>
    reviewAiProposal(page, { ops, summary: 'x' }, FULL_BLOCK_REGISTRY, { lockedBlockIds: [], requiredBlockIds: [], factBindings: [] })

  it('an AI edit of the words keeps them', () => {
    const res = review([{ op: 'replace', path: '/content/0/props/items/0/props/headline', value: 'New lamps' }])
    if (!res.ok) throw new Error(res.issues.join('\n'))
    expect(JSON.stringify(res.preview)).toContain('New lamps')
    expect(settingsOf(res.preview)).toEqual(ALL)
  })

  it.each([
    ['_place', { cols: 1 }],
    ['_motion', 'none'],
  ])('an AI edit cannot change, add or take away %s', (key, value) => {
    const path = `/content/0/props/items/0/props/${key}`
    const said = `op 0: ${key} is not editable by AI`
    expect(review([{ op: 'replace', path, value }])).toEqual({ ok: false, issues: [said] })
    expect(review([{ op: 'remove', path }])).toEqual({ ok: false, issues: [said] })
    expect(review([{ op: 'add', path, value }], plainPage())).toEqual({ ok: false, issues: [said] })
  })

  it.each(['_place', '_motion'])('an AI edit cannot swap a block for one without %s', (key) => {
    const page = pageOf(block('Hero', 'h-1', { [key]: BOTH[key as keyof typeof BOTH] }), block('InquiryForm', 'f-1'))
    const ops = [
      { op: 'remove', path: '/content/0' },
      { op: 'add', path: '/content/0', value: block('Hero', 'h-1') },
    ]
    expect(review(ops, page)).toEqual({ ok: false, issues: ['op 1: new block id h-1 already exists in the page'] })
  })

  it('a translation carries them over', async () => {
    await mustSave(settledPage())
    await setSecondLocale(db, owner, 'zh-TW')
    const home = (await loadSiteTranslation(db, owner))?.pages.find((p) => p.route === '/')
    if (!home) throw new Error('no home page to translate')
    const values = Object.fromEntries(home.strings.map((s) => [s.key, '譯文']))
    expect(await savePageTranslation(db, owner, { pageKey: home.key, values })).toEqual({ ok: true })
    const target = (await loadPageDraft(db, owner, pageId, 'zh-TW'))?.page
    expect(JSON.stringify(target)).toContain('譯文')
    expect(settingsOf(target)).toEqual(ALL)
  })
})

describe('the form settings, Preview and publishing', () => {
  const form = {
    fields: [
      { key: 'name', labelEn: 'Your name', labelZh: '姓名', required: true },
      { key: 'email', labelEn: 'Email', labelZh: '邮箱', required: true },
      { key: 'message', labelEn: 'Message', labelZh: '内容', required: true },
      { key: 'quantity', labelEn: 'How many', labelZh: '数量', required: true },
    ],
    postSubmitMessageEn: 'Thank you.',
    postSubmitMessageZh: '谢谢。',
  } as const

  it('saving the form settings keeps them, and the list of forms still reads the form', async () => {
    await mustSave(settledPage())
    await saveMerchantSiteInquirySettings(db, owner, { siteId, inquiryForm: form as never })
    expect(settingsOf((await draft()).page)).toEqual(ALL)
    const listed = (await readInquiryFieldInventory(db, owner, siteId, 'en', null)).pages.find((p) => p.pageId === pageId)
    expect(listed).toMatchObject({ scanState: 'CHECKED', forms: [{ blockId: 'f-1' }] })
    const preview = await compileSitePreviewWithPersistedInquirySettings({ db, session: owner, siteId, locale: 'en', today: TODAY })
    expect(preview.html).toContain('How many')
    expect(preview.html).toContain('Lamps')
  })

  it('publishing hands them to the compiler', async () => {
    expect(settingsOf(normalizePageDataForCompile(settledPage()))).toEqual(ALL)
    await mustSave(settledPage())
    const { artifact } = await compileSiteReleaseHtmlWithPersistedInquirySettings({ db, session: owner, siteId, today: TODAY })
    expect(settingsOf(compiledHome())).toEqual(ALL)
    expect(artifact.files['index.html']?.content).toContain('Lamps')
  })

  it('a release from before is compiled with the ones it had', async () => {
    await mustSave(settledPage())
    await compileSiteReleaseHtmlWithPersistedInquirySettings({ db, session: owner, siteId, today: TODAY })
    const given = seen.compiled.at(-1) as { site: { settings: unknown; pages: { id: string; type: string; route: string; document: unknown }[] } }
    const releaseId = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (text: string, params: unknown[]) => (await tx.query<{ id: string }>(text, params)).rows[0]?.id
      const release = await one(
        "INSERT INTO site_release (tenant_id, site_id, settings_snapshot, change_summary, published_by) VALUES ($1, $2, $3::jsonb, '[]'::jsonb, $4) RETURNING id",
        [owner.tenantId, siteId, JSON.stringify(given.site.settings), owner.userId],
      )
      for (const page of given.site.pages) {
        const known = await one('SELECT id FROM page WHERE tenant_id = $1 AND id::text = $2', [owner.tenantId, page.id])
        if (!known)
          await tx.query('INSERT INTO page (id, tenant_id, site_id, route, page_type, draft_data, draft_version) VALUES ($1, $2, $3, $4, $5, $6::jsonb, 1)', [
            page.id,
            owner.tenantId,
            siteId,
            page.route,
            page.type,
            JSON.stringify(page.document),
          ])
        const version = await one(
          "INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id) VALUES ($1, $2, 9000, $3::jsonb, 'USER', $4) RETURNING id",
          [owner.tenantId, page.id, JSON.stringify(page.document), owner.userId],
        )
        await tx.query('INSERT INTO release_page (tenant_id, release_id, page_id, page_version_id, route, page_type) VALUES ($1, $2, $3, $4, $5, $6)', [
          owner.tenantId,
          release,
          page.id,
          version,
          page.route,
          page.type,
        ])
      }
      return String(release)
    })
    await mustSave(plainPage())
    seen.compiled.length = 0
    const { artifact } = await compileHistoricalReleaseSnapshotFromDb({ db, session: owner, releaseId, today: TODAY })
    expect(settingsOf(compiledHome())).toEqual(ALL)
    expect(artifact.files['index.html']?.content).toContain('Lamps')
    await expect(compileHistoricalReleaseSnapshotFromDb({ db, session: outsider, releaseId, today: TODAY })).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('a page without them', () => {
  // Drawn by the code before these settings existed (d778f9436). A change here changes sites that are already live.
  const BEFORE = {
    page: '6b9a245e1b3c0389bfcf7b59812c0c27cc550b43e751c7c0f8307da20905ff8e',
    thumbnail: 'a72dd187a3b302cf9b071ea88216ef9442ccf3cdb37c1300a6adb1c4f20bbbf2',
  }
  const sha = (html: string) => createHash('sha256').update(html).digest('hex')
  const mainOf = async (activePageData: PageData) => {
    const { html } = await compileSitePreviewWithPersistedInquirySettings({ db, session: owner, siteId, locale: 'en', today: TODAY, activePageData })
    const main = /<main[\s\S]*<\/main>/.exec(html)?.[0]
    if (!main) throw new Error('no main in the page')
    return main
  }
  const pictured = () => pageOf(grid(), block('Section', 's-1', { children: [block('Spacer', 'sp-1')] }))

  it('is stored as it was', async () => {
    const page = plainPage()
    const saved = fromPuckData(toPuckData(page), FULL_BLOCK_REGISTRY)
    if (!saved.ok) throw new Error(saved.issues.join('\n'))
    expect(JSON.stringify(saved.page)).toBe(JSON.stringify(page))
    await mustSave(page)
    expect((await draft()).page).toEqual(page)
    expect(JSON.stringify(normalizePageDataForCompile(page))).not.toMatch(/_place|_motion/)
  })

  it('is drawn byte for byte as it was, on the page and in the thumbnail', async () => {
    const main = await mainOf(pictured())
    expect(main).toContain('Lamps')
    expect({ page: sha(main), thumbnail: sha(thumbnailHtml([grid()] as never, 'en')) }).toEqual(BEFORE)
  })

  it('a place outside a Grid draws nothing, on the page and in the thumbnail', async () => {
    const hero = (own: Record<string, unknown> = {}) => block('Hero', 'h-1', { headline: 'Lamps', ...own })
    const inSection = (own: Record<string, unknown> = {}) => pageOf(hero(own), block('Section', 's-1', { children: [block('Spacer', 'sp-1', own)] }))
    expect(await mainOf(inSection({ _place: PLACE }))).toBe(await mainOf(inSection()))
    const thumb = (own: Record<string, unknown>) => thumbnailHtml([thumbnailBlock('Hero', 'en', { content: hero(own).props })] as never, 'en')
    expect(thumb({ _place: PLACE })).toBe(thumb({}))
  })
})
