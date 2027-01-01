// #2296, review round 2 (K3): the section that carries `#inquiry` around a form's block takes nothing from the look of the block: it keeps
// the padding above and below that it has without that section, on a wide screen and on a phone, and none is added around it. The published
// page is read with its published stylesheet.
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompileInput, createStaticSiteRenderer } from '../src/index.ts'

interface El {
  readonly children: Iterable<El>
  readonly parentElement: El | null
  closest(sel: string): El | null
  matches(sel: string): boolean
  replaceWith(...nodes: El[]): void
}
interface Win {
  readonly document: { write(html: string): void; querySelector(sel: string): El | null }
  getComputedStyle(el: El): { getPropertyValue(name: string): string }
}
const { Window } = createRequire(import.meta.resolve('vitest'))('happy-dom') as { Window: new (opts?: Record<string, unknown>) => Win }

type Block = { readonly type: string; readonly props: Record<string, unknown> }
const renderer = createStaticSiteRenderer()
const block = (type: string, id: string, props: Record<string, unknown> = {}): Block => ({
  type,
  props: { ...(renderer.fullBlockRegistry.get(type)?.defaults ?? {}), ...props, id, _v: 1 },
})
const TEXTS = { title: 'Talk to us', submitLabel: 'Send', consentText: 'I agree.' }
const contactForm = block('ContactForm', 'write-us', TEXTS)
const cart = block('InquiryCart', 'basket', { ...TEXTS, emptyText: 'Empty' })
const consult = (variant: string) =>
  block('Consult', 'consult', { ...TEXTS, _variant: variant, successMessage: 'OK', channels: [], salesReps: [], slots: [], wizardSteps: [] })
const distributor = block('GlobalTrade', 'distributor', {
  _variant: 'distributor-program',
  title: 'Become a distributor',
  regions: ['Europe'],
  checkpoints: [],
  configOptions: [],
  certificates: [],
})
const SCREENS = [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const

function publish(content: readonly Block[], theme?: CompileInput['theme']) {
  const demo = buildDemoCompileInput()
  const page = () => ({ root: { props: { title: 'Home' } }, content: structuredClone(content) })
  const pages = demo.site.pages.map((p) =>
    p.type === 'HOME' ? { ...p, document: { schemaVersion: 1, locales: { en: page(), 'zh-CN': page() } } } : p,
  ) as CompileInput['site']['pages']
  const settings = theme ? { ...demo.site.settings, theme: { id: theme.id } } : demo.site.settings
  const release = renderer.compileStaticSiteRelease({ ...demo, ...(theme ? { theme } : {}), site: { settings, pages } })
  return { html: release.files['index.html']?.content ?? '', css: release.files[release.hashedCssPath]?.content ?? '' }
}

/** What stands above and below the block that holds the first inquiry form, with and without the section put around it. */
function padding({ html, css }: ReturnType<typeof publish>, screen: { width: number; height: number }) {
  const win = new Window({
    ...screen,
    settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableJavaScriptEvaluation: false, handleDisabledFileLoadingAsSuccess: true },
  })
  win.document.write(html.replace('</head>', () => `<style>${css}</style></head>`))
  const own = win.document.querySelector('main form[data-inquiry-form]')?.closest('section')
  if (!own) throw new Error('No block with an inquiry form')
  const of = (el: El) => ['padding-block', 'padding-top', 'padding-bottom'].map((name) => win.getComputedStyle(el).getPropertyValue(name)).join('|')
  const around = own.parentElement?.matches('.inquiry-anchor') ? own.parentElement : null
  const now = of(own)
  const added = around ? of(around) : ''
  if (around) around.replaceWith(...[...around.children])
  return { now, added, without: of(own), wrapped: around !== null }
}

describe('K3: the block of a form keeps its padding', () => {
  const cases = SCREENS.flatMap(([screen, size]) =>
    (
      [
        ['ContactForm', contactForm],
        ['InquiryCart', cart],
        ['distributor form', distributor],
        ...['callback', 'sample-request', 'modal'].map((variant) => [`Consult ${variant}`, consult(variant)] as const),
      ] as const
    ).map(([name, form]) => [screen, name, size, form] as const),
  )
  it.each(cases)('%s: %s', (_screen, _name, size, form) => {
    const { now, added, without } = padding(publish([form]), size)
    // a block directly on the page has the section padding of the theme, 3.5rem (56 px) here
    expect(without).toMatch(/^3\.5rem\|/)
    expect(now).toBe(without)
    expect(added.replace(/0(?:px|rem)?|\|/g, '')).toBe('')
  })

  it.each(SCREENS)('%s: in every theme', (_screen, size) => {
    const wrong: string[] = []
    for (const theme of renderer.builtinThemes)
      for (const form of [contactForm, cart]) {
        const { now, without } = padding(publish([form], theme), size)
        if (!/^[1-9]/.test(without) || now !== without) wrong.push(`${theme.id} ${form.type}: ${now} instead of ${without}`)
      }
    expect(wrong).toEqual([])
  })

  it.each(SCREENS)('%s: inside a section or a column it has none of its own, with or without', (_screen, size) => {
    for (const around of [
      block('Section', 'around', { children: [contactForm] }),
      block('Columns', 'cols', { ratio: '1:1', first: [contactForm], second: [], third: [] }),
    ]) {
      const { now, added, without } = padding(publish([around]), size)
      expect(now, around.type).toBe(without)
      expect(added.replace(/0(?:px|rem)?|\|/g, ''), around.type).toBe('')
    }
  })
})
