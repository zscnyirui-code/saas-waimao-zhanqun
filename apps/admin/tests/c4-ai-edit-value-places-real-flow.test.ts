// C4-05: where a number is read and what may support it. Text is read as the visitor sees it, across formatted runs and
// in every text field of a block; ids, links, image references and layout settings are not text. Support comes from this
// workspace and this block only. Real rows, stubbed provider.
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { aiProposeAction } from '@/app/editor/actions'
import { demoHomePage } from '@/app/editor/demo-page'
import { toPuckData } from '@/editor/puck-data'
import { MODEL_ENV, modelStub, openAiEditDb, type Person } from './site-ai-edit-fixture'

const home = demoHomePage('en')
const heroPath = `/content/${home.content.findIndex((b) => b.type === 'Hero')}/props`
const ASSET = '3f7c1b2a-1c4d-4e5f-8a6b-0123456789ab'
type Run = { text: string; bold?: boolean }
const richText = (...paragraphs: Run[][]) => ({
  type: 'RichText',
  props: { id: 'text-50w', _v: 1, width: 'normal', content: { blocks: paragraphs.map((children) => ({ type: 'p', children })) } },
})
const withBlocks = (...blocks: unknown[]): PageData => {
  const page = structuredClone(home)
  page.content.push(...(blocks as PageData['content']))
  return page
}
const added = (value: unknown) => [{ op: 'add', path: '/content/-', value }]
const headline = (value: string) => [{ op: 'replace', path: `${heroPath}/headline`, value }]

