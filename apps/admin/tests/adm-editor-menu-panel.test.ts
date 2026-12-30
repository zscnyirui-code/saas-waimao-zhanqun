// @vitest-environment happy-dom
// The header and footer menu panel of the page editor, on the real server functions and migrated tables: what the merchant
// edits here is what the built site shows. Only the signed-in member and the database handle are supplied by the test.
import { MESSAGES } from '@platform/i18n'
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { ThemeOverrides } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Member = { tenantId: string; userId: string }
const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { MenuPanel } from '@/app/editor/menu-panel'
import copy from '@/app/editor/menu-panel/en.json'
import { ThemePanel } from '@/app/editor/theme-panel'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadSiteMenus, saveSiteMenus } from '@/server/site-menus'
import { setSecondLocale } from '@/server/site-translation'

const words = MESSAGES.en.editor
const HEADER = `section[aria-label="${copy.header}"]`
const FOOTER = `section[aria-label="${copy.footer}"]`

/** The style and menu panels, both on the editor page */
function Editor() {
  const [overrides, setOverrides] = useState<ThemeOverrides>({})
  return h('div', null, h(ThemePanel, { overrides, onChange: setOverrides }), h(MenuPanel, { locale: 'en' }))
}

// happy-dom lays nothing out: rows of one list stand under each other, 60 pixels apart, in a page as large as the window
const ROW = '[data-menu-entry], [data-menu-column]'
const noLayout = Element.prototype.getBoundingClientRect
function rowRect(this: Element): DOMRect {
  const row = this.closest(ROW)
  if (!row?.parentElement) return new DOMRect(0, 0, window.innerWidth, window.innerHeight)
  const rows = [...row.parentElement.children].filter((el) => el.matches(ROW) && !el.hasAttribute('data-dnd-placeholder'))
  return new DOMRect(0, rows.indexOf(row) * 60, 400, 50)
}

