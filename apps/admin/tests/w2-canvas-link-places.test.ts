// @vitest-environment happy-dom
// Wave 2, lane "canvas", C1 and C3, block by block: every block of the registry that has a place for a link, in every look that
// draws it, also between the words of an article. A click opens that very link, only that one is changed, and one step of Undo
// takes it back. What the panel does is in w2-canvas-links.test.ts.
import { afterEach, describe, expect, it } from 'vitest'
import {
  apply,
  type Block,
  besideFact,
  type Carrier,
  canvas,
  carriersOf,
  click,
  clickLink,
  close,
  enterText,
  filled,
  hrefField,
  linkButtons,
  linkPanel,
  notify,
  open,
  type Props,
  part,
  parts,
  pressLinkButton,
  props,
  select,
  typing,
  undo,
  withAt,
} from './w2-canvas-box.ts'

afterEach(close)

const url = (href: string) => ({ kind: 'url', href })
const OLD = (n: number | string) => `https://old.example/${n}`
const NEW = 'https://new.example/page'

/** Clicks each of these links where it is drawn and gives it another address; nothing else of the section changes */
async function changeEach(id: string, places: readonly { path: string; href: string }[]): Promise<string[]> {
  const changed: string[] = []
  for (const { path, href } of places) {
    const drawn = [...canvas(id).querySelectorAll(`a[href="${href}"]`)][0]
    if (!drawn) continue
    const before = structuredClone(props(id))
    if (drawn.textContent?.trim()) {
      const followed = await clickLink(drawn)
      expect(followed, `${path} was followed`).toBe(false)
      expect(
        linkButtons().map((button) => button.dataset.ecPath),
        path,
      ).toEqual([path])
      await pressLinkButton()
    } else {
      // a picture with a link: a click chooses another picture, as before
      await select(id)
      await click(part(path))
    }
    expect(hrefField()?.value, path).toBe(href)
    await enterText(hrefField(), NEW)
    await apply()
    expect(linkPanel(), path).toBeNull()
    expect(props(id), path).toEqual(withAt(before, path, url(NEW)))
    await undo()
    expect(props(id), path).toEqual(before)
    changed.push(path)
  }
  return changed
}

const inEveryLook = ({ block }: Carrier, filledProps: Props): Block[] =>
  (block.variants ?? ['']).map((look, n) => ({ type: block.type, props: { ...filledProps, id: `look-${n}`, ...(look ? { _variant: look } : {}) } }))

describe('every block with a link', () => {
  const links = carriersOf('link')
  const isFree = (carrier: Carrier) => {
    const { props: example, places } = filled(carrier, () => url(OLD(1)))
    return !places.some((path) => besideFact(example, path))
  }
  it('is found in the registry', () => {
    expect(new Set(links.map(({ block }) => block.type)).size).toBeGreaterThanOrEqual(17)
  })

  it.each(links.filter(isFree).map((carrier) => [`${carrier.block.type} ${carrier.path}`, carrier] as const))(
    '%s: a click on it opens that very link, and changes no other',
    async (_name, carrier) => {
      const { props: before, places } = filled(carrier, (n) => url(OLD(n)))
      const looks = inEveryLook(carrier, before)
      await open(looks)
      const changed = new Set<string>()
      for (const look of looks) {
        for (const path of await changeEach(
          String(look.props.id),
          places.map((path, n) => ({ path, href: OLD(n + 1) })),
        ))
          changed.add(path)
      }
      // every one of them is drawn by at least one look
      expect([...changed].sort()).toEqual([...places].sort())
    },
    90_000,
  )

  const fixed = links.filter((carrier) => !isFree(carrier))
  it('is one that can be changed, all but the few that always stand beside a confirmed fact', () => {
    expect(fixed.length).toBeLessThanOrEqual(1)
  })
  it.each(fixed.map((carrier) => [`${carrier.block.type} ${carrier.path}`, carrier] as const))(
    '%s: always beside a confirmed fact, so a click says that, and nothing can be changed',
    async (_name, carrier) => {
      const { props: before } = filled(carrier, (n) => url(OLD(n)))
      await open([{ type: carrier.block.type, props: { ...before, id: 'one' } }])
      expect(await clickLink(canvas('one').querySelector(`a[href="${OLD(1)}"]`) as Element)).toBe(false)
      expect([linkButtons().length, linkPanel(), typing()]).toEqual([0, null, null])
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('confirmed facts'), 'info')
      await select('one')
      expect(parts()).toHaveLength(0)
    },
  )

  it.each(carriersOf('article').map((carrier) => [`${carrier.block.type} ${carrier.path}`, carrier] as const))(
    '%s: a link between the words of an article is one too',
    async (_name, carrier) => {
      const doc = (n: number) => ({
        blocks: [
          { type: 'p', children: [{ text: 'Before ' }, { text: 'linked words', link: url(OLD(`${n}-a`)) }, { text: ' behind' }] },
          { type: 'ul', items: [[{ text: 'plain' }], [{ text: 'linked words', bold: true, link: url(OLD(`${n}-b`)) }]] },
        ],
      })
      const { props: before, places } = filled(carrier, doc)
      await open([{ type: carrier.block.type, props: { ...before, id: 'article' } }])
      const all = places.flatMap((path, n) => [
        { path: `${path}.blocks.0.children.1.link`, href: OLD(`${n + 1}-a`) },
        { path: `${path}.blocks.1.items.1.0.link`, href: OLD(`${n + 1}-b`) },
      ])
      expect(await changeEach('article', all)).toEqual(all.map(({ path }) => path))
    },
    90_000,
  )
})
