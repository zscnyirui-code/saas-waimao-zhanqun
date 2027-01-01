// The editor says which blocks and fields are still examples, and after a publish and in preflight the merchant is told
// which pages went out without them. Real migrations, onboarding draft, template switch, publish and releases route.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('@/server/api-http', async (original) => ({ ...(await original<Record<string, unknown>>()), requireApiSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

import { GET } from '@/app/api/releases/route'
import { buildPuckConfig } from '@/editor/puck-config'
import { toPuckData } from '@/editor/puck-data'
import { runPublishRelease } from '@/server/editor-publish'
import { exampleBlockNotices } from '@/server/example-notices'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadTemplateSnapshot, saveSiteTemplate } from '@/server/site-template-switch'
import { FULL_BLOCK_REGISTRY } from '../../renderer/src/extended-blocks.ts'

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>

const asPlatform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

type Field = { label?: string }
type Component = {
  defaultProps: Record<string, unknown>
  resolveFields: (data: { props: Record<string, unknown> }, params: { fields: Record<string, Field> }) => Record<string, Field>
  render: (props: Record<string, unknown>) => React.ReactElement
  fields: Record<string, Field>
}

describe('the editor marks examples', () => {
  const components = (locale: 'en' | 'zh-CN') =>
    buildPuckConfig(FULL_BLOCK_REGISTRY, { locale, contentLocale: 'en', requiredBlockIds: [] }).components as unknown as Record<string, Component>

  it.each([
    ['en', 'Example, not published until you change it'],
    ['zh-CN', '示例内容，修改后才会发布'],
  ] as const)('%s: says so on the field and on the block, and stops once changed', (locale, note) => {
    const hero = components(locale).Hero as Component
    const props = { ...hero.defaultProps, id: 'h1' }
    expect(hero.resolveFields({ props }, { fields: hero.fields }).headline?.label).toContain(note)
    // published with the page's name as its heading, so the block itself carries no note
    expect(renderToStaticMarkup(createElement(() => hero.render(props)))).not.toContain(note)
    const own = { ...props, headline: 'LED panels from our plant', subheadline: 'Made to order' }
    expect(hero.resolveFields({ props: own }, { fields: hero.fields }).headline?.label).not.toContain(note)

    const team = components(locale).TeamGrid as Component
    const example = { ...team.defaultProps, id: 't1' }
    expect(renderToStaticMarkup(createElement(() => team.render(example)))).toContain(note)
  })
})

describe('a container on the canvas', () => {
  it('draws with the slot functions the canvas gives it', () => {
    const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', requiredBlockIds: [] })
    const section = config.components.Section as unknown as Component
    const props = { ...section.defaultProps, id: 's1', children: () => createElement('span', null, 'slot') }
    expect(renderToStaticMarkup(createElement(() => section.render(props)))).toContain('slot')
  })
})

describe('the merchant is told which pages went out without them', () => {
  it('after the publish and in preflight, only when there are any', async () => {
    const shop = { tenantId: randomUUID(), userId: randomUUID() }
    await asPlatform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'marks', 'Marks Lighting', 'marks', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [shop.tenantId],
    )
    await asPlatform("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@marks.test', 'o')", [shop.userId])
    await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
    await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
    env.session = shop
    for (const [key, text] of [
      ['founded_year', '2009'],
      ['factory_area', '12000 square metres'],
    ]) {
      await db.asTenant({ ...shop, actor: 'MEMBER' }, (tx) =>
        tx.query(
          `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
           VALUES ($1, 'COMPANY', $2, jsonb_build_object('t', 'text', 'text', $3::text), 'OWNER_INPUT', 'CONFIRMED', $4, now())`,
          [shop.tenantId, key, text, shop.userId],
        ),
      )
    }
    await generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    const current = await loadTemplateSnapshot(db, shop)
    await saveSiteTemplate(db, shop, current.siteId, {
      themeId: 'lighting-industrial',
      mode: 'switch_template',
      inquiryAccentPreset: 'indigo',
      applyScope: 'draft_only',
      rearrangeBlocks: true,
      publish: false,
      baseUpdatedAt: current.updatedAt,
    })

    const preflight = async () =>
      ((await (await GET(new Request('http://admin.test/api/releases?draftChecks=en'))).json()) as { draftLeftOut: { text: string; href?: string }[] })
        .draftLeftOut
    const aboutExamples = (notices: { text: string; href?: string }[]) => notices.filter((n) => n.text.includes('example'))
    const publish = async () => {
      const [home] = await asPlatform<{ id: string; draft_version: number; en: PageData }>(
        "SELECT id, draft_version, draft_data -> 'locales' -> 'en' AS en FROM page WHERE tenant_id = $1 AND page_type = 'HOME'",
        [shop.tenantId],
      )
      const files = new Map<string, string>()
      const target = {
        siteEngine: {
          validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
          allocatePlatformSubdomain: (_t: string, label: string) => `${label}.sites.neutral-host.test`,
          publishStaticRelease: async (input: { tenantId: string; releaseId: string; files: Record<string, { content: unknown }> }) => {
            for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
            return { storagePrefix: `releases/${input.tenantId}/${input.releaseId}` }
          },
        },
      } as unknown as StorefrontPublishTarget
      const result = await runPublishRelease(toPuckData(home?.en as PageData), 'en', {
        target: { siteId: current.siteId, pageId: home?.id as string, expectedDraftVersion: home?.draft_version as number },
        storefrontTarget: target,
      })
      expect(result).toMatchObject({ ok: true })
      // with or without examples left out, what the merchant confirmed about the company is on the factory page
      expect(files.get('factory/index.html')).toContain('12000 square metres')
      expect(files.get('factory/index.html')).toContain('2009')
      return { files, told: aboutExamples((result as { notices?: { text: string }[] }).notices ?? []) }
    }

    // the sections a template adds go live as they are: nothing is left out of a new site, and nothing is said
    expect(aboutExamples(await preflight())).toEqual([])
    expect((await publish()).told).toEqual([])

    // examples from before, on two pages, that nobody has touched
    const old = { type: 'TeamGrid', props: { ...structuredClone(FULL_BLOCK_REGISTRY.get('TeamGrid')?.defaults), id: 'old-example', _v: 1 } }
    const touched = await asPlatform(
      `UPDATE page SET draft_data = jsonb_insert(draft_data, '{locales,en,content,0}', $2::jsonb), draft_version = draft_version + 1
        WHERE tenant_id = $1 AND page_type IN ('HOME', 'FACTORY') RETURNING id`,
      [shop.tenantId, JSON.stringify(old)],
    )
    expect(touched).toHaveLength(2)
    const told = aboutExamples(await preflight())
    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({ href: '/editor', text: expect.stringContaining('/, /factory.') })
    const second = await publish()
    for (const path of ['index.html', 'factory/index.html']) expect(second.files.get(path)).not.toContain('old-example')
    expect(second.told).toEqual([told[0]])
  }, 120_000)

  it('says nothing for pages the merchant wrote', () => {
    const document = { root: { props: { title: 'Home' } }, content: [] } as unknown as PageData
    expect(exampleBlockNotices([{ route: '/', locale: 'en', document }], 'en')).toEqual([])
  })
})
