// C4-05: a number an AI edit adds must be in a confirmed fact or in the old text of the block. Three gaps of that rule:
// numbers with more than one dot, support in other words or another language, and numbers not written with 0-9.
// Real server action and rows; the provider is stubbed.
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

type Fact = readonly [n: number, unit: string]

const home = demoHomePage('en')
const hero = home.content.findIndex((b) => b.type === 'Hero')
const OLD = 'Lamps for hotels'
const withHeadline = (text: string): PageData => {
  const page = structuredClone(home)
  const block = page.content[hero]
  if (!block) throw new Error('the demo page has no Hero')
  block.props.headline = text
  return page
}
const withText = (text: string): PageData => {
  const page = structuredClone(home)
  const block = { type: 'RichText', props: { id: 'contact', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text }] }] } } }
  page.content.push(block as unknown as PageData['content'][number])
  return page
}

describe('AI edit: what supports a number', () => {
  let env: Awaited<ReturnType<typeof openAiEditDb>>
  let acme: Person
  let other: Person
  const model = modelStub()

  const rewrite = (to: string, page: PageData) => {
    model.answerWith({ ops: [{ op: 'replace', path: `/content/${hero}/props/headline`, value: to }], summary: 'New headline' })
    return aiProposeAction(toPuckData(page), 'Rewrite the headline', 'en')
  }
  const expectOffered = async (to: string, page = withHeadline(OLD)) => {
    const res = await rewrite(to, page)
    if (!res.ok) throw new Error(`"${to}" was refused: ${res.issues.join('; ')}`)
    expect(res.mode).toBe('gateway')
    expect(res.data.content[hero]?.props).toMatchObject({ headline: to })
  }
  /** `named` is what the refusal has to point at */
  const expectRefused = async (to: string, named: string | RegExp, page = withHeadline(OLD)) => {
    const res = await rewrite(to, page)
    if (res.ok) throw new Error(`"${to}" was offered for the page`)
    expect(res.issues.join('\n')).toMatch(/confirmed fact/i)
    if (typeof named === 'string') expect(res.issues.join('\n')).toContain(named)
    else expect(res.issues.join('\n')).toMatch(named)
  }
  const confirm = (p: Person, [n, unit]: Fact) => env.addFact(p, { n }, unit)

  beforeAll(async () => {
    for (const [k, v] of Object.entries(MODEL_ENV)) vi.stubEnv(k, v)
    vi.stubGlobal('fetch', model.fetchStub)
    env = await openAiEditDb()
    who.getDb.mockResolvedValue(env.db)
    acme = await env.workspace('acme')
    other = await env.workspace('other')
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

  describe.each([
    { old: 'Call 400.820.8820', reworded: 'Questions? Call 400.820.8820 today', changed: 'Call 400.820.8821', named: '400.820.8821' },
    { old: 'Visit us on 12.05.2026', reworded: 'Meet our team on 12.05.2026', changed: 'Visit us on 13.05.2026', named: '13.05.2026' },
    { old: 'Yearly output 1.000.000 kg', reworded: 'We make 1.000.000 kg a year', changed: 'Yearly output 1.000.001 kg', named: '1.000.001' },
  ])('a page that already says "$old"', ({ old, reworded, changed, named }) => {
    it('can be edited in another block', async () => {
      await expectOffered('Good lamps', withText(old))
    })
    it('may keep the number in a new sentence', async () => {
      await expectOffered(reworded, withHeadline(old))
    })
    it('may not get another digit in it', async () => {
      await expectRefused(changed, named, withHeadline(old))
    })
  })

  describe('the same number in other words', () => {
    it.each<{ fact: Fact; to: string }>([
      { fact: [15, 'working days'], to: 'Delivery in 15 working days' },
      { fact: [15, 'working days'], to: '15个工作日' },
      { fact: [15, 'working days'], to: '15个工作日交货' },
      { fact: [15, '工作日'], to: 'Delivery in 15 working days' },
    ])('the fact $fact allows "$to"', async ({ fact, to }) => {
      await confirm(acme, fact)
      await expectOffered(to)
    })

    it.each([
      ['500 employees', '500 skilled employees'],
      ['500 employees', '500名员工'],
      ['15 working days', '15个工作日'],
      ['15个工作日', 'Delivery in 15 working days'],
    ])('the old text "%s" allows "%s"', async (old, to) => {
      await expectOffered(to, withHeadline(old))
    })

    it.each<{ fact: Fact; to: string; named: string }>([
      { fact: [50, 'W'], to: '50 kg', named: '50' },
      { fact: [50, 'W'], to: 'Lamps of 50 kg', named: '50' },
      { fact: [15, 'working days'], to: 'Delivery in 15 days', named: '15' },
      { fact: [15, 'days'], to: '15个工作日交货', named: '15' },
      { fact: [15, 'working days'], to: 'Delivery in 14 working days', named: '14' },
    ])('the fact $fact does not allow "$to"', async ({ fact, to, named }) => {
      await confirm(acme, fact)
      await expectRefused(to, named)
    })

    it.each([
      ['Lamps with 50 W', 'Lamps of 50 kg', '50'],
      ['500 employees', '600 skilled employees', '600'],
      ['500 employees', '600名员工', '600'],
      ['15 working days', '14个工作日', '14'],
    ])('the old text "%s" does not allow "%s"', async (old, to, named) => {
      await expectRefused(to, named, withHeadline(old))
    })

    it("another workspace's fact does not support it", async () => {
      await confirm(other, [15, 'working days'])
      await expectRefused('Delivery in 15 working days', '15')
      who.session = other
      await expectOffered('Delivery in 15 working days')
    })
  })

  describe('Arabic digits', () => {
    it.each(['٥٠ واط', 'مصباح ٥٠ واط'])('"%s" is refused without a fact', async (to) => {
      await expectRefused(to, /٥٠|50/)
    })
    it.each(['٥٠ واط', 'مصباح ٥٠ واط'])('"%s" is offered with a confirmed 50 W', async (to) => {
      await confirm(acme, [50, 'W'])
      await expectOffered(to)
    })
    it.each<Fact>([
      [60, 'W'],
      [50, 'kg'],
    ])('a confirmed %s %s does not allow "٥٠ واط"', async (...fact) => {
      await confirm(acme, fact)
      await expectRefused('٥٠ واط', /٥٠|50/)
    })
  })

  describe('numbers written as words', () => {
    const WORDS: readonly { to: string; fact: Fact; named: RegExp }[] = [
      { to: 'Lamps with a two-year warranty', fact: [2, 'years'], named: /two|2/i },
      { to: 'Two years of warranty', fact: [2, 'years'], named: /two|2/i },
      { to: 'Panels of fifty watts', fact: [50, 'W'], named: /fifty|50/i },
      { to: '五十瓦', fact: [50, 'W'], named: /五十|50/ },
      { to: '五十瓦面板灯', fact: [50, 'W'], named: /五十|50/ },
      { to: '十年质保', fact: [10, '年'], named: /十|10/ },
      { to: 'Twenty-five years of experience', fact: [25, 'years'], named: /twenty-five|25/i },
      { to: '二十五年经验', fact: [25, 'years'], named: /二十五|25/ },
    ]
    it.each(WORDS)('"$to" is refused without support', async ({ to, named }) => {
      await expectRefused(to, named)
    })
    it.each(WORDS)('"$to" is offered with the fact $fact', async ({ to, fact }) => {
      await confirm(acme, fact)
      await expectOffered(to)
    })
    it.each<{ to: string; fact: Fact; named: RegExp }>([
      { to: 'Lamps with a two-year warranty', fact: [3, 'years'], named: /two|2/i },
      { to: 'Lamps with a two-year warranty', fact: [2, 'months'], named: /two|2/i },
      { to: 'Panels of fifty watts', fact: [50, 'kg'], named: /fifty|50/i },
      { to: 'Twenty-five years of experience', fact: [5, 'years'], named: /twenty-five|25/i },
      { to: '二十五年经验', fact: [5, 'years'], named: /二十五|25/ },
    ])('"$to" is refused with only the fact $fact', async ({ to, fact, named }) => {
      await confirm(acme, fact)
      await expectRefused(to, named)
    })
    it.each([
      ['A 2-year warranty', 'Lamps with a two-year warranty'],
      ['Lamps with a two-year warranty', 'A 2-year warranty'],
      ['十年质保', '全系列十年质保'],
    ])('the old text "%s" allows "%s"', async (old, to) => {
      await expectOffered(to, withHeadline(old))
    })
    it.each([
      'one of our lamps',
      'two colours available',
      'Two in one lamp',
      'We ship often, days before the season',
      'Often days matter',
      '一站式服务',
      '十分可靠',
    ])('ordinary words stay free: %s', async (to) => {
      await expectOffered(to)
    })
  })
})
