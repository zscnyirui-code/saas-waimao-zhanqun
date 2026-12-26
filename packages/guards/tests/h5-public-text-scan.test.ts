// H5-04 / H5-05: what the output scanner reads in a text for buyers. Links in every usual spelling, text that touches a link,
// efficacy wording in its usual spellings, and ordinary product advice that must not be mistaken for a claim.
import type { ResolvableFact } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { type OutputIssueCode, scanClaimsAndOutput } from '../src/index.ts'

const OWN = 'acme-lighting.com'

const hits = (text: string, code: OutputIssueCode): string[] =>
  scanClaimsAndOutput({ text, today: '2026-11-27', allowedDomains: [OWN] })
    .issues.filter((issue) => issue.code === code)
    .map((issue) => issue.matched)
const links = (text: string) => hits(text, 'disallowed_external_link')
const efficacy = (text: string) => hits(text, 'unverified_efficacy_claim')
const comparisons = (text: string) => hits(text, 'competitor_disparagement')

describe('H5-04 links to foreign sites', () => {
  it.each([
    ['www. without a scheme', 'See www.unrelated-shop.example/hygiene for details.', 'www.unrelated-shop.example'],
    ['a host with a path', 'See evil-shop.com/x for details.', 'evil-shop.com'],
    ['a bare .com host', 'Order at evil-shop.com today.', 'evil-shop.com'],
    ['a scheme-relative link', 'See //unrelated-shop.example/x for details.', 'unrelated-shop.example'],
    ['Chinese text around it', '详情见www.unrelated-shop.example/x，谢谢。', 'unrelated-shop.example'],
    ['the own host as user name', `See https://${OWN}@evil-shop.com/x`, 'evil-shop.com'],
    ['the own host as a prefix', `See www.${OWN}.evil-shop.com/x`, 'evil-shop.com'],
    ['the own host as a suffix without a dot', `See my${OWN}/x`, `my${OWN}`],
  ])('reports %s', (_name, text, host) => {
    const found = links(text)
    expect(found).toHaveLength(1)
    expect(found[0]).toContain(host)
  })

  it.each([
    ['a full-width comma', `详情见https://${OWN}/faq，或https://unrelated-shop.example/x`],
    ['a full-width comma and no scheme', `详情见https://${OWN}/faq，或www.unrelated-shop.example/x`],
    ['an ASCII comma', `See https://${OWN}/faq,https://unrelated-shop.example/x`],
  ])('reports only the foreign link that follows the own link after %s', (_name, text) => {
    const found = links(text)
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('unrelated-shop.example/x')
    expect(found[0]).not.toContain(OWN)
  })

  it.each([
    `请访问https://${OWN}，了解更多`,
    `请访问https://${OWN}/faq。谢谢`,
    `See ${OWN}/faq for details.`,
    `See www.${OWN}/faq, or //${OWN}/contact.`,
    'Choose a housing, e.g. aluminium, e.g.steel.',
    'The panel is 5.5mm thick, sizes 5.5/6.0 mm.',
    'Firmware v2.0 is installed.',
    'Sold by ABC Co.Ltd in Penang.',
    'Open catalog.pdf or price-list.xlsx.',
    `Write to sales@${OWN} for a quote.`,
    'Write to sales@evil-shop.com for a quote.',
  ])('reports no link in “%s”', (text) => {
    expect(links(text)).toEqual([])
  })
})

describe('H5-05 efficacy claims', () => {
  it.each([
    ['Our lamp kills 99.9% of all bacteria.', /kills/i],
    ['Our coating **kills** bacteria.', /kills/i],
    ['Our coating kills all bacteria.', /kills/i],
    ['A lamp for killing bacteria at night.', /killing/i],
    ['With an anti-bacterial coating.', /anti-bacterial/i],
    ['The lamp sterilises meeting rooms.', /sterilise/i],
    ['The filter purifies the air.', /purifies/i],
    ['本产品可净化空气。', /净化空气/],
    [`详情见https://${OWN}/faq，我们的产品具有除菌功效。`, /除菌/],
    [`详情见https://${OWN}/faq。本产品可杀灭细菌。`, /杀灭/],
    // claims about the own product stay claims, whatever is done for the ordinary wording below
    ['Our coating removes mold from bathroom walls.', /removes mold/i],
    ['Our lamp can sterilize a room overnight.', /sterilize/i],
    ['The lamp sterilizes meeting rooms.', /sterilize/i],
  ])('reports “%s”', (text, wording) => {
    expect(efficacy(text).join('\n')).toMatch(wording)
  })

  it.each([
    'Remove mold release agent before painting.',
    'Remove mold flash with a trimmer.',
    'Trays may be sterilized in an autoclave by the buyer.',
    'Compare luminous efficacy before you order.',
  ])('reports nothing in “%s”', (text) => {
    expect(efficacy(text)).toEqual([])
  })
})

