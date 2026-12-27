// C4-05: a number an AI edit keeps from the old text of the block may keep its unit or noun, get a known translation of
// it, or lose it; it may not get another one. Ordinary wordings stay free, certificates are found in any letter case,
// and long text is checked quickly. Real server action and rows; the provider is stubbed.
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { aiProposeAction } from '@/app/editor/actions'
import { demoHomePage } from '@/app/editor/demo-page'
import { unsupported } from '@/editor/ai-values'
import { toPuckData } from '@/editor/puck-data'
import { MODEL_ENV, modelStub, openAiEditDb, type Person } from './site-ai-edit-fixture'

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

describe('AI edit: kept numbers, ordinary words and certificates', () => {
  let env: Awaited<ReturnType<typeof openAiEditDb>>
  let acme: Person
  let other: Person
  const model = modelStub()

  const rewrite = (from: string, to: string) => {
    model.answerWith({ ops: [{ op: 'replace', path: `/content/${hero}/props/headline`, value: to }], summary: 'New headline' })
    return aiProposeAction(toPuckData(withHeadline(from)), 'Rewrite the headline', 'en')
  }
  const expectOffered = async (from: string, to: string) => {
    const res = await rewrite(from, to)
    if (!res.ok) throw new Error(`"${to}" was refused: ${res.issues.join('; ')}`)
    expect(res.mode).toBe('gateway')
    expect(res.data.content[hero]?.props).toMatchObject({ headline: to })
  }
  const expectRefused = async (from: string, to: string, ...named: string[]) => {
    const res = await rewrite(from, to)
    if (res.ok) throw new Error(`"${to}" was offered for the page`)
    expect(res.issues.join('\n')).toMatch(/confirmed fact/i)
    for (const n of named) expect(res.issues.join('\n')).toContain(n)
  }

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

  it.each([
    '全国统一安装服务',
    '一对一周到服务',
    '一年四季都适用',
    'REACH NEW BUYERS',
    'NEW MARKETS WITHIN REACH',
    'FULLY CERTIFIED TEAM',
    'Ten in stock',
  ])('ordinary words are free: %s', async (to) => {
    await expectOffered(OLD, to)
  })

  it.each([
    // the word behind the number is dropped or, behind a phone number, changed
    ['Call 400-820-8820 today for a quote', 'Questions? Call 400-820-8820'],
    ['Call 400-820-8820 today for a quote', 'Call 400-820-8820 now'],
    ['Call +86 755 1234 5678 now', 'Tel +86 755 1234 5678'],
    ['We serve 500 customers', 'Happy customers: 500'],
    // a known translation
    ['Exports to 20 countries', '出口20个国家'],
    ['Exports to 20 countries', '出口20多个国家'],
    ['出口20个国家', 'Exports to 20 countries'],
    ['500 employees', '500名专业员工'],
    ['10 production lines', '10条生产线'],
    ['Delivery in 30 minutes', '30分钟送达'],
    ['500 pcs in stock', '现货500个产品'],
    // the same noun with other words around it
    ['500 skilled weavers', '500 weavers'],
    ['A 5-star hotel', 'Enjoy 5-star service'],
    ['10名设计师', '10名设计师团队'],
  ])('"%s" may become "%s"', async (from, to) => {
    await expectOffered(from, to)
  })

  it.each([
    ['500 employees', '500 dollars', '500'],
    ['500 employees', '500 lbs load', '500'],
    ['500 employees', '500美元', '500'],
    ['500 customers', '500 customer orders', '500'],
    ['500 customers', '500 dollars customers save', '500'],
    ['Trusted in 30 countries', 'Delivery in 30 minutes', '30'],
    ['Trusted in 30 countries worldwide', '30 minutes worldwide', '30'],
    ['Trusted in 30 countries', '30分钟送达', '30'],
    ['20 pcs', '出口20个国家', '20'],
    ['Call 400-820-8820 today', 'Call 400-820-8821 today', '8821'],
  ])('"%s" may not become "%s"', async (from, to, named) => {
    await expectRefused(from, to, named)
  })

  it.each([
    ['五十W面板', '50'],
    ['五十kW电机', '50'],
    ['Panels of fifty W', '50'],
    ['质保一年', '1年'],
    ['针对一年质保', '1年'],
  ])('a number in words needs support: %s', async (to, named) => {
    await expectRefused(OLD, to, named)
  })

  it.each([
    ['ROHS compliant lamps', 'ROHS'],
    ['ce certified', 'ce'],
    ['FSC/HACCP certified', 'FSC', 'HACCP'],
    ['REACH compliant lamps', 'REACH'],
    ['RoHS and REACH', 'RoHS', 'REACH'],
    ['FSC认证', 'FSC'],
  ])('a certificate needs support: %s', async (to, ...named) => {
    await expectRefused(OLD, to, ...named)
  })
  it.each([
    ['FSC certified', '通过FSC认证'],
    ['RoHS lamps', 'ROHS compliant lamps'],
    ['CE and REACH', 'ce certified, REACH compliant'],
  ])('a certificate the block shows may be written differently: "%s", "%s"', async (from, to) => {
    await expectOffered(from, to)
  })

  it("another workspace's facts support neither the number nor the certificate", async () => {
    await env.addFact(other, { n: 50 }, 'W')
    await env.addFact(other, { text: 'FSC certified' })
    await expectRefused(OLD, '五十W面板', '50')
    await expectRefused(OLD, 'FSC certified', 'FSC')
    who.session = other
    await expectOffered(OLD, '五十W面板')
    await expectOffered(OLD, 'FSC certified')
  })
})

describe('long numbers are checked quickly', () => {
  const page = (text: string) => ({ root: { props: {} }, content: [{ type: 'Hero', props: { id: 'hero', headline: text } }] })
  it.each([
    ['digits', `灯${'1'.repeat(64_000)}`],
    ['digits before a character', `${'1'.repeat(64_000)}灯`],
    ['digits with commas', `灯${'111,'.repeat(16_000)}1`],
    ['acronyms', `灯${'AB/'.repeat(21_000)}AB`],
    ['number words', `灯${'fifty '.repeat(10_000)}`],
  ])('%s next to Chinese text', (_what, text) => {
    let best = Number.POSITIVE_INFINITY
    for (let run = 0; run < 3 && best >= 500; run++) {
      const started = performance.now()
      // Text that did not change is never refused; an added number still is
      expect(unsupported(page(text), page(text), [], [])).toEqual([])
      expect(unsupported(page(text), page(`${text} 777 kg`), [], []).join()).toContain('777')
      best = Math.min(best, performance.now() - started)
    }
    expect(best).toBeLessThan(500)
  }, 170_000)
})
