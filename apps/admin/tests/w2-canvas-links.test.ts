// @vitest-environment happy-dom
// Wave 2, lane "canvas", C1, C3, C4: the link of a button is changed where the button stands (block by block: see
// w2-canvas-link-places.test.ts). One change is one step of Undo. Unsafe addresses are refused, and links that are not the
// section's own say where they are changed.
import { afterEach, describe, expect, it } from 'vitest'
import {
  apply,
  at,
  canvas,
  chooseKind,
  click,
  clickLink,
  close,
  enterText,
  FACT,
  focused,
  GONE_PAGE,
  hrefField,
  KNOWN_PAGE,
  kindField,
  LANGS,
  linkButtons,
  linkPanel,
  make,
  notify,
  open,
  own,
  PAUSE,
  PRODUCT,
  type Props,
  part,
  parts,
  press,
  pressLinkButton,
  props,
  SITE,
  said,
  select,
  settle,
  store,
  typing,
  undo,
} from './w2-canvas-box.ts'

afterEach(close)

const url = (href: string) => ({ kind: 'url', href })
const OLD = (n: number | string) => `https://old.example/${n}`
const NEW = 'https://new.example/page'
const cta = (link: object = url(OLD(1))) => make('CtaBanner', 'cta', { headline: 'Our lamps', action: { label: 'Ask us', link } })
const linkOf = (id: string) => canvas(id).querySelector('a') as Element
/** Clicks the button and then "Link" beside it */
const openPanel = async (id = 'cta', link: Element = linkOf(id)) => {
  await clickLink(link)
  expect(linkButtons()).toHaveLength(1)
  await pressLinkButton()
  expect(linkPanel()).not.toBeNull()
}

describe('beside the words', () => {
  it('stands the Link button, while the words are typed over as before; both changes stay', async () => {
    await open([cta()])
    await clickLink(linkOf('cta'))
    const field = typing() as HTMLElement
    expect(field.textContent).toBe('Ask us')
    expect(linkButtons()).toHaveLength(1)
    // it is no part of the markup of the website
    expect(linkButtons()[0]?.closest('.ec-html')).toBeNull()
    field.textContent = 'Write to us'
    await pressLinkButton()
    expect(at(props('cta'), 'action.label')).toBe('Write to us')
    await settle(PAUSE)
    await enterText(hrefField(), NEW)
    await apply()
    expect(props('cta').action).toEqual({ label: 'Write to us', link: url(NEW) })
    await undo()
    expect(props('cta').action).toEqual({ label: 'Write to us', link: url(OLD(1)) })
    await undo()
    expect(props('cta').action).toEqual({ label: 'Ask us', link: url(OLD(1)) })
  })

  it('it goes away with a click on words that are no link', async () => {
    await open([cta()])
    await clickLink(linkOf('cta'))
    expect(linkButtons()).toHaveLength(1)
    await click(canvas('cta').querySelector('h2'))
    expect(typing()?.textContent).toBe('Our lamps')
    expect(linkButtons()).toHaveLength(0)
  })

  it('the markup on the canvas is the same again afterwards', async () => {
    await open([cta()])
    const html = () => canvas('cta').querySelector('.ec-html')?.innerHTML
    const before = html()
    await openPanel()
    await press(hrefField() as Element, 'Escape')
    expect(html()).toBe(before)
  })
})

describe('links that look the same', () => {
  it('are told apart: the second of three files with one name and one address', async () => {
    const items = [1, 2, 3].map(() => ({ title: 'Price list', fileType: 'PDF', link: { kind: 'inquiry' } }))
    await open([make('DownloadList', 'files', { title: 'Files', items })])
    await openPanel('files', canvas('files').querySelectorAll('a')[1] as Element)
    await chooseKind('url')
    await enterText(hrefField(), NEW)
    await apply()
    expect((props('files').items as Props[]).map(({ link }) => link)).toEqual([{ kind: 'inquiry' }, url(NEW), { kind: 'inquiry' }])
  })

  it('are told apart in two sections, one of them inside another', async () => {
    const button = (id: string) => make('Button', id, { action: { label: 'Go', link: url(OLD(1)) } })
    await open([
      button('outside'),
      make('Section', 'around', { children: [make('Columns', 'columns', { first: [button('left')], second: [button('inside')] })] }),
    ])
    await openPanel('inside')
    await enterText(hrefField(), NEW)
    await apply()
    expect(['outside', 'left', 'inside'].map((id) => at(props(id), 'action.link'))).toEqual([url(OLD(1)), url(OLD(1)), url(NEW)])
    await undo()
    expect(at(props('inside'), 'action.link')).toEqual(url(OLD(1)))
  })
})

