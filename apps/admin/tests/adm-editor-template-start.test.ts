// @vitest-environment happy-dom
// The template pictures and the one-click looks as a shop owner meets them. The real components draw real sections; the two
// theme endpoints and the read of the templates are a small shop in memory.
import { MESSAGES } from '@platform/i18n'
import { FULL_BUILTIN_SITE_TEMPLATES } from '@platform/renderer/builtin-site-templates'
import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { ThemeOverrides } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const SITE = '11111111-1111-4111-8111-111111111111'
const PINK: ThemeOverrides = { color: { primary: '#9d174d' } }
const shop = vi.hoisted(() => ({
  stamp: 1,
  themeId: 'lighting-studio',
  overrides: {} as object,
  canEdit: true,
  answer: 0,
  plan: {} as Record<string, unknown>,
  puts: [] as Record<string, unknown>[],
  reads: 0,
  refresh: 0,
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => (shop.refresh += 1) }) }))
vi.mock('@/app/editor/actions', () => ({
  createHomeAction: vi.fn(async () => ({ ok: true })),
  loadThemeAction: vi.fn(async () => ({ ok: false, issues: [] })),
  saveThemeAction: vi.fn(),
  themeEditAction: vi.fn(),
}))
vi.mock('@/app/editor/template-start-action', () => ({
  templateChoicesAction: async () => {
    shop.reads += 1
    return { ok: true, siteId: SITE, themeId: shop.themeId, overrides: shop.overrides, updatedAt: String(shop.stamp), canEdit: shop.canEdit, ...shop.plan }
  },
}))

import { CreateHome } from '@/app/editor/create-home'
import oneEn from '@/app/editor/one-click-theme/en.json'
import oneZh from '@/app/editor/one-click-theme/zh-CN.json'
import { TemplateStart } from '@/app/editor/template-start'
import startEn from '@/app/editor/template-start/en.json'
import startZh from '@/app/editor/template-start/zh-CN.json'
import { ThemePanel } from '@/app/editor/theme-panel'
import { EditorWindowProvider, type EditorWindowState } from '@/editor/editor-window-context'

const NONE = { kept: 0, restyled: 0, replaced: 0, addedSections: 0, addedPages: 8 }
const home = (headline: string) => ({
  root: { props: { title: 'Home' } },
  content: [
    { type: 'Hero', props: { ...structuredClone(FULL_BLOCK_REGISTRY.get('Hero')?.defaults), id: 'hero', headline } },
    // a section with sections inside, and one with nothing to show yet
    {
      type: 'Section',
      props: {
        ...structuredClone(FULL_BLOCK_REGISTRY.get('Section')?.defaults),
        id: 's',
        children: [{ type: 'Heading', props: { id: 'in', text: 'Inside', level: 'h2', align: 'start' } }],
      },
    },
    { type: 'FactoryStats', props: { ...structuredClone(FULL_BLOCK_REGISTRY.get('FactoryStats')?.defaults), id: 'empty' } },
  ],
})
const plan = (counts: object = NONE, more: object = {}) => ({
  fresh: false,
  editing: [],
  factValues: {},
  choices: FULL_BUILTIN_SITE_TEMPLATES.map((t) => ({
    templateId: t.id,
    industry: t.industry,
    themeId: t.themeId,
    home: home(`Shop ${t.id}`),
    ...NONE,
    ...counts,
  })),
  ...more,
})

let host: HTMLDivElement
let root: Root
const settle = (ms = 30) => act(async () => new Promise((done) => setTimeout(done, ms)))
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement
const press = async (target: HTMLElement | null) => {
  await act(async () => target?.click())
  await settle()
}
const template = (id: string) => host.querySelector<HTMLButtonElement>(`[data-template-id="${id}"]`)
const look = (id: string) => host.querySelector<HTMLButtonElement>(`[data-theme-id="${id}"]`)
const drawn = (from: Element | null) => from?.querySelector('[data-look-thumbnail]')?.shadowRoot
const show = async (node: ReactElement, locale: 'en' | 'zh-CN' = 'en') => {
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale] }, node)))
  await settle()
}

