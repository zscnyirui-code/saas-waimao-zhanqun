// @vitest-environment happy-dom
// A list and a link inside an entry, edited in the real easy editor, stored by the real save, read back, and on the page buyers
// get. Also a page that the fault had damaged before. Real server functions and migrated tables (PGlite, in the process); only
// the signed-in member, the database handle and the place where files go are supplied by the test.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))

import { saveDraftAction } from '@/app/editor/actions'
import { fromPuckData } from '@/editor/puck-data'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { loadHomeDraft } from '@/server/pages'
import { asPlatform, closeDb, eventually, newShop, openDb, openShop, type Shop, serveRoutes } from './c3-pr2299-review1-shop.ts'
import { click, closeEditor, content, loadParts, select } from './c3-pr2299-window.ts'
import { at, choose, innerList, lineBox, linkKinds, offered, type Path, put, setting } from './w2-entries-kit.ts'
import { ADDRESS, cursor, defOf, type Field, fieldsIn, fieldWith, insert, type Props } from './w2-limits-kit.ts'

const LINES = ['Line A', 'Line B']
const link = (n: number) => ({ kind: 'url', href: `${ADDRESS}old-${n}` })
const entries = (make: (n: number) => object) => [make(1), make(2)]
type Case = { type: string; variant?: string; key: string; field: string; more?: Props; items: object[] }
const LISTS: Case[] = [
  { type: 'ComparisonTable', key: 'rows', field: 'values', items: entries((n) => ({ feature: `Row ${n}`, values: n === 1 ? LINES : ['Other 1', 'Other 2'] })) },
  {
    type: 'Purchase',
    variant: 'buy-box',
    key: 'options',
    field: 'values',
    items: entries((n) => ({ label: `Choice ${n}`, values: n === 1 ? LINES : ['Other 1'] })),
  },
  {
    type: 'Catalog',
    variant: 'filter-sidebar',
    key: 'filterGroups',
    field: 'options',
    items: entries((n) => ({ name: `Filter ${n}`, key: `filter${n}`, options: n === 1 ? LINES : ['Other 1'] })),
  },
  {
    type: 'GlobalTrade',
    variant: 'oem-configurator',
    key: 'configOptions',
    field: 'choices',
    items: entries((n) => ({ label: `Part ${n}`, choices: n === 1 ? LINES : ['Other 1'] })),
  },
  {
    type: 'Showcase',
    variant: 'tabs',
    key: 'tabs',
    field: 'bullets',
    items: entries((n) => ({ label: `Tab ${n}`, heading: `About ${n}`, bullets: n === 1 ? LINES : ['Other 1'] })),
  },
]
const LINKS: Case[] = [
  { type: 'Breadcrumb', key: 'items', field: 'link', items: entries((n) => ({ label: `Step ${n}`, link: link(n) })) },
  { type: 'DownloadList', key: 'items', field: 'link', items: entries((n) => ({ title: `Sheet ${n}`, fileType: 'PDF', link: link(n) })) },
  { type: 'ArticleList', key: 'items', field: 'link', items: entries((n) => ({ title: `Article ${n}`, link: link(n) })) },
  { type: 'CaseStudies', key: 'items', field: 'link', items: entries((n) => ({ title: `Case ${n}`, summary: 'New lamps', results: [], link: link(n) })) },
  {
    type: 'Catalog',
    variant: 'list-view',
    key: 'items',
    field: 'link',
    items: entries((n) => ({ id: `55555555-5555-4555-8555-55555555555${n}`, name: `Lamp ${n}`, link: link(n) })),
  },
  { type: 'OverlayPanel', variant: 'mobile-menu', key: 'items', field: 'link', items: entries((n) => ({ label: `Menu ${n}`, link: link(n) })) },
  { type: 'UtilityMessage', key: 'actions', field: 'link', items: entries((n) => ({ label: `Go ${n}`, link: link(n) })) },
]
const blockOf = ({ type, variant, key, items }: Case, id: string) => {
  const def = defOf(type)
  const props: Props = { ...structuredClone(def.defaults as Props), [key]: items }
  expect(def.props.safeParse(props).error?.issues ?? []).toEqual([])
  return { type, props: { ...props, id, _v: def.version, ...(variant ? { _variant: variant } : {}) } }
}

beforeAll(async () => {
  env.getDb.mockResolvedValue(await openDb())
  await loadParts()
}, 120_000)
afterAll(async () => {
  await closeDb()
})
beforeEach(serveRoutes)
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