describe('the panel', () => {
  const WORDS = {
    en: { button: /link/i, unsafe: 'Only https://, mailto: or tel: links are allowed', id: 'Please enter a valid UUID' },
    'zh-CN': { button: /链接/, unsafe: '仅允许 https://、mailto: 或 tel: 安全链接', id: '请输入合法 UUID' },
  }

  it.each(LANGS)('offers what the settings offer, in %s', async (ui) => {
    await open([cta()], { ui })
    await clickLink(linkOf('cta'))
    expect(linkButtons()[0]?.textContent).toMatch(WORDS[ui].button)
    await pressLinkButton()
    expect(linkPanel()?.textContent).toMatch(WORDS[ui].button)
    // a button always leads somewhere, so there is no empty choice
    expect([...(kindField()?.options ?? [])].map((option) => option.value).sort()).toEqual(['category', 'inquiry', 'page', 'product', 'url'])
  })

  it.each([
    ['page', 'pageId', KNOWN_PAGE],
    ['product', 'productId', PRODUCT],
    ['category', 'categoryId', PRODUCT],
  ])('takes a %s', async (kind, key, id) => {
    await open([cta()])
    await openPanel()
    await chooseKind(kind)
    const field = linkPanel()?.querySelector('input:not([type="url"]):not([type="checkbox"])')
    await enterText(field, 'not-an-id')
    await apply()
    expect(linkPanel()?.querySelector('[role="alert"]')?.textContent).toContain(WORDS.en.id)
    expect(at(props('cta'), 'action.link')).toEqual(url(OLD(1)))
    await enterText(linkPanel()?.querySelector('input:not([type="url"]):not([type="checkbox"])'), id)
    await apply()
    expect(linkPanel()).toBeNull()
    expect(at(props('cta'), 'action.link')).toEqual({ kind, [key]: id })
  })

  it.each(['mailto:sales@example.com', 'tel:+8613800000000', 'https://example.com/a?b=1#c'])('takes the address %s', async (href) => {
    await open([cta({ kind: 'inquiry' })])
    await openPanel()
    await chooseKind('url')
    await enterText(hrefField(), href)
    await apply()
    expect(at(props('cta'), 'action.link')).toEqual(url(href))
  })

  const UNSAFE = [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'http://example.com',
    'https://user:secret@example.com',
    '//example.com',
    'example.com',
  ]
  it.each(LANGS.flatMap((ui) => UNSAFE.map((href) => [ui, href] as const)))('refuses, in %s, the address %s and says why', async (ui, href) => {
    await open([cta()], { ui })
    const before = structuredClone(props('cta'))
    const steps = store().history.histories.length
    await openPanel()
    await enterText(hrefField(), href)
    await apply()
    expect(linkPanel()?.querySelector('[role="alert"]')?.textContent).toContain(WORDS[ui].unsafe)
    await settle(PAUSE)
    expect(props('cta')).toEqual(before)
    expect(store().history.histories).toHaveLength(steps)
  })

  it('refuses an address that was emptied, and keeps the old one', async () => {
    await open([cta()])
    await openPanel()
    await enterText(hrefField(), '')
    await apply()
    expect(linkPanel()?.querySelector('[role="alert"]')?.textContent?.trim()).toBeTruthy()
    expect(at(props('cta'), 'action.link')).toEqual(url(OLD(1)))
  })

  it('a link the section can do without is taken away with the empty choice', async () => {
    await open([make('Announcement', 'news', { text: 'We moved', linkLabel: 'Read more', link: url(OLD(1)) })])
    await openPanel('news')
    await chooseKind('')
    await apply()
    expect(Object.hasOwn(props('news'), 'link')).toBe(false)
    expect(canvas('news').querySelector('a')).toBeNull()
    await undo()
    expect(props('news').link).toEqual(url(OLD(1)))
  })

  it('writes nothing until it is told to, and then one step for Undo however much was typed', async () => {
    await open([cta()])
    const before = structuredClone(props('cta'))
    await openPanel()
    await settle(PAUSE)
    const steps = store().history.histories.length
    for (const words of ['https://n', 'https://new.ex', NEW]) {
      await enterText(hrefField(), words)
      await settle(PAUSE)
      expect(props('cta')).toEqual(before)
    }
    await apply()
    await settle(PAUSE)
    expect(store().history.histories).toHaveLength(steps + 1)
    await undo()
    expect(props('cta')).toEqual(before)
  })

  describe('a page that is gone', () => {
    const GONE = { en: /page.*(?:not|no longer|gone|deleted|missing)/i, 'zh-CN': /页面.*(?:不存在|不在|没有|找不到|删除)/ }
    const note = () => linkPanel()?.querySelector('[data-ec-link-missing]')

    it.each(LANGS)('is said, in %s', async (ui) => {
      await open([cta({ kind: 'page', pageId: GONE_PAGE })], { ui })
      await openPanel()
      expect(note()?.textContent).toMatch(GONE[ui])
      expect(note()?.getAttribute('role')).toMatch(/^(?:alert|status)$/)
      // it goes with the choice of one that is there
      await enterText(linkPanel()?.querySelector('input:not([type="url"]):not([type="checkbox"])'), KNOWN_PAGE)
      expect(note() ?? null).toBeNull()
    })

    it('is not said of a page that is there, nor while the pages are not known', async () => {
      await open([cta({ kind: 'page', pageId: KNOWN_PAGE })])
      await openPanel()
      expect(note() ?? null).toBeNull()
      await close()
      await open([cta({ kind: 'page', pageId: GONE_PAGE })], { site: null })
      await openPanel()
      expect(note() ?? null).toBeNull()
    })
  })
})

