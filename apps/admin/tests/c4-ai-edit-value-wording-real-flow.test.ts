// C4-05: every number and certificate in the text an AI edit proposes needs support: a confirmed fact of this workspace
// with the same value and unit, or the same number and unit in the old text of the block. Everything else is refused by
// name, whatever word follows. Only the short list of ordinary wordings below is free. Real rows, stubbed provider.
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

type Fact = readonly [value: Record<string, unknown>, unit?: string]

const home = demoHomePage('en')
const hero = home.content.findIndex((b) => b.type === 'Hero')
const OLD = 'Lamps for hotels'

function pageWithHeadline(text: string): PageData {
  const page = structuredClone(home)
  const block = page.content[hero]
  if (!block) throw new Error('the demo page has no Hero')
  block.props.headline = text
  return page
}

// [new headline, what the refusal has to name]
const NEEDS_SUPPORT: readonly (readonly [string, ...string[]])[] = [
  // units in every spelling
  ['50-watt panels', '50'],
  ['50 W panel', '50'],
  ['550Wp panel', '550'],
  ['50W/m² output', '50'],
  ['50W-60W range', '50', '60'],
  ['50～60W', '50', '60'],
  ['100-240V input', '100', '240'],
  ['AC100-240V input', '100', '240'],
  ['110/240V', '110', '240'],
  ['50/60Hz', '50', '60'],
  ['from 50 up to 60 watts', '50', '60'],
  ['2.5kW motor', '2.5'],
  ['2,5 kW motor', '2,5'],
  ['1,200kg load', '1,200'],
  ['.5 mm thick', '5'],
  ['100 kVA', '100'],
  ['Rated current 5 A', '5'],
  ['额定电流6安', '6'],
  ['2升水箱', '2'],
  ['５０瓦', '50'],
  ['5000毫安时', '5000'],
  ['12" display', '12'],
  ['12in display', '12'],
  ['3/4" pipe', '3', '4'],
  ['999×600×20 mm', '999', '600', '20'],
  ['100*50*20cm', '100', '50', '20'],
  ['M8 bolts', '8'],
  ['Grade 304 stainless steel', '304'],
  ['±0.02 mm', '0.02'],
  ['Works down to -50°C', '50'],
  ['-20 to 60°C', '20', '60'],
  ['耐温80℃', '80'],
  ['200gsm fabric', '200'],
  ['3000K warm white', '3000'],
  ['CRI 90', '90'],
  ['99.9% purity', '99.9'],
  ['30% faster', '30'],
  // quantities, times, money and counts, with any word or none behind the number
  ['50K pcs monthly', '50K'],
  ['2M units per year', '2M'],
  ['1.5 million pieces per year', '1.5'],
  ['月产能10万件', '10'],
  ['月产50000只', '50000'],
  ['500 件起订', '500'],
  ['10吨产能', '10'],
  ['MOQ 500', '500'],
  ['Power: 50', '50'],
  ['500 employees', '500'],
  ['5000 m² factory', '5000'],
  ['exported to 50 countries', '50'],
  ['20余年经验', '20'],
  ['20+ years', '20'],
  ['2-year warranty', '2'],
  ['15 working days', '15'],
  ['15个工作日', '15'],
  ['7 to 10 working days', '7', '10'],
  ['3天交货', '3'],
  ['48-hour delivery', '48'],
  ['$50', '50'],
  ['US$ 12.50', '12.50'],
  ['20 production lines', '20'],
  ['5 stars', '5'],
  // names, places and phone numbers are not on the free list
  ['Model AB-200A', '200'],
  ['4K TV wall', '4K'],
  ['Unit 5A, Harbour Road', '5A'],
  ['Call 400-820-8820', '400'],
  // near misses of the free list
  ['Ships in 24 hours', '24'],
  ['Delivery in 7 days', '7'],
  ['12/24 V supply', '12', '24'],
  ['Packed in 2000 pcs cartons', '2000'],
  ['Shipped in 2000 hotels', '2000'],
  ['Output 1950 W', '1950'],
  ['3 stepper motors', '3'],
  // certificates and ratings
  ['CE certified', 'CE'],
  ['UL listed', 'UL'],
  ['RoHS compliant lamps', 'RoHS'],
  ['ISO 9001 certified', 'ISO 9001'],
  ['ISO9001认证', '9001'],
  ['IP65 rated', 'IP65'],
  ['IK10 impact', 'IK10'],
  ['FDA approved', 'FDA'],
  ['通过CE认证', 'CE'],
]