beforeEach(() => {
  Object.assign(shop, { stamp: 1, themeId: 'lighting-studio', overrides: {}, canEdit: true, answer: 0, plan: plan(), puts: [], reads: 0, refresh: 0 })
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method !== 'PUT') {
      return Response.json({ siteId: SITE, themeId: shop.themeId, overrides: shop.overrides, updatedAt: String(shop.stamp), canEdit: shop.canEdit })
    }
    expect(url).toBe(`/api/merchant/sites/${SITE}/theme`)
    const body = JSON.parse(String(init.body))
    shop.puts.push(body)
    if (shop.answer) return Response.json({}, { status: shop.answer })
    if (body.baseUpdatedAt !== String(shop.stamp)) return Response.json({}, { status: 409 })
    Object.assign(shop, { stamp: shop.stamp + 1, themeId: body.themeId, overrides: body.overrides ?? shop.overrides })
    return Response.json({ ok: true, themeId: shop.themeId, overrides: shop.overrides, updatedAt: String(shop.stamp) })
  })
  // happy-dom lays nothing out, so nothing ever comes near its screen
  vi.stubGlobal('IntersectionObserver', undefined)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const place = { uiLocale: 'en' as const, contentLocale: 'en' as const, canEdit: true, siteId: SITE, pageId: null, requiredBlockIds: [] }
const inWindow = (node: ReactElement, saved = true) => {
  const calls: string[] = []
  const state = {
    ...place,
    tool: 'templates',
    openTool: () => {},
    insertPlace: 'sensible',
    openLibraryAt: () => {},
    device: 'desktop',
  } as unknown as EditorWindowState
  const value = {
    ...state,
    saveNow: async () => {
      calls.push('save')
      return saved
    },
    notify: (message: string) => calls.push(message),
  }
  const Window = EditorWindowProvider as ComponentType<{ value: EditorWindowState }>
  return { calls, node: h(Window, { value }, node) }
}