describe('with the keyboard', () => {
  it('the links of the selected section are buttons with a name, and Escape gives the focus back', async () => {
    await open([
      make('Hero', 'hero', {
        headline: 'Lamps',
        media: { kind: 'none' },
        primaryAction: { label: 'First', link: url(OLD(1)) },
        secondaryAction: { label: 'Second', link: url(OLD(2)) },
      }),
      cta(),
    ])
    expect(parts()).toHaveLength(0)
    await select('hero')
    expect(parts().map((button) => [button.dataset.ecPart, button.dataset.ecPath])).toEqual([
      ['link', 'primaryAction.link'],
      ['link', 'secondaryAction.link'],
    ])
    const second = part('secondaryAction.link') as HTMLElement
    // which one it is can be heard: the words of the button are in its name
    expect(second.getAttribute('aria-label') ?? second.textContent).toContain('Second')
    second.focus()
    await click(second)
    expect(linkPanel()?.contains(focused())).toBe(true)
    expect(hrefField()?.value).toBe(OLD(2))
    await enterText(hrefField(), NEW)
    await press(hrefField() as Element, 'Escape')
    expect(linkPanel()).toBeNull()
    expect(focused()).toBe(part('secondaryAction.link'))
    expect(at(props('hero'), 'secondaryAction.link')).toEqual(url(OLD(2)))

    await click(part('secondaryAction.link'))
    await enterText(hrefField(), NEW)
    await apply()
    expect(focused()).toBe(part('secondaryAction.link'))
    expect([at(props('hero'), 'primaryAction.link'), at(props('hero'), 'secondaryAction.link')]).toEqual([url(OLD(1)), url(NEW)])
    await select('cta')
    expect(parts().map((button) => button.dataset.ecPath)).toEqual(['action.link'])
  })

  it('also in a section inside a section', async () => {
    await open([make('Section', 'around', { children: [cta()] })])
    await select('cta')
    await click(part('action.link'))
    await enterText(hrefField(), NEW)
    await apply()
    expect(at(props('cta'), 'action.link')).toEqual(url(NEW))
  })

  it('Escape in the panel that the Link button opened gives the focus back to it', async () => {
    await open([cta()])
    await clickLink(linkOf('cta'))
    linkButtons()[0]?.focus()
    await pressLinkButton()
    await press(hrefField() as Element, 'Escape')
    expect(linkPanel()).toBeNull()
    expect(linkButtons()).toHaveLength(1)
    expect(focused()).toBe(linkButtons()[0])
    expect(at(props('cta'), 'action.link')).toEqual(url(OLD(1)))
  })

  it('everything to press is 44 pixels high', async () => {
    await open([cta()])
    await select('cta')
    await openPanel()
    const pressed = [...linkButtons(), ...parts(), linkPanel()?.querySelector('button[data-ec-link-apply]')] as HTMLElement[]
    expect(pressed.length).toBeGreaterThanOrEqual(3)
    for (const button of pressed)
      expect(`${button.className} ${button.style.minHeight}`).toMatch(/(?:^|\s)(?:min-h-11|h-11|size-11|min-h-\[44px\]|44px)(?:\s|$)/)
  })
})