const FREE = [
  'Lamps for hotels and offices',
  'Reach your buyers with reliable lamps',
  '酒店照明解决方案',
  'Open day on 12 March 2026',
  'Open day 2026-03-12',
  'Open day March 12, 2026',
  '2026年3月12日开放日',
  'Family owned since 1998',
  'Since 1998 we make lamps',
  'New factory opened in 2005',
  '自2005年起专注照明',
  '成立于1998年',
  '24/7 support',
  'Support 24 hours a day',
  'Open 7 days a week',
  'Order in 3 steps',
  '3 easy steps to order',
  '第2步：确认图纸',
  '2-in-1 charger',
]

// [the only confirmed fact, new headline]
const SUPPORTED_BY_FACT: readonly (readonly [Fact, string])[] = [
  [[{ n: 50 }, 'W'], '50W panels'],
  [[{ n: 50 }, 'W'], '50-watt panels'],
  [[{ n: 50 }, 'W'], '50瓦面板'],
  [[{ n: 50 }, 'W'], '５０Ｗ 面板'],
  [[{ n: 50 }, 'W'], 'Power: 50'],
  [[{ n: 500 }], 'MOQ 500 pcs'],
  [[{ n: 3 }, 'm'], '3-meter cable'],
  [[{ n: 5000 }, 'sqm'], '5000平方米工厂'],
  [[{ n: 5000 }, 'm²'], 'A 5000 square meters factory'],
  [[{ n: 12 }, 'inch'], '12" display'],
  [[{ n: 12 }, 'inch'], '12in display'],
  [[{ n: 12 }, 'in'], '12-inch display'],
  [[{ n: 2.5 }, 'kW'], '2.5kW motor'],
  [[{ n: 2.5 }, 'kW'], '2,5 kW motor'],
  [[{ n: 2.5 }, 'kW'], '2500 W motor'],
  [[{ n: 2500 }, 'W'], '2.5 kW motor'],
  [[{ n: 50_000 }, 'pcs'], '50K pcs monthly'],
  [[{ n: 50_000 }, 'pcs'], '50,000 pcs per month'],
  [[{ n: 100_000 }, 'pcs'], '月产能10万件'],
  [[{ n: 500 }, '件'], '500 pcs MOQ'],
  [[{ n: 5000 }, 'mAh'], '5000毫安时'],
  [[{ n: 10 }, 't'], '10吨产能'],
  [[{ n: 0.5 }, 'mm'], '.5 mm thick'],
  [[{ n: 3000 }, 'K'], '3000K warm white'],
  [[{ n: 150 }, 'lm/W'], '150 lm/W efficacy'],
  [[{ n: 15 }, '工作日'], '15 工作日交货'],
  [[{ min: 100, max: 240 }, 'V'], '100-240V input'],
  [[{ min: 100, max: 240 }, 'V'], 'AC100-240V input'],
  [[{ text: 'AC100-240V' }], '100-240V input'],
  [[{ min: -20, max: 60 }, '°C'], 'Works from -20 to 60°C'],
  [[{ min: -20, max: 60 }, '°C'], '-20℃～60℃'],
  [[{ text: '999×600×20 mm' }], '999 x 600 x 20 mm panel'],
  [[{ text: 'ISO 9001' }], 'ISO9001 certified'],
  [[{ text: 'IP65' }], 'IP65 rated lamps'],
  [[{ text: 'CE' }], 'CE certified lamps'],
]

// [the only confirmed fact, new headline, what the refusal has to name]
const NOT_SUPPORTED_BY_FACT: readonly (readonly [Fact, string, string])[] = [
  [[{ n: 240 }, 'V'], '100-240V input', '100'],
  [[{ n: 240 }, 'V'], '110/240V', '110'],
  [[{ n: 20 }, 'mm'], '999×600×20 mm', '999'],
  [[{ n: 5 }, 'kW'], '2,5 kW motor', '2,5'],
  [[{ n: 5 }, 'mm'], '.5 mm thick', '5'],
  [[{ n: 20 }, '°C'], 'Works at -20°C', '20'],
  [[{ n: -20 }, '°C'], 'Works at 20°C', '20'],
  [[{ min: -20, max: 60 }, '°C'], 'Works down to -50°C', '50'],
  [[{ n: 50 }, 'W'], '50 kW motor', '50'],
  [[{ n: 50 }, 'W'], '50 employees', '50'],
  [[{ n: 50 }, 'W'], '50W/m² output', '50'],
  [[{ n: 50 }, 'W'], 'From $50', '50'],
  [[{ n: 150 }, 'lm'], '150 lm/W efficacy', '150'],
  [[{ n: 5 }, 'mW'], '5 MW laser', '5'],
  [[{ n: 50 }, 'pcs'], '50K pcs monthly', '50K'],
  [[{ n: 10 }, 'pcs'], '月产能10万件', '10'],
  [[{ text: 'ISO 9001' }], 'ISO 14001 certified', '14001'],
  [[{ text: 'IP65' }], 'IP67 rated', 'IP67'],
  [[{ text: 'CE' }], 'UL listed', 'UL'],
]

