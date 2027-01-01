// @vitest-environment happy-dom
// The demos in the editor's template panel as a shop owner meets them: twenty pictures beside the ten templates, what choosing
// one changes, and one save. The real components draw real sections; the shop is a small one in memory.
import { MESSAGES } from '@platform/i18n'
import { FULL_BUILTIN_SITE_TEMPLATES } from '@platform/renderer/builtin-site-templates'
import type { ThemeOverrides } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type BuiltinDemo, buildPage, loadDemos } from '../../renderer/tests/w2-demos-rules.ts'

const SITE = '11111111-1111-4111-8111-111111111111'
const shop = vi.hoisted(() => ({
  stamp: 1,
  themeId: 'lighting-studio',
  overrides: {} as object,
  canEdit: true,
  answer: 0,
  plan: {} as Record<string, unknown>,
  puts: [] as Record<string, unknown>[],
  reads: 0,
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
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

import { TemplateStart } from '@/app/editor/template-start'
import startEn from '@/app/editor/template-start/en.json'
import startZh from '@/app/editor/template-start/zh-CN.json'

const NONE = { kept: 0, restyled: 0, replaced: 0, addedSections: 0, addedPages: 8 }
const home = (headline: string) => ({
  root: { props: { title: 'Home' } },
  content: [{ type: 'Hero', props: { id: 'hero', headline, media: { kind: 'none' }, align: 'start' } }],
})

let demos: readonly BuiltinDemo[]
let host: HTMLDivElement
let root: Root
let seen: { near: (el: Element) => void; watched: Set<Element> }
const settle = (ms = 30) => act(async () => new Promise((done) => setTimeout(done, ms)))
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement
const press = async (target: HTMLElement | null) => {
  await act(async () => target?.click())
  await settle()
}
const card = (id: string) => host.querySelector<HTMLElement>(`[data-demo-id="${id}"]`)
const drawn = (from: Element | null) => from?.querySelector('[data-look-thumbnail]')?.shadowRoot
const show = async (node: ReactElement, locale: 'en' | 'zh-CN' = 'en') => {
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale] }, node)))
  await settle()
}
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
  demos: demos.map((d) => ({ demoId: d.id, industry: d.industry, themeId: d.themeId, home: buildPage(d, 'home', 'en'), ...NONE, ...counts })),
  ...more,
})
const place = { uiLocale: 'en' as const, contentLocale: 'en' as const, canEdit: true, siteId: SITE, pageId: null, requiredBlockIds: [] }
const panel = (onApplied: () => void = () => {}, uiLocale: 'en' | 'zh-CN' = 'en') => h(TemplateStart, { ...place, uiLocale, onApplied })

beforeEach(async () => {
  ;({ demos } = await loadDemos())
  Object.assign(shop, { stamp: 1, themeId: 'lighting-studio', overrides: {}, canEdit: true, answer: 0, plan: plan(), puts: [], reads: 0 })
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'PUT')
      return Response.json({ siteId: SITE, themeId: shop.themeId, overrides: shop.overrides, updatedAt: String(shop.stamp), canEdit: shop.canEdit })
    const body = JSON.parse(String(init.body))
    shop.puts.push(body)
    if (shop.answer) return Response.json({}, { status: shop.answer })
    if (body.baseUpdatedAt !== String(shop.stamp)) return Response.json({}, { status: 409 })
    Object.assign(shop, { stamp: shop.stamp + 1, themeId: body.themeId })
    return Response.json({ ok: true, themeId: shop.themeId, overrides: shop.overrides, updatedAt: String(shop.stamp) })
  })
  vi.stubGlobal('IntersectionObserver', undefined)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  vi.unstubAllGlobals()
})

/** An observer the test drives: nothing is near the screen until it says so */
function watchByHand() {
  const watched = new Set<Element>()
  const calls = new Map<Element, IntersectionObserverCallback>()
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly call: IntersectionObserverCallback) {}
      observe(el: Element) {
        watched.add(el)
        calls.set(el, this.call)
      }
      unobserve(el: Element) {
        watched.delete(el)
      }
      disconnect() {}
      takeRecords() {
        return []
      }
    },
  )
  seen = {
    watched,
    near: (el) =>
      calls.get(el)?.([{ isIntersecting: true, target: el, intersectionRatio: 1 } as unknown as IntersectionObserverEntry], {} as IntersectionObserver),
  }
}