describe('picking a template', () => {
  it('shows ten trades by picture: the real home page in the real theme, named for a screen reader', async () => {
    await show(h(TemplateStart, { ...place, onApplied: () => {} }))
    expect(host.querySelectorAll('[data-template-id]')).toHaveLength(10)
    for (const t of FULL_BUILTIN_SITE_TEMPLATES) {
      const card = template(t.id)
      expect(card?.textContent).toContain(t.name.en)
      expect(card?.querySelector('svg')?.children.length, t.industry).toBeGreaterThan(0)
      const picture = drawn(card)
      expect(picture?.querySelector('h1')?.textContent).toBe(`Shop ${t.id}`)
      expect(picture?.textContent).toContain('Inside')
      expect(card?.querySelector('[data-look-thumbnail]')?.getAttribute('aria-hidden')).toBe('true')
    }
    const primary = (id: string) => (drawn(template(id))?.querySelector('.editor-canvas-root') as HTMLElement).style.getPropertyValue('--color-primary')
    expect(primary('T03')).toBe('#38bdf8')
    expect(primary('T07')).toBe('#1f6f4a')
  })

  it('says what stays and what changes before anything happens, then saves, applies and reads the page again', async () => {
    shop.plan = plan({ kept: 6, restyled: 2, replaced: 3, addedSections: 9, addedPages: 1 })
    const applied = vi.fn()
    const { calls, node } = inWindow(h(TemplateStart, { ...place, onApplied: applied }))
    await show(node)
    await press(template('T04'))
    expect(document.activeElement?.textContent).toContain('Furniture')
    const said = host.querySelector('[data-template-changes]')?.textContent
    for (const line of [
      'Everything you made stays, and nothing of yours is deleted. Sections kept: 6.',
      startEn.move,
      'Sections of yours that change their look: 2.',
      'Example sections you never changed, swapped for new ones: 3.',
      'Example sections added to your pages: 9.',
      'New pages added: 1.',
      startEn.check,
      startEn.private,
    ]) {
      expect(said).toContain(line)
    }
    expect(said).not.toContain('colors')
    expect(shop.puts).toEqual([])

    await press(button(startEn.use))
    expect(shop.puts).toHaveLength(1)
    expect(shop.puts[0]).toMatchObject({ themeId: 'furniture-warm', mode: 'switch_template', rearrangeBlocks: true, publish: false })
    expect(shop.puts[0]).not.toHaveProperty('overrides')
    expect(calls).toEqual(['save', 'Your site now uses the Furniture template.'])
    expect(applied).toHaveBeenCalledOnce()
  })

  it('changes nothing when what was just typed could not be saved', async () => {
    const applied = vi.fn()
    await show(inWindow(h(TemplateStart, { ...place, onApplied: applied }), false).node)
    await press(template('T04'))
    await press(button(startEn.use))
    expect(shop.puts).toEqual([])
    expect(applied).not.toHaveBeenCalled()
    expect(button(startEn.use).disabled).toBe(false)
  })

  it("tells apart own colors that stay from own colors that can't, and draws the page that way", async () => {
    // dark text of the owner's own disappears on a dark template
    shop.overrides = { color: { text: '#111111' } }
    await show(h(TemplateStart, { ...place, onApplied: () => {} }))
    const text = () => (drawn(host)?.querySelector('.editor-canvas-root') as HTMLElement).style.getPropertyValue('--color-text')
    await press(template('T04'))
    expect(host.textContent).toContain(startEn.colorsStay)
    expect(text()).toBe('#111111')
    await press(button(startEn.back))
    expect(document.activeElement).toBe(template('T04'))
    await press(template('T03'))
    expect(host.textContent).toContain(startEn.colorsGo)
    expect(text()).toBe('#f1f5f9')
  })

  it('waits for a colleague, and a member who may not edit can only look', async () => {
    shop.plan = plan(NONE, { editing: [{ name: 'Mei', route: '/factory' }] })
    await show(h(TemplateStart, { ...place, onApplied: () => {} }))
    await press(template('T01'))
    expect(host.textContent).toContain('Mei is editing /factory right now.')
    expect(button(startEn.use).disabled).toBe(true)
    await act(async () => root.render(null))
    shop.canEdit = false
    await show(h(TemplateStart, { ...place, onApplied: () => {} }))
    await press(template('T01'))
    expect(button(startEn.use)).toBeUndefined()
    expect(host.textContent).toContain(startEn.readOnly)
  })

  it('says when it did not work, and draws the templates again when the shop changed meanwhile', async () => {
    const applied = vi.fn()
    await show(h(TemplateStart, { ...place, onApplied: applied }))
    await press(template('T01'))
    shop.answer = 500
    await press(button(startEn.use))
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(startEn.failed)
    shop.answer = 409
    await press(button(startEn.use))
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(startEn.conflict)
    expect(shop.reads).toBe(2)
    shop.answer = 0
    await press(button(startEn.use))
    expect(applied).toHaveBeenCalledOnce()
  })

  it('is how a shop without a home page starts, with the single example page still there', async () => {
    shop.plan = plan(NONE, { fresh: true })
    await show(h(CreateHome, { siteId: SITE, locale: 'en' }), 'zh-CN')
    expect(host.textContent).toContain(startZh.title)
    await press(template('T10'))
    expect(host.textContent).toContain('共 8 个页面')
    expect(host.textContent).not.toContain(startZh.undo)
    await press(button(startZh.use))
    expect(shop.puts[0]).toMatchObject({ themeId: 'beauty-ruby' })
    expect(shop.refresh).toBe(1)
    expect(button(MESSAGES['zh-CN'].editor.createHome)).toBeDefined()
  })
})