describe('AI edit: every number needs support', () => {
  let env: Awaited<ReturnType<typeof openAiEditDb>>
  /** acme never confirms anything; ledger holds the fact of the running case */
  let acme: Person
  let ledger: Person
  const model = modelStub()

  const rewrite = (to: string, from: string) => {
    model.answerWith({ ops: [{ op: 'replace', path: `/content/${hero}/props/headline`, value: to }], summary: 'New headline' })
    return aiProposeAction(toPuckData(pageWithHeadline(from)), 'Rewrite the headline', 'en')
  }
  const expectOffered = async (to: string, from = OLD) => {
    const res = await rewrite(to, from)
    if (!res.ok) throw new Error(`"${to}" was refused: ${res.issues.join('; ')}`)
    expect(res.mode).toBe('gateway')
    expect(res.data.content[hero]?.props).toMatchObject({ headline: to })
  }
  const expectRefused = async (to: string, names: readonly string[], from = OLD) => {
    const res = await rewrite(to, from)
    if (res.ok) throw new Error(`"${to}" was offered for the page`)
    const said = res.issues.join('\n').normalize('NFKC')
    expect(said).toMatch(/confirmed fact/i)
    // "50,000" may be named as "50000"
    for (const n of names) if (!said.includes(n)) expect(said).toContain(n.replaceAll(',', ''))
  }
  const onlyFact = async ([value, unit]: Fact) => {
    await env.endFacts(ledger)
    await env.addFact(ledger, value, unit)
    who.session = ledger
  }

  beforeAll(async () => {
    for (const [k, v] of Object.entries(MODEL_ENV)) vi.stubEnv(k, v)
    vi.stubGlobal('fetch', model.fetchStub)
    env = await openAiEditDb()
    who.getDb.mockResolvedValue(env.db)
    acme = await env.workspace('acme')
    ledger = await env.workspace('ledger')
  }, 120_000)
  beforeEach(() => {
    who.session = acme
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await env?.tdb.close()
  })

  it.each(NEEDS_SUPPORT.map(([text, ...names]) => ({ text, names })))('refused without support: $text', async ({ text, names }) => {
    await expectRefused(text, names)
  })

  it.each(FREE)('free without support: %s', async (text) => {
    await expectOffered(text)
  })

  it.each(SUPPORTED_BY_FACT.map(([fact, text]) => ({ fact, text, shown: JSON.stringify(fact) })))('the fact $shown allows: $text', async ({ fact, text }) => {
    await onlyFact(fact)
    await expectOffered(text)
  })

  it.each(NOT_SUPPORTED_BY_FACT.map(([fact, text, name]) => ({ fact, text, name, shown: JSON.stringify(fact) })))(
    'the fact $shown does not allow: $text',
    async ({ fact, text, name }) => {
      await onlyFact(fact)
      await expectRefused(text, [name])
    },
  )

  describe('a number or certificate the block already shows', () => {
    it.each([
      ['A 30-year warranty', '30 年质保'],
      ['A 5000 square meters factory', 'A 5000 sqm factory'],
      ['Panels with 12W output', 'Efficient 12W panels'],
      ['Our 4K TV wall', '4K TV for hotels'],
      ['Input 100-240V', '100–240 V for every market'],
      ['ISO 9001 and CE certified', 'CE and ISO 9001 certified factory'],
      ['Unit 5A, Harbour Road', 'Visit Unit 5A, Harbour Road'],
    ])('"%s" may become "%s"', async (from, to) => {
      await expectOffered(to, from)
    })

    it.each([
      ['A 30-year warranty', '35 年质保', '35'],
      ['A 5000 square meters factory', 'A 6000 sqm factory', '6000'],
      ['A 30-year warranty', 'A 30W lamp', '30'],
      ['Panels with 12W output', 'Panels from 12 to 18W', '18'],
      ['Works at 20°C', 'Works at -20°C', '20'],
      ['ISO 9001 certified', 'ISO 9001 and UL certified', 'UL'],
    ])('"%s" may not become "%s"', async (from, to, shown) => {
      await expectRefused(to, [shown], from)
    })
  })
})