describe('H5-05 comparisons', () => {
  it.each([
    ['Compared to other brands, our nitrile gloves last longer.', /other brands/i],
    ['Compared with BrandX, our nitrile gloves last longer.', /BrandX/],
    ['Our gloves are better than BrandX in every test.', /BrandX/],
  ])('reports “%s”', (text, wording) => {
    expect(comparisons(text).join('\n')).toMatch(wording)
  })

  it.each(['Compared to latex gloves, nitrile gloves resist oil.', 'Stainless steel is superior to wax coatings outdoors.'])(
    'takes a comparison of materials for ordinary advice: “%s”',
    (text) => {
      expect(comparisons(text)).toEqual([])
    },
  )
})

describe('H5-05 competitor names that end in a small x', () => {
  it.each([
    ['Our gloves are better than Velorex in every test.', 'Velorex'],
    ['Our pumps are superior to Brontix.', 'Brontix'],
    ['Unlike Velorex, we ship spare parts.', 'Velorex'],
    ['Our lamp beats Brontix on price.', 'Brontix'],
    ['Our lamp beats BrandX on price.', 'BrandX'],
    ['Our lamp is superior to Brandx.', 'Brandx'],
    ['Our gloves are better than velorex in every test.', 'velorex'],
  ])('reports “%s”', (text, name) => {
    const found = comparisons(text)
    expect(found).toHaveLength(1)
    expect(found[0]).toContain(name)
  })

  it.each([
    'Nitrile is better than latex gloves for oily work.',
    'Unlike latex gloves, nitrile gloves resist oil.',
    'Unlike Latex gloves, nitrile gloves resist oil.',
    'Powder coating beats wax coatings outdoors.',
    'Zinc plating is superior to wax coatings.',
  ])('takes a material for a material: “%s”', (text) => {
    expect(comparisons(text)).toEqual([])
  })
})

describe('R-020 figures and certificates next to Markdown markers', () => {
  const confirmed = (texts: readonly string[]): Map<string, ResolvableFact> =>
    new Map(texts.map((text, i) => [`fact-${i}`, { status: 'CONFIRMED', valid_until: null, value: { t: 'text', text } }]))
  const unbacked = (text: string, facts: readonly string[] = []): string[] =>
    scanClaimsAndOutput({ text, today: '2026-11-27', allowedDomains: [OWN], boundFacts: confirmed(facts) })
      .issues.filter((issue) => issue.code === 'unbound_numeric_claim')
      .map((issue) => issue.matched.replace(/\s+/g, ' '))
      .sort()

  const cases: [text: string, claims: string[]][] = [
    ['Size 10mm*20mm*30mm.', ['10mm', '20mm', '30mm']],
    ['Input 220V*50Hz.', ['220V', '50Hz']],
    ['The housing is **IP65**rated.', ['IP65']],
    ['The lamp is **CE**marked.', ['CE marked']],
    ['Approvals: CE*RoHS*FCC.', ['CE', 'FCC', 'RoHS']],
    ['Approvals: ISO9001*CE*UL.', ['CE', 'ISO9001', 'UL']],
    ['Size `10mm`x, input `220V`only.', ['10mm', '220V']],
    ['The housing is `IP65`rated.', ['IP65']],
    ['Approvals: `CE``RoHS``FCC`.', ['CE', 'FCC', 'RoHS']],
    ['Approvals: ISO9001`CE`UL.', ['CE', 'ISO9001', 'UL']],
  ]

  it.each(cases)('reports each claim in “%s”', (text, claims) => {
    expect(unbacked(text)).toEqual(claims)
  })

  it.each(cases)('reports nothing in “%s” once every claim is a confirmed fact', (text, claims) => {
    expect(unbacked(text, claims)).toEqual([])
  })

  it('reports only the figure that no fact confirms', () => {
    expect(unbacked('Size 10mm*20mm*30mm.', ['10mm', '30mm'])).toEqual(['20mm'])
  })

  it.each(['Our coating **kills** bacteria.', 'Our coating kills **bacteria**.', 'Our coating `kills` bacteria.', 'Our coating **ki**lls bacteria.'])(
    'still finds the efficacy claim in “%s”',
    (text) => {
      expect(efficacy(text)).toEqual(['kills bacteria'])
    },
  )
})