/** Puts blocks at the top of the stored home page; `raw` also takes what a save would refuse, as an old page may hold it */
async function shopWith(slug: string, blocks: object[]): Promise<Shop> {
  const shop = await newShop(slug)
  env.session = shop.owner
  await asPlatform(
    `UPDATE page SET draft_version = draft_version + 1, draft_data = jsonb_set(draft_data, '{locales,en,content}', $2::jsonb || (draft_data #> '{locales,en,content}')) WHERE id = $1`,
    [shop.pageId, JSON.stringify(blocks)],
  )
  return shop
}
const draft = async (shop: Shop) => {
  const [row] = await asPlatform<{ version: number; page: PageData }>(
    "SELECT draft_version AS version, draft_data #> '{locales,en}' AS page FROM page WHERE id = $1",
    [shop.pageId],
  )
  if (!row) throw new Error('no page')
  return { ...row, props: (n: number) => (row.page.content[n] as { props: Props }).props }
}
async function save(shop: Shop) {
  const { version } = await draft(shop)
  await click([...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === 'Save draft'))
  await eventually(async () => (await draft(shop)).version > version, 'the save')
}
async function publish(shop: Shop): Promise<string> {
  const now = await loadHomeDraft(await env.getDb(), shop.owner, 'en')
  if (now.status !== 'ok' || !now.page) throw new Error('no draft')
  const files = new Map<string, string>()
  const storefrontTarget = {
    siteEngine: {
      validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
      allocatePlatformSubdomain: (_tenant: string, label: string) => `${label}.sites.neutral-host.test`,
      publishStaticRelease: async (input: { releaseId: string; files: Record<string, { content: unknown }> }) => {
        for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
        return { storagePrefix: `releases/${input.releaseId}` }
      },
    },
  } as unknown as StorefrontPublishTarget
  const target = { siteId: now.siteId, pageId: now.pageId, expectedDraftVersion: now.draftVersion }
  expect(await runPublishRelease(now.page, 'en', { target, storefrontTarget })).toMatchObject({ ok: true })
  return files.get('index.html') ?? ''
}
const write = async (field: Field, text: string) => {
  await cursor(field, 'all')
  await insert(field, text)
}
/** The stored block is the one from before with this one place changed */
const expectOnly = async (shop: Shop, n: number, before: Props, place: Path, now: unknown) => {
  const props = (await draft(shop)).props(n)
  expect(at(props, place)).toEqual(now)
  expect(props).toEqual(JSON.parse(JSON.stringify(put(before, place, now))))
}

it('inner lists: changed and added to, stored, read back and on the page', { timeout: 120_000 }, async () => {
  const shop = await shopWith(
    'inner-lists',
    LISTS.map((one, n) => blockOf(one, `list-${n}`)),
  )
  const before = await draft(shop)
  await openShop(shop)
  for (const [n, { key }] of LISTS.entries()) {
    await select(n)
    await write(await lineBox(await innerList(key, LINES), 0), `Typed ${n}`)
    await click(offered(await innerList(key, [`Typed ${n}`]), 'add').at(-1))
    await write(await lineBox(await innerList(key, [`Typed ${n}`]), 2), `Added ${n}`)
  }
  await save(shop)
  for (const [n, { key, field }] of LISTS.entries()) await expectOnly(shop, n, before.props(n), [key, 0, field], [`Typed ${n}`, 'Line B', `Added ${n}`])

  await closeEditor()
  await openShop(shop)
  for (const [n, { key }] of LISTS.entries()) {
    await select(n)
    await innerList(key, [`Typed ${n}`, 'Line B', `Added ${n}`])
  }
  const html = await publish(shop)
  for (const n of LISTS.keys()) for (const words of [`Typed ${n}`, `Added ${n}`]) expect(html).toContain(words)
  expect(html).not.toContain('Line A')
})