describe('editor menu panel', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let host: HTMLDivElement
  let root: Root | null = null

  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const join = async (slug: string, role: string): Promise<Member> => {
    const email = `${slug}-${role.toLowerCase()}@x.test`
    await asPlatform('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
    const [member] = await asPlatform<Member>(
      `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u
        WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
      [slug, email, role],
    )
    return member as Member
  }
  const workspace = async (slug: string) => {
    await asPlatform(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1 || ' Lighting', $1, 'MY', 'lighting', '1.0', 'ONBOARDING')`,
      [slug],
    )
    const owner = await join(slug, 'OWNER')
    await generateOnboardingDraft(db, owner, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    const [site] = await asPlatform<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1', [owner.tenantId])
    ctx.session = owner
    return { owner, siteId: String(site?.id) }
  }
  const menusOf = async (member: Member) => {
    const menus = await loadSiteMenus(db, member)
    if (!menus) throw new Error('no menus')
    return menus
  }
  /** The menu links and footer columns of the built home page */
  const built = async (w: { owner: Member; siteId: string }, path = 'index.html') => {
    const site = await assembleMerchantSiteSpecFromDb({ db, session: w.owner, siteId: w.siteId, activeLocale: 'en' })
    const artifact = compileStaticSiteRelease(
      {
        tenantId: w.owner.tenantId,
        releaseId: '00000000-0000-4000-8000-000000000001',
        baseUrl: 'https://shop.example.test',
        trustLevel: site.trustLevel,
        servingState: site.servingState,
        today: '2026-01-01',
        site: site.siteSpec,
        theme: site.theme,
        confirmedFacts: new Map(),
        assets: site.assets,
        buyerPages: site.buyerPages,
        inquiryForm: site.inquiryForm,
      },
      FULL_BLOCK_REGISTRY,
    )
    const html = String((artifact.files as Record<string, { content: unknown }>)[path]?.content)
    const linksIn = (part = '') => [...part.matchAll(/<li><a href="([^"]*)"[^>]*>([^<]*)<\/a><\/li>/g)].map((m) => `${m[2]} ${m[1]}`)
    return {
      header: linksIn(/<ul class="nav-list">([\s\S]*?)<\/ul>/.exec(html)?.[1]),
      footer: [...html.matchAll(/<div class="footer-col"><h2>([^<]*)<\/h2><ul>([\s\S]*?)<\/ul>/g)].map((m) => [m[1], ...linksIn(m[2])]),
    }
  }

  const find = <T extends HTMLElement>(selector: string, within: ParentNode = host): T => {
    const found = within.querySelector<T>(selector)
    if (!found) throw new Error(`missing ${selector}`)
    return found
  }
  const named = (label: string): HTMLButtonElement => {
    const found = [...host.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === label)
    if (!found) throw new Error(`missing button ${label}`)
    return found
  }
  const until = async (done: () => boolean, what: string) => {
    for (let i = 0; i < 400 && !done(); i += 1)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
      })
    if (!done()) throw new Error(`${what} did not happen: ${host.textContent}`)
  }
  const says = (text: string) => until(() => host.textContent?.includes(text) === true, `"${text}"`)
  const click = (button: HTMLElement) => act(async () => button.click())
  const enter = async (field: HTMLInputElement | HTMLSelectElement, value: string) => {
    const type = field instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(type.prototype, 'value')?.set?.call(field, value)
      field.dispatchEvent(new Event(type === HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
    })
  }
  const rows = (scope: string) => [...host.querySelectorAll<HTMLElement>(`${scope} [data-menu-entry]`)]
  const lastRow = (scope: string): HTMLElement => {
    const row = rows(scope).at(-1)
    if (!row) throw new Error(`no link in ${scope}`)
    return row
  }
  const text = (row: ParentNode) => find<HTMLInputElement>('input[type=text]', row)
  const texts = (scope: string) => rows(scope).map((row) => text(row).value)
  const alert = () => host.querySelector('[data-menu-panel] [role=alert]')?.textContent

  const mount = async () => {
    host = document.createElement('div')
    document.body.append(host)
    const next = createRoot(host)
    root = next
    const children = h(Editor)
    await act(async () => next.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC', children })))
    await says(words.themePersistNote)
  }
  const open = async () => {
    await mount()
    expect(host.querySelector('[data-menu-entry]')).toBeNull()
    const panel = find<HTMLDetailsElement>('[data-menu-panel]')
    await act(async () => {
      panel.open = true
      panel.dispatchEvent(new Event('toggle'))
    })
    await until(() => rows(HEADER).length > 0, 'loading the menus')
  }
  const save = () => click(find('[data-menu-save]'))
  const pause = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60))
    })
  const reorder = async (name: string, arrow: 'ArrowUp' | 'ArrowDown', steps: number, end = 'Space') => {
    const handle = named(`Move ${name}`)
    handle.focus()
    for (const code of ['Space', ...Array<string>(steps).fill(arrow), end]) {
      await act(async () => {
        handle.dispatchEvent(new KeyboardEvent('keydown', { code, key: code === 'Space' ? ' ' : code, bubbles: true, cancelable: true }))
      })
      await pause()
    }
  }

  beforeAll(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    Element.prototype.getBoundingClientRect = rowRect
    // happy-dom has no animations
    Object.assign(document, { getAnimations: () => [] })
    Object.assign(Element.prototype, {
      getAnimations: () => [],
      animate: () => ({ finished: Promise.resolve(), cancel() {}, finish() {}, addEventListener() {}, removeEventListener() {} }),
    })
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
  }, 120_000)
  afterEach(async () => {
    const current = root
    root = null
    if (current) await act(async () => current.unmount())
    host?.remove()
  })
  afterAll(async () => {
    vi.unstubAllGlobals()
    Element.prototype.getBoundingClientRect = noLayout
    await tdb?.close()
  })

  it('adds, moves and removes links and adds a footer column; the built site shows them', async () => {
    const w = await workspace('panel')
    await open()
    expect(host.textContent).toContain('Saving does not change the live site')
    expect(texts(HEADER)).toEqual(['Home', 'Products', 'Company', 'Contact'])
    expect(host.textContent).toContain(copy.footerEmpty)
    expect(find<HTMLButtonElement>('[data-menu-save]').disabled).toBe(true)

    // by keyboard: pick Contact up, two places up, drop; the handle keeps the focus
    await reorder('Contact', 'ArrowUp', 2)
    expect(texts(HEADER)).toEqual(['Home', 'Contact', 'Products', 'Company'])
    expect(document.activeElement).toBe(named('Move Contact'))
    await until(() => document.body.textContent?.includes('Contact dropped at number 2.') === true, 'the announcement')
    // Escape puts it back
    await reorder('Contact', 'ArrowDown', 1, 'Escape')
    expect(texts(HEADER)).toEqual(['Home', 'Contact', 'Products', 'Company'])
    // removing a link leaves the focus on its neighbour
    await click(named('Remove Products'))
    expect(document.activeElement).toBe(named('Remove Company'))
    expect(host.textContent).toContain('Products was removed.')
    await click(named('Remove Company'))
    expect(document.activeElement).toBe(named('Remove Contact'))

    // a web address, then a page
    await click(find('[data-menu-add=header]'))
    await enter(find('[data-menu-link]', lastRow(HEADER)), 'url')
    await enter(find('input[type=url]', lastRow(HEADER)), 'https://shop.example.com/')
    await enter(text(lastRow(HEADER)), 'Shop')
    const privacy = (await menusOf(w.owner)).pages.find((page) => page.route === '/privacy')?.id ?? ''
    await click(find('[data-menu-add=column]'))
    const column = find('[data-menu-column="0"]')
    await enter(text(column), 'Help')
    await enter(find('[data-menu-link]', lastRow(FOOTER)), privacy)
    expect(text(lastRow(FOOTER)).value).toBe('Privacy Policy')
    await enter(text(lastRow(FOOTER)), 'Your data')
    await click(find('[data-menu-add=column-0]'))
    await enter(find('[data-menu-link]', lastRow(FOOTER)), 'url')
    await enter(find('input[type=url]', lastRow(FOOTER)), 'tel:+60123456789')
    await enter(text(lastRow(FOOTER)), 'Call')
    expect(host.textContent).toContain(copy.unsaved)
    expect(host.textContent).not.toContain('is not valid')

    await save()
    await says('Menus saved. They reach buyers with the next publish.')
    expect(find<HTMLAnchorElement>('[data-menu-panel] a').getAttribute('href')).toBe('/site/releases')
    const shown = {
      header: ['Home /', 'Contact /contact', 'Shop https://shop.example.com/'],
      footer: [['Help', 'Your data /privacy', 'Call tel:+60123456789']],
    }
    expect(await built(w)).toEqual(shown)

    // the next save follows on from this one
    await enter(text(lastRow(HEADER)), 'Our shop')
    await save()
    await says(copy.saved)
    expect(await built(w)).toEqual({ ...shown, header: ['Home /', 'Contact /contact', 'Our shop https://shop.example.com/'] })
  }, 60_000)

  it('a style saved while the menus were being edited is no conflict and stays', async () => {
    const w = await workspace('style')
    await open()
    await enter(find('#theme-font-heading'), 'noto-serif')
    await until(() => !named(words.themeSave).disabled, 'offering to save the style')
    await click(named(words.themeSave))
    await says(words.themeSaved)
    await enter(text(lastRow(HEADER)), 'Write to us')
    await save()
    await says(copy.saved)
    const [site] = await asPlatform<{ font: string }>("SELECT settings #>> '{theme,overrides,font,heading}' AS font FROM site WHERE id = $1", [w.siteId])
    expect(site?.font).toBe('noto-serif')
    expect((await built(w)).header.at(-1)).toBe('Write to us /contact')
  }, 60_000)

  it('says what is missing and asks the server nothing', async () => {
    const w = await workspace('missing')
    await open()
    const [first] = rows(HEADER)
    if (!first) throw new Error('no link')
    const link = () => find<HTMLSelectElement>('[data-menu-link]', first)
    const home = link().value
    const calls = ctx.getDb.mock.calls.length
    const refuses = async (message: string) => {
      await save()
      expect(alert()).toBe(message)
    }
    const noText = copy.problems.labelMissing.replace('{language}', 'English')

    await enter(text(first), '  ')
    await refuses(noText)
    expect(document.activeElement).toBe(text(first))
    await enter(text(first), 'Start')
    expect(alert()).toBeUndefined()

    await enter(link(), 'url')
    await refuses(copy.problems.addressWrong)
    for (const address of ['http://example.com/', 'javascript:alert(1)', 'example.com']) {
      await enter(find('input[type=url]', first), address)
      await refuses(copy.problems.addressWrong)
      expect(find('input[type=url]', first).getAttribute('aria-invalid')).toBe('true')
    }
    await enter(link(), home)

    await click(find('[data-menu-add=column]'))
    await refuses(noText)
    await enter(text(find('[data-menu-column="0"]')), 'More')
    await click(find(`${FOOTER} [data-menu-entry] [data-menu-remove]`))
    await refuses(copy.problems.columnEmpty)
    await click(find('[data-menu-column="0"] [data-menu-remove]'))
    expect(host.querySelector('[data-menu-column]')).toBeNull()

    while (rows(HEADER).length > 0) await click(find('[data-menu-remove]', lastRow(HEADER)))
    await refuses(copy.problems.headerEmpty)
    expect(ctx.getDb).toHaveBeenCalledTimes(calls)
    expect(host.textContent).not.toContain(copy.saved)
    expect((await built(w)).header[0]).toBe('Home /')
  }, 60_000)

  it('does not overwrite menus someone else saved meanwhile, and loads theirs on request', async () => {
    const w = await workspace('meanwhile')
    await open()
    const { siteId, revision, header } = await menusOf(w.owner)
    const theirs = [{ ...header[0], label: { en: 'Welcome' } }]
    expect(await saveSiteMenus(db, w.owner, { siteId, revision, header: theirs, footer: [] })).toMatchObject({ ok: true })

    await enter(text(lastRow(HEADER)), 'Mine')
    await save()
    await until(() => alert() === copy.errors.conflict, 'the conflict')
    expect(texts(HEADER)).toContain('Mine')
    expect(host.textContent).not.toContain(copy.saved)
    expect((await menusOf(w.owner)).header).toEqual(theirs)

    await click(named(copy.reload))
    await until(() => texts(HEADER).join() === 'Welcome', 'loading their menu')
    expect(alert()).toBeUndefined()
    await enter(text(lastRow(HEADER)), 'Welcome back')
    await save()
    await says(copy.saved)
    expect((await built(w)).header).toEqual(['Welcome back /'])
  }, 60_000)

  it('marks the link whose page was deleted meanwhile and keeps the other edits', async () => {
    const w = await workspace('deleted')
    await open()
    const [company] = await asPlatform<{ id: string }>("SELECT id FROM page WHERE tenant_id = $1 AND route = '/company'", [w.owner.tenantId])
    const { siteId, revision, header } = await menusOf(w.owner)
    const kept = header.filter((item) => item.link?.kind !== 'page' || item.link.pageId !== company?.id)
    expect(await saveSiteMenus(db, w.owner, { siteId, revision, header: kept, footer: [] })).toMatchObject({ ok: true })
    act(() => root?.unmount())
    host.remove()
    await open()
    await click(find('[data-menu-add=header]'))
    await enter(find('[data-menu-link]', lastRow(HEADER)), String(company?.id))
    await enter(text(lastRow(HEADER)), 'Our people')
    await asPlatform("DELETE FROM page WHERE tenant_id = $1 AND route = '/company'", [w.owner.tenantId])
    await save()
    await until(() => alert() === copy.errors.page_gone, 'the refusal')
    const select = find<HTMLSelectElement>('[data-menu-link]', lastRow(HEADER))
    expect(select.selectedOptions[0]?.textContent).toBe(copy.pageGone)
    expect(text(lastRow(HEADER)).value).toBe('Our people')
    await enter(select, 'url')
    await enter(find('input[type=url]', lastRow(HEADER)), 'https://people.example.com/')
    await save()
    await says(copy.saved)
  }, 60_000)

  it('is read-only for a member who cannot edit pages', async () => {
    await workspace('reader')
    ctx.session = await join('reader', 'VIEWER')
    await open()
    expect(host.textContent).toContain(copy.readOnly)
    expect(texts(HEADER)).toEqual(['Home', 'Products', 'Company', 'Contact'])
    expect(host.querySelector('[data-menu-save]')).toBeNull()
    expect(text(lastRow(HEADER)).closest('fieldset[disabled]')).not.toBeNull()
  }, 60_000)

  it('edits the texts of each language of the site', async () => {
    const w = await workspace('bilingual')
    await setSecondLocale(db, w.owner, 'zh-CN')
    await open()
    const language = find<HTMLSelectElement>('[data-menu-language]')
    expect([...language.options].map((option) => option.value)).toEqual(['en', 'zh-CN'])
    await enter(text(lastRow(HEADER)), 'Write to us')
    await enter(language, 'zh-CN')
    expect(texts(HEADER).at(-1)).toBe('联系我们')
    await enter(text(lastRow(HEADER)), '写信给我们')
    // an emptied text shows the default language
    const company = rows(HEADER).find((row) => text(row).value === '公司介绍')
    if (!company) throw new Error('no company link')
    await enter(text(company), '')
    await enter(language, 'en')
    expect(texts(HEADER)).toEqual(['Home', 'Products', 'Company', 'Write to us'])
    await enter(text(company), 'About')
    await save()
    await says('Menus saved.')
    expect((await built(w)).header).toEqual(['Home /', 'About /company', 'Write to us /contact'])
    expect((await built(w, 'zh-CN/index.html')).header).toEqual(['首页 /zh-CN', 'About /zh-CN/company', '写信给我们 /zh-CN/contact'])
  }, 60_000)
})
