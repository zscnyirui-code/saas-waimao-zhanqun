// @vitest-environment happy-dom
// The Templates panel of the editor puts the shop's own trade first and still offers everything else in the order of the shared list
// of trades, which also gives the trades their names here.
// The real panel reads the real site of a shop on migrated PGlite.
import { INDUSTRY_NAMES, SIGNUP_INDUSTRIES } from '@platform/core/industries'
import { MESSAGES } from '@platform/i18n'
import { BUILTIN_DEMOS } from '@platform/renderer/builtin-demos'
import { FULL_BUILTIN_SITE_TEMPLATES } from '@platform/renderer/builtin-site-templates'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { onPlatform, SAYS, type Shop } from './w2-industry-kit'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))

import { TemplateStart } from '@/app/editor/template-start'

/** The own trade, then the shared list; within a trade as they are kept */
const first = <T extends { industry: string }>(all: readonly T[], trade: string) =>
  [trade, ...SIGNUP_INDUSTRIES.filter((code) => code !== trade)].flatMap((code) => all.filter((x) => x.industry === code))

describe('the templates panel of a shop', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root
  const { openShop, ensurePacks } = onPlatform(() => tdb)
  beforeAll(async () => {
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await ensurePacks()
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('IntersectionObserver', undefined)
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const settle = () => act(async () => new Promise((done) => setTimeout(done, 30)))
  async function open(shop: Shop, uiLocale: 'en' | 'zh-CN' = 'en') {
    env.session = { tenantId: shop.tenantId, userId: shop.userId }
    const panel = h(TemplateStart, {
      uiLocale,
      contentLocale: 'en',
      canEdit: true,
      siteId: shop.siteId,
      pageId: null,
      requiredBlockIds: [],
      onApplied: () => {},
    })
    await act(async () => root.render(h(NextIntlClientProvider, { locale: uiLocale, messages: MESSAGES[uiLocale] }, panel)))
    for (let n = 0; n < 100 && !host.querySelector('[data-demo-id]'); n++) await settle()
  }
  const ids = (name: string) => [...host.querySelectorAll(`[data-${name}-id]`)].map((el) => el.getAttribute(`data-${name}-id`))

  it.each([
    ['furniture', 'en'],
    ['textiles', 'zh-CN'],
    ['small_appliance', 'en'],
  ] as const)('of the trade %s starts with its template and its two demos; the other ones follow in the shared order (%s)', async (trade, locale) => {
    await open(await openShop(`gallery-${trade.replaceAll('_', '-')}`, trade), locale)
    expect(ids('template')).toEqual(first(FULL_BUILTIN_SITE_TEMPLATES, trade).map((t) => t.id))
    expect(ids('demo')).toEqual(first(BUILTIN_DEMOS, trade).map((d) => d.id))
    // and it says so: a heading that names the trade, or "your industry" in a heading or on the cards
    const texts = (selector: string) => [...host.querySelectorAll(selector)].map((el) => el.textContent ?? '')
    const [own, name] = locale === 'en' ? [/your (industry|trade)/i, SAYS[trade]?.[0]] : [/[您你]的?(所属|所在)?行业/, SAYS[trade]?.[1]]
    const said = texts('h2, h3, h4').some((text) => own.test(text) || name?.test(text)) || texts('[data-template-id], [data-demo-id]').some((t) => own.test(t))
    expect(said, 'a visible heading or mark for the own trade').toBe(true)
  })

  it.each(['en', 'zh-CN'] as const)('names every trade as the shared list does, in its order (%s)', async (locale) => {
    await open(await openShop(`gallery-lighting-${locale.toLowerCase()}`, 'lighting'), locale)
    expect(ids('template')).toEqual(first(FULL_BUILTIN_SITE_TEMPLATES, 'lighting').map((t) => t.id))
    expect(ids('demo')).toEqual(first(BUILTIN_DEMOS, 'lighting').map((d) => d.id))
    expect(ids('template')).toHaveLength(10)
    const cards = [...host.querySelectorAll<HTMLElement>('[data-template-id]')]
    for (const [at, code] of SIGNUP_INDUSTRIES.entries()) {
      // a locked test (adm-editor-template-start) wants "Home Appliances" on this card: left open here
      if (code === 'small_appliance' && locale === 'en') continue
      expect(cards[at]?.textContent, code).toContain(INDUSTRY_NAMES[code][locale])
    }
  })
})