it('inner links: a new address and another kind of target, stored, read back and on the page', { timeout: 120_000 }, async () => {
  const shop = await shopWith(
    'inner-links',
    LINKS.map((one, n) => blockOf(one, `link-${n}`)),
  )
  const before = await draft(shop)
  await openShop(shop)
  for (const [n, { key }] of LINKS.entries()) {
    await select(n)
    await write(fieldWith(`${ADDRESS}old-1`, setting(key)), `${ADDRESS}new-${n}`)
    await choose(linkKinds(key)[1], 'inquiry')
  }
  await save(shop)
  for (const [n, { key }] of LINKS.entries()) {
    const href = `${ADDRESS}new-${n}`
    await expectOnly(shop, n, put(before.props(n), [key, 1, 'link'], { kind: 'inquiry' }), [key, 0, 'link'], { kind: 'url', href })
  }
  await closeEditor()
  await openShop(shop)
  for (const [n, { key }] of LINKS.entries()) {
    await select(n)
    expect(linkKinds(key).map((one) => one.value)).toEqual(['url', 'inquiry'])
    fieldWith(`${ADDRESS}new-${n}`, setting(key))
  }
  const html = await publish(shop)
  for (const n of LINKS.keys()) expect(html).toContain(`href="${ADDRESS}new-${n}"`)
  expect(html).not.toContain('old-2')
})

it('a page that the fault had damaged is put right in the panel, and then it can be saved and published', { timeout: 120_000 }, async () => {
  const [table, , , , tabs] = LISTS as [Case, Case, Case, Case, Case]
  const files = LINKS[1] as Case
  const damaged = [table, tabs, files].map((one, n) => {
    const block = blockOf(one, `broken-${n}`)
    return { ...block, props: put(block.props, [one.key, 0, one.field], `Broken ${n}`) }
  })
  const shop = await shopWith('damaged', damaged)
  const before = await draft(shop)
  expect(fromPuckData(before.page, FULL_BLOCK_REGISTRY).ok).toBe(false)
  await openShop(shop)
  expect(JSON.stringify(content()[0]?.props)).toContain('Broken 0')
  for (const [n, { key, field }] of [table, tabs, files].entries()) {
    await select(n)
    const shown = [setting(key).textContent ?? '', ...fieldsIn(setting(key)).map((box) => box.value)].join('\n')
    expect(shown).toContain(`Broken ${n}`)
    if (field === 'link') {
      await choose(linkKinds(key)[0], 'url')
      await write(fieldsIn(setting(key)).find((box) => box.type === 'url') as Field, `${ADDRESS}right`)
      continue
    }
    const list = () =>
      [...setting(key).querySelectorAll<HTMLElement>('[role="group"], fieldset')].find(
        (one) => offered(one, 'add').length > 0 && !one.textContent?.includes('Other 1'),
      ) as HTMLElement
    if (!list()) throw new Error('the broken list has no way to add a line')
    if (list().querySelectorAll('[data-dnd-container] > div').length === 0) await click(offered(list(), 'add').at(-1))
    await write(await lineBox(list(), 0), `Right ${n}`)
  }
  await save(shop)
  await expectOnly(shop, 0, before.props(0), ['rows', 0, 'values'], ['Right 0'])
  await expectOnly(shop, 1, before.props(1), ['tabs', 0, 'bullets'], ['Right 1'])
  await expectOnly(shop, 2, before.props(2), ['items', 0, 'link'], { kind: 'url', href: `${ADDRESS}right` })
  const html = await publish(shop)
  for (const words of ['Right 0', 'Right 1', `href="${ADDRESS}right"`]) expect(html).toContain(words)
})

it('the same save sent twice counts once, and another shop can neither read nor change the lists', async () => {
  const mine = await shopWith('mine', [blockOf(LISTS[0] as Case, 'table')])
  const before = await draft(mine)
  const next = put(before.page, ['content', 0, 'props', 'rows', 0, 'values'], ['Once'])
  const other = await newShop('other')
  env.session = other.owner
  expect(await saveDraftAction(mine.pageId, 'en', before.version, next as never)).toEqual({ ok: false, issues: ['page not found'] })
  expect((await draft(mine)).version).toBe(before.version)
  const theirs = await loadHomeDraft(await env.getDb(), other.owner, 'en')
  expect(JSON.stringify(theirs)).not.toContain('Line A')

  env.session = mine.owner
  expect(await saveDraftAction(mine.pageId, 'en', before.version, next as never)).toMatchObject({ ok: true, draftVersion: before.version + 1 })
  expect(await saveDraftAction(mine.pageId, 'en', before.version, next as never)).toMatchObject({ ok: false, conflict: true })
  await expectOnly(mine, 0, before.props(0), ['rows', 0, 'values'], ['Once'])
  expect((await draft(mine)).version).toBe(before.version + 1)
})