describe('AI edit: where a number is read and what supports it', () => {
  let env: Awaited<ReturnType<typeof openAiEditDb>>
  let acme: Person
  let other: Person
  const model = modelStub()
  const propose = (ops: unknown[], page = home) => {
    model.answerWith({ ops, summary: 'Edit' })
    return aiProposeAction(toPuckData(page), 'Improve the page', 'en')
  }
  const expectOffered = async (ops: unknown[], page?: PageData) => {
    const res = await propose(ops, page)
    if (!res.ok) throw new Error(`refused: ${res.issues.join('; ')}`)
    expect(res.mode).toBe('gateway')
    expect(res.changed.length + res.removed.length).toBeGreaterThan(0)
  }
  const expectRefused = async (ops: unknown[], name: string, page?: PageData) => {
    const res = await propose(ops, page)
    if (res.ok) throw new Error(`${JSON.stringify(ops)} was offered for the page`)
    expect(res.issues.join('\n')).toMatch(/confirmed fact/i)
    expect(res.issues.join('\n')).toContain(name)
  }

  beforeAll(async () => {
    for (const [k, v] of Object.entries(MODEL_ENV)) vi.stubEnv(k, v)
    vi.stubGlobal('fetch', model.fetchStub)
    env = await openAiEditDb()
    who.getDb.mockResolvedValue(env.db)
    acme = await env.workspace('acme')
    other = await env.workspace('other')
    await env.addProduct(acme, 'AB-200A', 'Panel light')
    await env.addProduct(other, 'XZ-900B', 'Flood light')
  }, 120_000)
  beforeEach(async () => {
    who.session = acme
    await env.endFacts(acme)
    await env.endFacts(other)
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await env?.tdb.close()
  })

  describe('text split over formatted runs', () => {
    const split = richText([{ text: 'Delivers ' }, { text: '50', bold: true }, { text: ' W of light' }])

    it('is refused as one value', async () => {
      await expectRefused(added(split), '50')
    })
    it('is offered when the whole value is confirmed', async () => {
      await env.addFact(acme, { n: 50 }, 'W')
      await expectOffered(added(split))
    })
    it('a unit in the next run counts', async () => {
      await env.addFact(acme, { n: 50 }, 'kg')
      await expectRefused(added(split), '50')
    })
    it('digits split over two runs are one number', async () => {
      await env.addFact(acme, { n: 3 }, 'm')
      await expectRefused(added(richText([{ text: 'A ' }, { text: '3', bold: true }, { text: '0 m cable' }])), '30')
    })
    it('the old text may be formatted differently', async () => {
      const page = withBlocks(richText([{ text: 'Delivers 50 W of light' }]))
      const at = page.content.length - 1
      await expectOffered([{ op: 'replace', path: `/content/${at}/props/content/blocks/0/children`, value: split.props.content.blocks[0]?.children }], page)
    })
  })

  describe('every text field is read', () => {
    it.each([
      ['a second line', [{ op: 'add', path: `${heroPath}/subheadline`, value: 'Lamps with 50 W' }]],
      ['a button', [{ op: 'add', path: `${heroPath}/primaryAction`, value: { label: 'See 50W lamps', link: { kind: 'inquiry' } } }]],
      ['the text for an image', [{ op: 'add', path: `${heroPath}/media`, value: { kind: 'image', image: { assetId: ASSET, alt: 'A 50W lamp' } } }]],
      ['the page title', [{ op: 'replace', path: '/root/props/title', value: 'Lamps with 50 W' }]],
      ['the page description', [{ op: 'replace', path: '/root/props/description', value: 'Lamps with 50 W' }]],
      [
        'a list title',
        added({
          type: 'FeatureStrip',
          props: {
            id: 'strip',
            _v: 1,
            items: [
              { icon: 'zap', title: '50 W' },
              { icon: 'box', title: 'Stock' },
            ],
          },
        }),
      ],
    ])('%s', async (_where, ops) => {
      await expectRefused(ops, '50')
    })
  })

  describe('what is not text is not read', () => {
    it.each([
      ['a product link', [{ op: 'add', path: `${heroPath}/primaryAction`, value: { label: 'See lamp', link: { kind: 'product', productId: ASSET } } }]],
      [
        'a web address',
        [{ op: 'add', path: `${heroPath}/primaryAction`, value: { label: 'See lamp', link: { kind: 'url', href: 'https://shop.example/lamp-50w' } } }],
      ],
      ['an image', [{ op: 'add', path: `${heroPath}/media`, value: { kind: 'image', image: { assetId: ASSET, alt: 'A lamp' } } }]],
      ['a video number', added({ type: 'Video', props: { id: 'video-5a', _v: 1, title: 'Tour', video: { provider: 'youtube', videoId: 'dQw4w9Wg-5A' } } })],
      ['a block id', added(richText([{ text: 'Good lamps' }]))],
      ['a layout setting', added({ type: 'Image', props: { id: 'picture', _v: 1, image: null, aspect: '16:9' } })],
    ])('%s', async (_what, ops) => {
      await expectOffered(ops)
    })
  })

  describe('support', () => {
    it("comes from the block's own old text, in any of its fields", async () => {
      const page = structuredClone(home)
      const hero = page.content.find((b) => b.type === 'Hero')
      if (!hero) throw new Error('the demo page has no Hero')
      hero.props.subheadline = 'Lamps with 50 W'
      await expectOffered(headline('Our 50W lamps'), page)
    })
    it('does not come from another block', async () => {
      await expectRefused(headline('Our 50W lamps'), '50', withBlocks(richText([{ text: 'Delivers 50 W of light' }])))
    })
    it('untouched numbers elsewhere on the page do not stop an edit, also when blocks move', async () => {
      const page = withBlocks({ type: 'Spacer', props: { id: 'gap', _v: 1, size: 'md', divider: false } }, richText([{ text: 'Delivers 50 W of light' }]))
      await expectOffered(headline('Good lamps'), page)
      await expectOffered([{ op: 'remove', path: `/content/${page.content.length - 2}` }], page)
    })
    it("comes from this workspace's confirmed facts only", async () => {
      await env.addFact(other, { n: 70 }, 'W')
      await env.addFact(other, { text: 'ISO 9001' })
      await env.addFact(acme, { n: 70 }, 'W', 'DRAFT')
      await expectRefused(headline('Our 70W lamps'), '70')
      await expectRefused(headline('ISO 9001 certified'), 'ISO 9001')
      who.session = other
      await expectOffered(headline('Our 70W lamps'))
      await expectOffered(headline('ISO 9001 certified'))
    })
    it('ends when the fact expires', async () => {
      await env.addFact(acme, { n: 70 }, 'W')
      await expectOffered(headline('Our 70W lamps'))
      await env.endFacts(acme, 'EXPIRED')
      await expectRefused(headline('Our 70W lamps'), '70')
    })
  })

  describe('model names', () => {
    it('a model of this workspace may be named', async () => {
      await expectOffered(headline('Meet the AB-200A panel light'))
    })
    it('it does not support other numbers', async () => {
      await expectRefused(headline('AB-200A with 50 W'), '50')
      await expectRefused(headline('Rated 200A'), '200')
      await expectRefused(headline('Meet the AB-200A5 panel light'), '200')
    })
    it("another workspace's model may not be named", async () => {
      await expectRefused(headline('Meet the XZ-900B flood light'), '900')
      who.session = other
      await expectOffered(headline('Meet the XZ-900B flood light'))
    })
  })

  it('the rule also holds when the typed text is copied without a model', async () => {
    vi.stubEnv('AI_GATEWAY_API_KEY', '')
    try {
      const ask = (text: string) => aiProposeAction(toPuckData(home), `Change the headline to ${text}`, 'en')
      expect(await ask('Good lamps')).toMatchObject({ ok: true, mode: 'sandbox' })
      const res = await ask('Certified for 15 working days')
      if (res.ok) throw new Error('an unsupported number was offered')
      expect(res.issues.join('\n')).toContain('15')
    } finally {
      vi.stubEnv('AI_GATEWAY_API_KEY', MODEL_ENV.AI_GATEWAY_API_KEY)
    }
  })
})
