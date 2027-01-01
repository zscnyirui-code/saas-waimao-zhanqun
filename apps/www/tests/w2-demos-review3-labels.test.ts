// @vitest-environment happy-dom
// A name on a card says what its photo shows. The starter photos are described one by one in starter-cc0-media.ts; the words
// below are what those descriptions allow. A crane is no lamp, whatever the trade of the demo.
import { STARTER_CC0_MEDIA, starterCc0Label } from '@platform/renderer/starter-cc0-media'
import { describe, expect, it } from 'vitest'
import { DEMO_IDS, DEMO_ROUTES } from '../../renderer/tests/w2-demos-rules'
import { demoSiteFile } from '../src/server/demo-site.ts'

const LANGUAGES = ['en', 'zh-CN', 'zh-TW', 'ar'] as const
type Language = (typeof LANGUAGES)[number]
// the sections that show goods under a name, as in w2-demos-review2-showcase.test.ts
const GOODS = '.block-productgrid, .block-relatedproducts, .block-catalog, .block-categorygrid'

/** By photo: a word of its description, and the names that fit what it describes */
const FITS: Readonly<Record<string, readonly [described: RegExp, names: RegExp]>> = {
  'cc0-lighting-studio': [/pendant lamp/, /\b(?:pendants?|lamps?|indoor)\b/i],
  'cc0-lighting-application': [/glass globe/, /\b(?:bulbs?|lamps?)\b/i],
  // cranes by the water: no light is to be seen
  'cc0-lighting-logistics': [/harbour cranes/, /^(?!.*(?:light|lamp|bulb|lumin)).*\b(?:cranes?|harbou?rs?|docks?|ports?|lifting)\b/i],
  'cc0-small-appliance-studio': [/Coffee tools/, /\bcoffee\b/i],
  'cc0-small-appliance-application': [/microwave oven/, /\b(?:ovens?|microwaves?|kitchen)\b/i],
  // shelves of files and boxes: what is kept in them may be parts, the boards of a circuit are not in sight
  'cc0-small-appliance-logistics': [
    /metal shelves/,
    /^(?!.*\b(?:boards?|cables?|cabling)\b).*\b(?:parts?|components?|accessories|stor(?:age|es?)|stock|shel(?:f|ves|ving)|warehouse)\b/i,
  ],
  'cc0-machinery-studio': [/steam pump/, /\bpumps?\b/i],
  'cc0-machinery-application': [/steelworks/, /\b(?:furnaces?|plants?|steel\w*|process)\b/i],
  'cc0-furniture-studio': [/White table/, /\b(?:tables?|desks?|office)\b/i],
  'cc0-furniture-application': [/dining room/, /\b(?:dining|restaurants?|tables?|chairs?|seating)\b/i],
  'cc0-furniture-logistics': [/side chairs/, /\bchairs?\b|\bseating\b/i],
  'cc0-textiles-studio': [/silk swatches/, /\b(?:fabrics?|silks?|cloths?|swatches|patterns?)\b/i],
  'cc0-textiles-application': [/embroidered/, /embroider|\b(?:kimonos?|silks?|garments?)\b/i],
  'cc0-textiles-logistics': [/^Clothes/, /\b(?:clothes|clothing|garments?|ready-to-wear|apparel)\b/i],
  'cc0-auto-parts-studio': [/signal light/, /\b(?:signals?|lamps?|lights?)\b/i],
  'cc0-auto-parts-application': [/steering wheel/, /\b(?:steering|cabs?|controls?|dashboards?|interior)\b/i],
  'cc0-auto-parts-logistics': [/parked cars/, /\b(?:fleets?|cars?|vehicles?)\b/i],
  'cc0-electronics-studio': [/circuit board/, /\bboards?\b/i],
  'cc0-electronics-logistics': [/servers/, /\b(?:racks?|cables?|cabling|servers?|network)\b/i],
  'cc0-building-materials-studio': [/glazed tile/, /\btiles?\b/i],
  'cc0-building-materials-application': [/facades/, /\bfacades?\b/i],
  'cc0-building-materials-logistics': [/scaffolding/, /\b(?:scaffold\w*|site|cranes?|construction)\b/i],
  'cc0-packaging-studio': [/brown glass bottles/, /\b(?:bottles?|glass)\b/i],
  'cc0-packaging-application': [/green glass bottles/, /\b(?:bottles?|glass)\b/i],
  'cc0-packaging-logistics': [/cardboard box/, /\bbox(?:es)?\b|\bcartons?\b/i],
  'cc0-beauty-personal-care-studio': [/corked glass bottles/, /\b(?:vials?|bottles?|serums?|oils?|skin|bath)\b/i],
  'cc0-beauty-personal-care-application': [/towel/, /\b(?:towels?|spa)\b/i],
  'cc0-beauty-personal-care-logistics': [/bath salt/, /\b(?:bath|salts?)\b/i],
}
/** The same for the photos that were named wrongly, in the other languages: words that say something else than is shown */
const NEVER: Readonly<Record<string, Readonly<Record<Exclude<Language, 'en'>, RegExp>>>> = {
  'cc0-lighting-logistics': { 'zh-CN': /灯|照明/, 'zh-TW': /燈|照明/, ar: /مصباح|مصابيح|إضاءة|كشاف|لمب/ },
  'cc0-small-appliance-logistics': { 'zh-CN': /板卡|电路板|线缆/, 'zh-TW': /板卡|電路板|線纜/, ar: /لوح|كابل/ },
  'cc0-electronics-studio': { 'zh-CN': /元器件|线缆/, 'zh-TW': /元件|線纜/, ar: /مكونات|كابل/ },
  'cc0-packaging-logistics': { 'zh-CN': /瓶|玻璃/, 'zh-TW': /瓶|玻璃/, ar: /قارورة|قوارير|زجاج/ },
  'cc0-packaging-studio': { 'zh-CN': /盒/, 'zh-TW': /盒/, ar: /علب/ },
  'cc0-packaging-application': { 'zh-CN': /盒/, 'zh-TW': /盒/, ar: /علب/ },
}