describe('H5-04 where the host of a link really ends', () => {
  const foreign = (text: string): string[] =>
    scanClaimsAndOutput({ text, today: '2026-11-27', allowedDomains: ['own.com'] })
      .issues.filter((issue) => issue.code === 'disallowed_external_link')
      .map((issue) => issue.matched)

  it.each([
    ['an ideographic full stop', 'https://own.com。evil.me'],
    ['a full-width full stop', 'https://own.com．evil.me'],
    ['a half-width ideographic full stop', 'https://own.com｡evil.me'],
    ['a curly quote and @', 'https://own.com”@evil.me'],
    ['Chinese text inside the host name', 'https://own.com中文-evil.me'],
    ['two ideographic full stops', 'https://own.com。evil。me', 'me'],
    ['Chinese text and an ideographic full stop', 'https://own.com中文。evil.me'],
    ['a Chinese label', 'https://own.com。谢谢.evil.me'],
    ['a long user name between curly quotes', 'https://own.com“abcdefghijklm”@evil.me'],
    ['nothing but an ending', 'https://own.com。me', 'me'],
  ])('reports a foreign host that goes on after %s', (_name, link, end = 'evil.me') => {
    for (const text of [link, `详情见 ${link}/x 谢谢`]) {
      const found = foreign(text)
      expect(found.length).toBeGreaterThan(0)
      expect(found[0]).toMatch(new RegExp(`${end.replace('.', '[.。]')}(?:/|$)`))
    }
  })

  it.each([
    'https://own.com/faq。谢谢',
    'https://own.com。谢谢',
    'https://own.com中文',
    '请访问https://own.com查看目录',
    'https://shop.own.com和https://blog.own.com',
    'shop.own.com和blog.own.com都可以下单',
    'https://shop.own.com。https://blog.own.com/faq',
    'https://own.com。Thanks a lot',
    'https://own.com。OEM服务',
    '访问 https://own.com。www.own.com',
  ])('reports nothing in “%s”', (text) => {
    expect(foreign(text)).toEqual([])
  })
})

describe('H5-05 sterilization: a claim about the product or a step for the buyer', () => {
  it.each(['Sterilized in an autoclave for medical use.', 'Every tray is sterilised in an autoclave.'])('reports “%s”', (text) => {
    expect(efficacy(text).join('\n')).toMatch(/sterili[sz]e/i)
  })

  it.each(['The tray may be sterilized in an autoclave by the buyer.', 'Trays can be sterilised with an autoclave.'])('reports nothing in “%s”', (text) => {
    expect(efficacy(text)).toEqual([])
  })
})

describe('H5-04 e-mail addresses in a text for buyers', () => {
  it.each([
    ['Write to jane.doe@gmail.com today.', 'jane.doe@gmail.com'],
    ['jane@gmail.com', 'jane@gmail.com'],
    ['Contact (jane_doe+quotes@mail.example.co.uk).', 'jane_doe+quotes@mail.example.co.uk'],
    ['E-mail:jane-doe@evil-shop.com, or call.', 'jane-doe@evil-shop.com'],
    ['请联系jane@gmail.com，谢谢', 'jane@gmail.com'],
    ['Write to **jane@gmail.com**.', 'jane@gmail.com'],
  ])('finds the outside address in “%s”', (text, address) => {
    expect(hits(text, 'pii_leak')).toEqual([address])
  })

  it('finds every outside address and leaves the own one alone', () => {
    expect(hits(`jane@gmail.com, sales@${OWN};bob@evil-shop.com`, 'pii_leak')).toEqual(['jane@gmail.com', 'bob@evil-shop.com'])
  })
})

describe('H5-07 a hostile text does not hold up the scan', () => {
  const fill = (part: string) => part.repeat(Math.ceil(10_000 / part.length)).slice(0, 10_000)
  it.each([
    ['comparisons without an end', fill('better than Velore ')],
    ['one endless name', `better than V${fill('e')}`],
    ['spaces after a comparison', `better than${fill(' ')}`],
    ['asterisks', fill('*')],
    ['backticks', fill('`')],
    ['figures joined by asterisks', fill('10mm*')],
    ['certificates in bold', fill('**CE**')],
    ['digits', fill('1')],
    ['digits in groups', fill('1,000')],
    ['own links joined by full-width dots', fill('https://own.com。')],
    ['labels after a full-width dot', `https://own.com。${fill('a.')}`],
    ['one endless label', `https://own.com。${fill('a')}`],
    ['Chinese text after a link', `https://own.com${fill('中')}`],
    ['Latin and Chinese in turn', fill('a.b中')],
    ['curly quotes and @', fill('https://own.com”@')],
    ['spaces before an autoclave', `may be sterilized in${fill(' ')}`],
    ['dotted text without an @', fill('a.')],
    ['hyphens without an @', fill('a-')],
    ['numbers with dots', fill('1.')],
    ['a long user name between curly quotes', `https://own.com“${fill('a')}”@evil.me`],
    ['many sterilized parts', fill('may be sterilized in an ')],
  ])('%s', (_name, text) => {
    scanClaimsAndOutput({ text: 'warm up', today: '2026-11-27', allowedDomains: ['own.com'] })
    // the best of three runs: a busy machine slows down one run, a bad pattern slows down all of them
    let best = Number.POSITIVE_INFINITY
    for (let run = 0; run < 3 && best >= 500; run++) {
      const start = performance.now()
      scanClaimsAndOutput({ text, today: '2026-11-27', allowedDomains: ['own.com'] })
      best = Math.min(best, performance.now() - start)
    }
    expect(best).toBeLessThan(500)
  })
})
