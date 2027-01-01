// @vitest-environment happy-dom
// The template panel with the demos as a request of their own: the ten templates can be used at once, the demos join them when
// they arrive, and a demo answer that fails takes nothing away.
import { MESSAGES } from '@platform/i18n'
import { BUILTIN_DEMOS } from '@platform/renderer/builtin-demos'
import { FULL_BUILTIN_SITE_TEMPLATES } from '@platform/renderer/builtin-site-templates'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const read = vi.hoisted(() => ({ templates: vi.fn(), demos: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('@/app/editor/actions', () => ({ createHomeAction: vi.fn(), loadThemeAction: vi.fn(), saveThemeAction: vi.fn(), themeEditAction: vi.fn() }))
vi.mock('@/app/editor/template-start-action', () => ({ templateChoicesAction: read.templates, demoChoicesAction: read.demos }))

import { TemplateStart } from '@/app/editor/template-start'
import startEn from '@/app/editor/template-start/en.json'

const SITE = '11111111-1111-4111-8111-111111111111'
const NONE = { kept: 0, restyled: 0, replaced: 0, addedSections: 0, addedPages: 8 }
const home = (headline: string) => ({
  root: { props: { title: 'Home' } },
  content: [{ type: 'Hero', props: { id: 'hero', headline, media: { kind: 'none' }, align: 'start' } }],
})
const shop = { siteId: SITE, themeId: 'lighting-studio', overrides: {}, updatedAt: '1', canEdit: true, fresh: false, editing: [], factValues: {} }
const TEMPLATES = {
  ok: true,
  ...shop,
  choices: FULL_BUILTIN_SITE_TEMPLATES.map((t) => ({ templateId: t.id, industry: t.industry, themeId: t.themeId, home: home(t.id), ...NONE })),
}
const DEMOS = {
  ok: true,
  ...shop,
  demos: BUILTIN_DEMOS.map((d) => ({ demoId: d.id, industry: d.industry, themeId: d.themeId, home: home(d.id), ...NONE })),
}

let host: HTMLDivElement
let root: Root
const settle = () => act(async () => new Promise((done) => setTimeout(done, 30)))
const press = async (target: HTMLElement | null | undefined) => {
  await act(async () => target?.click())
  await settle()
}
const cards = (kind: 'template' | 'demo') => [...host.querySelectorAll<HTMLElement>(`[data-${kind}-id]`)].map((el) => el.getAttribute(`data-${kind}-id`))
const open = async () => {
  await act(async () =>
    root.render(
      h(
        NextIntlClientProvider,
        { locale: 'en', messages: MESSAGES.en },
        h(TemplateStart, { uiLocale: 'en', contentLocale: 'en', canEdit: true, siteId: SITE, pageId: null, requiredBlockIds: [], onApplied: () => {} }),
      ),
    ),
  )
  await settle()
  // the demos may come by themselves or on a button: both are a request of their own
  await press(host.querySelector<HTMLElement>('[data-demos-show]'))
}

beforeEach(() => {
  read.templates.mockReset().mockResolvedValue(TEMPLATES)
  read.demos.mockReset().mockResolvedValue(DEMOS)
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

describe('the demos as a second request of the template panel', () => {
  it('leaves the ten templates usable while the demos are on their way, then puts the twenty beside them', async () => {
    let arrive: (answer: unknown) => void = () => {}
    read.demos.mockReturnValue(
      new Promise((done) => {
        arrive = done
      }),
    )
    await open()
    expect(read.demos).toHaveBeenCalledTimes(1)
    expect(read.demos).toHaveBeenCalledWith(SITE, 'en')
    expect(cards('template')).toEqual(FULL_BUILTIN_SITE_TEMPLATES.map((t) => t.id))
    expect(cards('demo')).toEqual([])
    await press(host.querySelector<HTMLElement>('[data-template-id]'))
    expect(host.querySelector('[data-template-picked]')).not.toBeNull()
    await press([...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === startEn.back))

    await act(async () => arrive(DEMOS))
    await settle()
    expect(cards('demo')).toEqual(BUILTIN_DEMOS.map((d) => d.id))
    expect(cards('template')).toHaveLength(10)
    // neither answer is asked for twice
    expect(read.templates).toHaveBeenCalledTimes(1)
    expect(read.demos).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['is refused', () => Promise.resolve({ ok: false })],
    ['breaks off', () => Promise.reject(new Error('no network'))],
  ])('says so when the demo answer %s, keeps the templates, and asks again only for the demos', async (_how, answer) => {
    read.demos.mockImplementationOnce(answer)
    await open()
    expect(cards('template')).toHaveLength(10)
    expect(cards('demo')).toEqual([])
    expect(host.querySelector('[role="alert"]')?.textContent?.trim()).toBeTruthy()
    await press([...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === startEn.retry))
    expect(cards('demo')).toEqual(BUILTIN_DEMOS.map((d) => d.id))
    expect(read.templates).toHaveBeenCalledTimes(1)
    expect(read.demos).toHaveBeenCalledTimes(2)
  })
})