describe('the demos in the template panel', () => {
  it('stand under a heading of their own beside the ten templates, each with its picture and its name', async () => {
    await show(panel())
    expect(host.querySelectorAll('[data-template-id]')).toHaveLength(10)
    expect([...host.querySelectorAll('[data-demo-id]')].map((el) => el.getAttribute('data-demo-id'))).toEqual(demos.map((d) => d.id))
    expect([...host.querySelectorAll('h2, h3')].map((el) => el.textContent?.trim())).toContain('Demos')
    const { themes } = await loadDemos()
    for (const demo of demos) {
      const el = card(demo.id)
      expect(el?.tagName, demo.id).toBe('BUTTON')
      expect(el?.textContent, demo.id).toContain(demo.name.en)
      const canvas = drawn(el)?.querySelector('.editor-canvas-root') as HTMLElement
      expect(canvas.style.getPropertyValue('--color-primary'), demo.id).toBe(themes.find((t) => t.id === demo.themeId)?.tokens.color.primary)
    }
    await show(
      panel(() => {}, 'zh-CN'),
      'zh-CN',
    )
    expect([...host.querySelectorAll('h2, h3')].map((el) => el.textContent?.trim())).toContain('示例网站')
    expect(card('demo1')?.textContent).toContain(demos[0]?.name['zh-CN'])
  })

  it('are drawn only when they come near the screen', async () => {
    watchByHand()
    await show(panel())
    const pictures = () => [...host.querySelectorAll('[data-demo-id]')].filter((el) => drawn(el)?.querySelector('.editor-canvas-root'))
    expect(pictures()).toEqual([])
    const first = [...seen.watched].find((el) => card('demo1')?.contains(el))
    await act(async () => first && seen.near(first))
    await settle()
    expect(pictures().map((el) => el.getAttribute('data-demo-id'))).toEqual(['demo1'])
  })

  it('say what stays and what changes in the words of the templates, then save once', async () => {
    shop.plan = plan({ kept: 6, restyled: 2, replaced: 3, addedSections: 9, addedPages: 1 })
    const applied = vi.fn()
    await show(panel(applied))
    await press(card('demo11'))
    expect(host.querySelector('[data-demo-picked="demo11"]')).not.toBeNull()
    expect(document.activeElement?.textContent).toContain(demos[10]?.name.en)
    const said = host.querySelector('[data-template-changes]')?.textContent
    for (const line of [
      'Everything you made stays, and nothing of yours is deleted. Sections kept: 6.',
      startEn.move,
      'Sections of yours that change their look: 2.',
      'Example sections you never changed, swapped for new ones: 3.',
      'Example sections added to your pages: 9.',
      'New pages added: 1.',
      startEn.check,
      startEn.undo,
      startEn.private,
    ]) {
      expect(said).toContain(line)
    }
    expect(shop.puts).toEqual([])
    await act(async () => {
      button(startEn.use).click()
      button(startEn.use).click()
    })
    await settle()
    expect(shop.puts).toHaveLength(1)
    expect(shop.puts[0]).toMatchObject({ themeId: 'demo11', mode: 'switch_template', rearrangeBlocks: true, publish: false })
    expect(applied).toHaveBeenCalledOnce()
  })

  it('go back to the card that was picked, with the focus on it', async () => {
    await show(panel())
    await press(card('demo4'))
    await press(button(startEn.back))
    expect(document.activeElement).toBe(card('demo4'))
  })

  it('keep the owner’s own colors only where they can be read', async () => {
    const { themes } = await loadDemos()
    const same = themes[1]?.tokens.color
    shop.overrides = { color: { text: same?.background } } as ThemeOverrides
    await show(panel())
    await press(card('demo2'))
    expect(host.textContent).toContain(startEn.colorsGo)
    expect(host.textContent).not.toContain(startEn.colorsStay)
  })

  it('mark the one the shop uses', async () => {
    shop.themeId = 'demo9'
    shop.plan = plan({ ...NONE, addedPages: 0 })
    await show(panel())
    const marked = [...host.querySelectorAll('[data-demo-id], [data-template-id]')].filter((el) => el.textContent?.includes(startEn.inUse))
    expect(marked).toEqual([card('demo9')])
  })

  it('wait for a colleague, can only be looked at without the right to edit, and say when the shop changed meanwhile', async () => {
    shop.plan = plan(NONE, { editing: [{ name: 'Mei', route: '/factory' }] })
    await show(panel())
    await press(card('demo1'))
    expect(host.textContent).toContain('Mei is editing /factory right now.')
    expect(button(startEn.use).disabled).toBe(true)

    await act(async () => root.render(null))
    Object.assign(shop, { plan: plan(), canEdit: false })
    await show(panel())
    await press(card('demo1'))
    expect(button(startEn.use)).toBeUndefined()
    expect(host.textContent).toContain(startEn.readOnly)

    await act(async () => root.render(null))
    Object.assign(shop, { canEdit: true, answer: 409, reads: 0 })
    const applied = vi.fn()
    await show(panel(applied))
    await press(card('demo1'))
    await press(button(startEn.use))
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(startEn.conflict)
    expect(shop.reads).toBe(2)
    expect(applied).not.toHaveBeenCalled()
  })

  it('do not break the panel when the answer has none', async () => {
    const { demos: _none, ...old } = plan() as Record<string, unknown>
    shop.plan = old
    await show(panel())
    expect(host.querySelectorAll('[data-template-id]')).toHaveLength(10)
    expect(host.querySelectorAll('[data-demo-id]')).toHaveLength(0)
  })

  it('have the same new lines in both languages', () => {
    expect(Object.keys(startEn).sort()).toEqual(Object.keys(startZh).sort())
  })
})