describe('changing the look in one tap', () => {
  const panel = (onChange = vi.fn(), onThemeChange = vi.fn()) => ({
    onChange,
    onThemeChange,
    node: h(ThemePanel, { overrides: {}, onChange, onThemeChange, simple: true }),
  })

  it('shows all fourteen looks by picture, marks the one in use, and has no fields to fill in', async () => {
    await show(panel().node)
    expect(host.querySelectorAll('[data-theme-id]')).toHaveLength(14)
    for (const theme of ALL_BUILTIN_THEMES) {
      const canvas = drawn(look(theme.id))?.querySelector('.editor-canvas-root') as HTMLElement
      expect(canvas.style.getPropertyValue('--color-primary')).toBe(theme.tokens.color.primary)
      expect(canvas.textContent).toContain(oneEn.sample.headline)
      expect(canvas.textContent).toContain(oneEn.sample.items[2])
    }
    expect([...host.querySelectorAll('[aria-pressed="true"]')]).toEqual([look('lighting-studio')])
    expect(host.querySelectorAll('input, select')).toHaveLength(0)
  })

  it('changes and saves with one tap, and one more brings the look before back', async () => {
    const { node, onChange, onThemeChange } = panel()
    await show(node)
    await press(look('packaging-forest'))
    expect(shop.puts).toHaveLength(1)
    expect(shop.puts[0]).toMatchObject({ themeId: 'packaging-forest', overrides: {}, rearrangeBlocks: false, publish: false })
    expect(onThemeChange).toHaveBeenLastCalledWith('packaging-forest')
    expect(look('packaging-forest')?.getAttribute('aria-pressed')).toBe('true')
    await press(button(oneEn.back))
    expect(shop.themeId).toBe('lighting-studio')
    expect(onThemeChange).toHaveBeenLastCalledWith('lighting-studio')
    expect(onChange).toHaveBeenLastCalledWith({})
    expect(button(oneEn.back)).toBeUndefined()
  })

  it("asks before replacing the owner's own colors, and can put them back", async () => {
    shop.overrides = PINK
    const { node, onChange } = panel()
    await show(node)
    expect(onChange).toHaveBeenLastCalledWith(PINK)
    expect(host.querySelectorAll('[aria-pressed="true"]')).toHaveLength(0)
    await press(look('beauty-ruby'))
    expect(shop.puts).toEqual([])
    expect(document.activeElement?.hasAttribute('data-look-question')).toBe(true)
    await press(button(oneEn.keep))
    expect(shop.puts).toEqual([])
    await press(look('beauty-ruby'))
    await press(button(oneEn.replace))
    expect(shop.overrides).toEqual({})
    await press(button(oneEn.back))
    expect(shop).toMatchObject({ themeId: 'lighting-studio', overrides: PINK })
    expect(onChange).toHaveBeenLastCalledWith(PINK)
  })

  it('goes through when only a menu or a combination was saved meanwhile, and stops when the look was changed', async () => {
    const { node, onThemeChange } = panel()
    await show(node)
    shop.stamp += 1
    await press(look('packaging-forest'))
    expect(shop.themeId).toBe('packaging-forest')
    Object.assign(shop, { stamp: shop.stamp + 1, themeId: 'textiles-ruby' })
    await press(look('beauty-ruby'))
    expect(shop.themeId).toBe('textiles-ruby')
    expect(host.textContent).toContain(oneEn.conflict)
    expect(look('textiles-ruby')?.getAttribute('aria-pressed')).toBe('true')
    expect(onThemeChange).toHaveBeenLastCalledWith('textiles-ruby')
  })

  it('leaves the look alone when saving fails, and reads the page again when nobody listens for the new look', async () => {
    await show(h(ThemePanel, { overrides: {}, onChange: () => {}, simple: true }))
    shop.answer = 503
    await press(look('packaging-forest'))
    expect(host.textContent).toContain(oneEn.failed)
    expect(look('lighting-studio')?.getAttribute('aria-pressed')).toBe('true')
    expect(shop.refresh).toBe(0)
    shop.answer = 0
    await press(look('packaging-forest'))
    expect(shop.refresh).toBe(1)
  })

  it('keeps the detailed panel as it was when not asked to be simple', async () => {
    await show(h(ThemePanel, { overrides: {}, onChange: () => {} }))
    expect(host.querySelector('details summary')?.textContent).toBe(MESSAGES.en.editor.themeTitle)
    expect(host.querySelector('[data-one-click-theme]')).toBeNull()
  })
})

it('uses plain words in both languages, with the same lines in each', () => {
  const lines = (v: unknown): string[] => (typeof v === 'string' ? [v] : Object.values(v as object).flatMap(lines))
  const keys = (v: object) => Object.keys(v).sort()
  expect(keys(startEn)).toEqual(keys(startZh))
  expect(keys(oneEn)).toEqual(keys(oneZh))
  for (const line of [startEn, startZh, oneEn, oneZh].flatMap(lines)) {
    expect(line).not.toMatch(/component|container|variant|block|slot|draft|overrid|组件|容器|变体|区块|插槽|草稿|覆盖/i)
  }
  const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort()
  for (const [en, zh] of [
    [startEn, startZh],
    [oneEn, oneZh],
  ] as [Record<string, unknown>, Record<string, unknown>][]) {
    for (const key of Object.keys(en)) if (typeof en[key] === 'string') expect(holes(zh[key] as string), key).toEqual(holes(en[key] as string))
  }
})