describe('links that are not the section’s own', () => {
  const nothingToEdit = () => {
    expect(linkButtons()).toHaveLength(0)
    expect(linkPanel()).toBeNull()
  }

  it.each(LANGS)('the menu of the website says that it is changed in the menu, in %s', async (ui) => {
    await open([make('Header', 'head', { _variant: 'mega-menu', ctaLabel: 'Ask us', ctaLink: url(OLD(1)) })], { ui })
    const entry = canvas('head').querySelector('.mega-menu a') as Element
    expect(entry.textContent).toBe('From the menu')
    const before = structuredClone(props('head'))
    expect(await clickLink(entry)).toBe(false)
    nothingToEdit()
    expect(typing()).toBeNull()
    expect(said()).toMatch(ui === 'en' ? /menu/i : /菜单/)
    await select('head')
    expect(parts().map((button) => button.dataset.ecPath)).toEqual(['ctaLink'])
    expect(props('head')).toEqual(before)
  })

  it.each(LANGS)('the button to the inquiry form says so, in %s, and its words are still typed over', async (ui) => {
    await open([make('InquiryBar', 'bar', { text: 'Any question?', buttonLabel: 'Ask now' })], { ui })
    expect(await clickLink(linkOf('bar'))).toBe(false)
    expect(typing()?.textContent).toBe('Ask now')
    nothingToEdit()
    expect(said()).toMatch(ui === 'en' ? /inquiry form/i : /询盘表单/)
    await select('bar')
    expect(parts()).toHaveLength(0)
  })

  it('a product asks for another product, as before', async () => {
    await open([make('RelatedProducts', 'related', { productIds: [PRODUCT] })])
    const detail = canvas('related').querySelector('[data-product-id] a') as Element
    expect(detail).not.toBeNull()
    expect(await clickLink(detail)).toBe(false)
    nothingToEdit()
    expect(document.querySelector('dialog[open]')?.textContent).toContain('Choose a product')
    await select('related')
    expect(parts()).toHaveLength(0)
  })

  it.each(LANGS)('beside a confirmed fact it says that it is one, in %s', async (ui) => {
    const doc = { blocks: [{ type: 'p', children: [{ $fact: FACT }, { text: 'our people', link: url(OLD(1)) }] }] }
    await open([make('RichText', 'text', { content: doc })], { ui })
    expect(await clickLink(linkOf('text'))).toBe(false)
    nothingToEdit()
    expect(typing()).toBeNull()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining(ui === 'en' ? 'confirmed facts' : '已确认的事实'), 'info')
    await select('text')
    expect(parts()).toHaveLength(0)
    expect(own(props('text')).content).toEqual(doc)
  })
})

describe('where nothing may be changed', () => {
  it.each([
    ['a member who may only read', { canEdit: false }],
    ['the advanced editor', { clickEdit: false }],
  ])('%s gets no button, no list and no panel, and links still lead nowhere', async (_name, options) => {
    await open([cta()], { site: SITE, ...options })
    const before = structuredClone(props('cta'))
    expect(await clickLink(linkOf('cta'))).toBe(false)
    await select('cta')
    expect([linkButtons().length, parts().length, linkPanel(), typing()]).toEqual([0, 0, null, null])
    expect(props('cta')).toEqual(before)
  })
})
