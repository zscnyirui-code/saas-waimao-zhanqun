// C3-06 / C3-15 / C5-05: saving a version and materially changing a translation are different events.
import type { SiteLocale, TenantContext } from '@platform/core'
import type { PageData } from '@platform/sitespec'
import { expect, it } from 'vitest'
import { createVisualEditorEngine } from '../src/index.ts'

const ctx: TenantContext = {
  tenantId: 'c3150000-0000-4000-8000-000000000001',
  userId: 'fixture-editor',
  membershipId: 'fixture-membership',
  role: 'EDITOR',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'Asia/Shanghai',
  requestId: 'fixture-save',
  ip: '192.0.2.9',
  country: 'SG',
}
const chinese = '桌灯'
const english = 'Desk lamp'

function page(title: string, reorderKeys = false): PageData {
  const content = ['front', 'side'].map((id) => {
    const children = [{ text: title + ' ' + id }]
    const blocks = [reorderKeys ? { children, type: 'p' } : { type: 'p', children }]
    return { type: 'RichText', props: { id, content: { blocks }, width: 'normal' } }
  })
  return { root: { props: { title } }, content }
}

function fixture() {
  const engine = createVisualEditorEngine({ audit: { async record() {} }, now: () => new Date('2026-12-13T03:00:00Z') })
  const labels = { 'zh-CN': '联系', en: 'Contact', 'zh-TW': '聯絡' }
  engine.seedSiteSettings(ctx, {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'zh-CN',
    locales: ['zh-CN', 'en', 'zh-TW'],
    header: { logo: null, nav: [], languageSwitcher: true, inquiryButton: { enabled: true, label: labels } },
    footer: {
      columns: [],
      legal: { privacyPageId: 'c3150000-0000-4000-8000-000000000002', termsPageId: 'c3150000-0000-4000-8000-000000000003' },
      copyright: labels,
      social: [],
      aiNotice: false,
    },
    contact: {},
    seo: { titleTemplate: { 'zh-CN': '%s', en: '%s', 'zh-TW': '%s' }, defaultDescription: labels },
    analytics: {},
  })
  const { pageId } = engine.createPage(ctx, { pageType: 'HOME', route: '/', sourceMode: 'TEMPLATE', initialData: page(chinese), locale: 'zh-CN' })
  const current = () => engine.getPage(ctx, pageId)
  const save = (locale: SiteLocale, pendingData: PageData) => {
    const expectedVersion = current().draftVersion
    const result = engine.autosaveDraft(ctx, { pageId, locale, pendingData, expectedVersion })
    if (!result.saved) throw new Error('matching version should save')
    expect(result.page.draftVersion).toBe(expectedVersion + 1)
    expect(current()).toStrictEqual(result.page)
    return result.page
  }
  save('en', page(english))
  save('zh-TW', page('桌燈'))
  expect(current().staleLocales).toEqual([])
  return { engine, save, pageId, current }
}

const stale = ['en', 'zh-TW']

it('keeps fresh translations fresh across identical saves and nested JSON key reordering', () => {
  const { save } = fixture()
  const reordered = page(chinese, true)
  expect(reordered).toStrictEqual(page(chinese))
  expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(page(chinese)))
  expect.soft(save('zh-CN', page(chinese)).staleLocales).toEqual([])
  expect(save('zh-CN', reordered).staleLocales).toEqual([])
})

it('keeps stale translations stale when their existing copy is saved unchanged', () => {
  const { save } = fixture()
  expect([...save('zh-CN', page('阅读灯')).staleLocales].sort()).toEqual(stale)
  expect.soft([...save('en', page(english, true)).staleLocales].sort()).toEqual(stale)
  expect([...save('zh-TW', page('桌燈')).staleLocales].sort()).toEqual(stale)
})

it('treats array order as content and clears just one genuinely edited translation, including undo and redo', () => {
  const { engine, save, pageId } = fixture()
  const reordered = page(chinese)
  reordered.content.reverse()
  expect([...save('zh-CN', reordered).staleLocales].sort()).toEqual(stale)
  const changed = save('en', page('Reading lamp'))
  expect(changed.staleLocales).toEqual(['zh-TW'])
  const undone = engine.undo(ctx, pageId)
  expect([...undone.staleLocales].sort()).toEqual(stale)
  expect(undone.locales.en).toStrictEqual(page(english))
  const redone = engine.redo(ctx, pageId)
  expect(redone.staleLocales).toEqual(['zh-TW'])
  expect(redone.locales).toStrictEqual(changed.locales)
})

it('leaves the page intact on a stale version and on a read-only role', () => {
  const { engine, save, pageId, current } = fixture()
  const before = save('zh-CN', page('蓝色台灯'))
  const pending = { pageId, locale: 'en', pendingData: page('Blue lamp') } as const
  expect(engine.autosaveDraft(ctx, { ...pending, expectedVersion: before.draftVersion - 1 })).toMatchObject({
    saved: false,
    conflict: true,
    serverVersion: before.draftVersion,
  })
  expect(() => engine.autosaveDraft({ ...ctx, role: 'VIEWER' }, { ...pending, expectedVersion: before.draftVersion })).toThrow(
    expect.objectContaining({ code: 'forbidden' }),
  )
  expect(current()).toStrictEqual(before)
})