interface Card {
  readonly where: string
  readonly slug: string
  readonly name: string
}
function cardsOf(id: string, language: Language): Card[] {
  return Object.entries(DEMO_ROUTES).flatMap(([kind, route]) => {
    const html = String(demoSiteFile(id, [...(language === 'en' ? [] : [language]), ...route.split('/').filter(Boolean)])?.body)
    const box = document.createElement('div')
    box.innerHTML = /<main[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? ''
    return [...box.querySelectorAll(`:is(${GOODS}) article.card`)].flatMap((card) => {
      const src = card.querySelector('img')?.getAttribute('src') ?? ''
      const slug = STARTER_CC0_MEDIA.find((item) => src.endsWith(item.publicPath))?.slug
      const name = card.querySelector('h3')?.textContent?.trim()
      return slug && name ? [{ where: `${id} ${language} ${kind}`, slug, name }] : []
    })
  })
}
const wrong = (cards: readonly Card[], fits: (card: Card) => boolean) => [
  ...new Set(cards.filter((card) => !fits(card)).map((card) => `${card.where}: ${card.slug} is called "${card.name}"`)),
]

it('the words below were written for the photos as they are described today (guard)', () => {
  for (const [slug, [described]] of Object.entries(FITS)) {
    const item = STARTER_CC0_MEDIA.find((i) => i.slug === slug)
    expect(item && starterCc0Label(item, 'en'), slug).toMatch(described)
  }
  // what the review found, and a name that fits each
  const fits = (slug: string, name: string) => FITS[slug]?.[1].test(name)
  for (const [slug, bad, good] of [
    ['cc0-packaging-logistics', 'Cosmetic bottles', 'Gift boxes'],
    ['cc0-packaging-studio', 'Gift boxes', 'Cosmetic bottles'],
    ['cc0-small-appliance-logistics', 'Boards', 'Components'],
    ['cc0-electronics-studio', 'Components', 'Boards'],
    ['cc0-lighting-logistics', 'Harbour floodlight', 'Harbour crane'],
  ] as const)
    expect([fits(slug, bad), fits(slug, good)], slug).toEqual([false, true])
})

it('the demos do show goods with a photo and a name (guard)', () => {
  const named = DEMO_IDS.filter((id) => cardsOf(id, 'en').length > 0)
  expect(named.length).toBeGreaterThanOrEqual(15)
  for (const id of ['demo1', 'demo11', 'demo15', 'demo19']) expect(named).toContain(id)
}, 60_000)

describe.each(DEMO_IDS)('%s', (id) => {
  it('calls every pictured product and category what its photo shows', () => {
    expect(wrong(cardsOf(id, 'en'), ({ slug, name }) => FITS[slug]?.[1].test(name) === true)).toEqual([])
  }, 60_000)

  it('does so in the other languages: the same photo under the same name as in English', () => {
    const english = cardsOf(id, 'en')
    for (const language of ['zh-CN', 'zh-TW', 'ar'] as const) {
      const cards = cardsOf(id, language)
      expect(
        cards.map((c) => c.slug),
        language,
      ).toEqual(english.map((c) => c.slug))
      expect(
        wrong(cards, ({ slug, name }) => !NEVER[slug]?.[language].test(name)),
        language,
      ).toEqual([])
      const pairs = new Set(cards.map((card, n) => `${english[n]?.slug} ${english[n]?.name} = ${card.name}`))
      const names = new Set(english.map((card) => `${card.slug} ${card.name}`))
      expect(pairs.size, `${language}: one name for each English one`).toBe(names.size)
    }
  }, 60_000)
})
