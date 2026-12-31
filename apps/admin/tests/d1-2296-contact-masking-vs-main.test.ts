// #2296, review rounds 2 and 3 (K1, K4, K5, K6): whatever contact detail main's masking takes out of a buyer's message is taken out here as well, with and
// without a delivery address, also where two details touch or Chinese text follows without a space. The measure is a frozen copy of main's
// rules (d1-2296-main-masking-rules.ts), which notes every character they hide.
import { describe, expect, it } from 'vitest'
import { maskPeople, type NamedParty } from '@/server/ai-privacy'
import { mainMask } from './d1-2296-main-masking-rules'

const PARTIES: readonly NamedParty[] = [
  { mark: '[[BUYER]]', name: 'Peter Weber', person: true },
  { mark: '[[COMPANY]]', name: 'Weber Licht GmbH' },
  { mark: '[[SELLER]]', name: '王小明', person: true },
]
const CONTACTS = ['peter@weber.com', '+49 151 2345678']

/**
 * The pieces of `text` still to be read in `out` where main shows nothing, or null. The parts of `out` between the marks are
 * laid over the text; when they fit without a character main hides, nothing leaked.
 */
function leak(text: string, out: string, hidden: readonly boolean[]): string | null {
  const shown = out.split(/\[removed\]|\[\[[A-Z]+\]\]/)
  const clear = (at: number, length: number) => !hidden.slice(at, at + length).includes(true)
  let at = 0
  for (const [i, piece] of shown.entries()) {
    const last = i === shown.length - 1
    let found = -1
    if (i === 0) found = text.startsWith(piece) && clear(0, piece.length) ? 0 : -1
    else if (last) found = text.length - piece.length
    else
      for (let from = text.indexOf(piece, at); from >= 0; from = text.indexOf(piece, from + 1))
        if (clear(from, piece.length)) {
          found = from
          break
        }
    if (found < at || !text.startsWith(piece, found) || !clear(found, piece.length) || (last && found + piece.length !== text.length))
      return piece || '(text lost)'
    at = found + piece.length
  }
  return null
}

const IBAN = 'DE89370400440532013000'
const CARD = '4111111111111111'
/** [message, what must not be left of it] */
const TOUCHING: readonly (readonly [string, readonly string[]])[] = [
  ['邮箱peter@weber.com电话13800138000', ['peter', 'weber', '138']],
  ['请联系peter@weber.com手机13800138000谢谢', ['peter', 'weber', '138']],
  ['邮箱：anna@licht.test微信13800138000', ['anna', 'licht', '138']],
  ['peter@weber.com微信：wx_anna88', ['peter', 'weber', 'wx_anna88']],
  ['anna@licht.test電話0912-345-678', ['anna', 'licht', '0912', '345', '678']],
  ['peter@weber.com+49 151 2345678', ['peter', 'weber', '151', '2345678']],
  [`${IBAN}+49 151 2345678`, [IBAN, '151', '2345678']],
  [`${CARD}DE123456789`, [CARD, '123456789']],
  ['Mail anna@licht.test0151/23456789', ['anna', 'licht', '0151', '23456789']],
]
const ADDRESSES = [
  null,
  '.',
  '…',
  '市',
  '12 Dock Road, 80331 Munich',
  '深圳市南山区科技园路12号',
  '电话 13800138000',
  'weber.com 151',
  '微信 手机 电话',
] as const

describe('K1: details that touch', () => {
  it.each(TOUCHING)('%s', (message, secrets) => {
    // the examples are ones main hides whole when it knows the buyer's e-mail address
    expect(secrets.filter((secret) => mainMask(message, PARTIES, CONTACTS).out.includes(secret))).toEqual([])
    for (const contacts of [CONTACTS, []]) {
      const main = mainMask(message, PARTIES, contacts)
      const hides = secrets.filter((secret) => !main.out.includes(secret))
      for (const address of ADDRESSES) {
        const out = maskPeople(message, PARTIES, contacts, address)
        expect(
          hides.filter((secret) => out.includes(secret)),
          `address ${JSON.stringify(address)}: ${out}`,
        ).toEqual([])
        expect(leak(message, out, main.hidden), `address ${JSON.stringify(address)}: ${out}`).toBeNull()
      }
    }
  })
})

/** A fixed-seed generator (mulberry32). */
function seeded(seed: number) {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] as T
  /** '#' becomes a digit. */
  const digits = (shape: string) => shape.replace(/#/g, () => String(Math.floor(next() * 10)))
  return { next, pick, digits }
}

const DETAILS = [
  ...['peter@weber.com', 'anna.k+x@licht-werk.co.uk', 'info@例子.测试', 'anna (at) licht.test', 'peter [at] weber dot de', 'anna at licht dot test'],
  ...[
    '+49 151 #######',
    '0049 30 ######',
    '+86 138 #### ####',
    '1380013####',
    '0151/########',
    '0#0.#######',
    '01 ## ## ## ##',
    '(212) 555-####',
    '212-555-####',
    '0912-###-###',
  ],
  ...[
    'DE89 3704 0044 0532 0130 00',
    'DE8937040044053201####',
    'GB29NWBK601613319268##',
    '4111 1111 1111 ####',
    '411111111111####',
    'DE#########',
    'ATU########',
    'FR ###########',
  ],
  ...[
    'SWIFT COBADEFF',
    'BIC: COBADEFFXXX',
    'Tel: 0151-######',
    'tel.030 ######',
    'WhatsApp +49 151 ######',
    'WeChat: wx_anna##',
    'Skype anna_##',
    'Telegram @anna_##',
    'line id: anna.##',
    'Konto 12######',
    'VAT no. 99######',
  ],
  ...[
    '电话13800138###',
    '電話：0912-###-###',
    '手机 138 0013 8###',
    '手機0912######',
    '微信anna_##',
    '微信号：wx_anna##',
    '账号 6222 0212 ####',
    '税号：9144030#########',
  ],
  ...['Peter Weber', 'Weber', 'PETER', 'Weber Licht GmbH', 'Weber-Licht', '王小明'],
]
const PLAIN = [
  'Hi ',
  'order',
  '500 pcs',
  '12.10.2026',
  'USD 1.250,00',
  'M8 x 40',
  'FL-200',
  '请报价',
  '谢谢',
  '件',
  'to',
  'at',
  'é',
  'ß',
  '😀',
  '（',
  '）',
  'No.',
  '1',
  'A',
]
const GLUE = ['', '', '', '', ' ', ' ', '\n', ', ', '，', '。', ':', '：', '/', '-', '.', '+', '(', ')', '、', '_', '@']
const HIDING = [
  '.',
  '- -',
  '市',
  '12 Dock Road, 80331 Munich',
  '深圳市南山区科技园路12号',
  '电话 13800138000, 微信',
  'peter weber 0151',
  '1 1, 2 2, 3 3',
  'at licht dot test',
]

describe('K1: every character main hides is hidden here', () => {
  it.each([
    ['no address, contacts of the record known', CONTACTS, false, 22_963],
    ['no address, no contacts known', [], false, 22_964],
    ['any address, contacts of the record known', CONTACTS, true, 22_965],
    ['any address, no contacts known', [], true, 22_966],
  ] as const)('5,000 generated texts: %s', { timeout: 120_000 }, (_name, contacts, withAddress, seed) => {
    const random = seeded(seed)
    const leaks: string[] = []
    let hiding = 0
    for (let i = 0; i < 5_000; i++) {
      let text = random.next() < 0.5 ? random.pick(PLAIN) : ''
      const pieces = 2 + Math.floor(random.next() * 4)
      for (let k = 0; k < pieces; k++) text += random.digits(random.pick(random.next() < 0.75 ? DETAILS : PLAIN)) + random.pick(GLUE)
      const address = withAddress ? random.pick(HIDING) : null
      const { hidden } = mainMask(text, PARTIES, contacts)
      if (hidden.includes(true)) hiding++
      const out = maskPeople(text, PARTIES, contacts, address)
      const piece = leak(text, out, hidden)
      if (piece !== null) leaks.push(`${JSON.stringify(text)} with ${JSON.stringify(address)} => ${JSON.stringify(out)}`)
      // an address without a letter or a digit changes nothing
      if (address && !/[\p{L}\p{N}]/u.test(address)) expect(out).toBe(maskPeople(text, PARTIES, contacts, null))
    }
    expect(hiding).toBeGreaterThan(4_000)
    expect({ leaks: leaks.length, examples: leaks.slice(0, 5) }).toEqual({ leaks: 0, examples: [] })
  })

  it('the measure itself sees a detail that is left over, and none where there is none', () => {
    const text = 'Mail a@b.test, tel 030 1234567 ok'
    const { out, hidden } = mainMask(text, [])
    expect(out).toBe('Mail [removed], tel [removed] ok')
    expect(leak(text, out, hidden)).toBeNull()
    expect(leak(text, 'Mail [removed] ok', hidden)).toBeNull()
    expect(leak(text, 'Mail [removed], tel 030 1234567 ok', hidden)).not.toBeNull()
    expect(leak(text, 'Mail [removed]7 ok', hidden)).not.toBeNull()
    expect(leak(text, text, hidden)).not.toBeNull()
  })
})

/**
 * K4: the three e-mail rules may become cheaper, not different. What is read here is the text without any address, and it has to be
 * main's to the letter, so that a rule finds neither less nor more.
 */
const LONG = 'long.local-part_'.repeat(80)
const MAILS = [
  'a@b.cd',
  'peter@weber.com',
  'x.y+z%q_w@sub.licht-werk.co.uk',
  'info@例子.测试',
  '王@licht.test',
  '1@2.de',
  'a@b',
  '@b.cd',
  'a@.cd',
  'a@b..cd',
  'a@b.c',
  'a@-.cd',
  'a@b.cd.',
]
const SPELLED = [
  'a (at) b.cd',
  'peter [at] weber dot de',
  'x{at}y{dot}z',
  'a ( AT ) b [ dot ] c (dot) d',
  'a(at)b',
  'a (at) b dot',
  'a (at] b.cd',
  '王(at)licht.test',
  'a (at) b . cd',
]
const WORDED = [
  'a at b dot cd',
  'peter AT weber DOT com dot de',
  'a at b',
  'a at b dot',
  'look at it',
  'at at at dot at',
  '王 at licht dot test',
  'a  at\nb  dot\tcd',
  'dot at dot dot dot',
]
const JOINTS = [
  '',
  '%',
  '+',
  '_',
  '.',
  '-',
  '@',
  '电话',
  '市',
  'é',
  '1',
  'at',
  'dot',
  ' ',
  '  ',
  '\n',
  ' at ',
  ' dot ',
  '(at)',
  ' (dot) ',
  ',',
  '\u00A0',
  '\u200B',
  '😀',
]

const compare = (text: string, contacts: readonly string[] = []) => ({
  text,
  out: maskPeople(text, PARTIES, contacts, null),
  main: mainMask(text, PARTIES, contacts).out,
})
const differing = (texts: readonly string[], contacts: readonly string[] = []) =>
  texts.map((text) => compare(text, contacts)).filter(({ out, main }) => out !== main)
const cut = (text: string) => (text.length > 160 ? `${text.slice(0, 80)} ... ${text.slice(-60)} (${text.length})` : text)
const report = (found: ReturnType<typeof differing>) => ({
  differ: found.length,
  examples: found.slice(0, 4).map(({ text, out, main }) => [text, out, main].map(cut)),
})

describe('K4: the e-mail rules find what main finds, no less and no more', () => {
  it('addresses in one run, joined by any sign', { timeout: 60_000 }, () => {
    const texts = JOINTS.flatMap((joint) =>
      [...MAILS, ...SPELLED, ...WORDED].flatMap((one) =>
        [...MAILS, ...SPELLED, ...WORDED].flatMap((other) => [`${one}${joint}${other}`, `${joint}${one}${joint}${other}${joint}${one}${joint}`]),
      ),
    )
    // most of them hold an address: the comparison is not one of untouched texts
    expect(texts.filter((text) => mainMask(text, []).out !== text).length).toBeGreaterThan(texts.length / 2)
    expect(report(differing(texts))).toEqual({ differ: 0, examples: [] })
    expect(report(differing(texts, ['peter@weber.com']))).toEqual({ differ: 0, examples: [] })
  })

  it('local parts, domains and spaces of more than 1,000 characters', { timeout: 60_000 }, () => {
    const runs = [LONG, 'a'.repeat(1_500), '市'.repeat(1_200), '1'.repeat(1_100), '%+_.-'.repeat(250), 'a.'.repeat(700), '😀'.repeat(600)]
    const texts = runs.flatMap((run) => [
      `${run}@weber.test`,
      `Mail ${run}@weber.test电话13800138000`,
      `${run}@weber`,
      `${run}@${run}.de`,
      `a@${run}.de`,
      `a@b.${run}`,
      `a@b.cd${run}@e.fg`,
      `${run} (at) weber.test`,
      `${run} at weber dot test`,
      `a (at) ${run} dot de`,
      `a at ${run} dot de`,
      `${run} ${run}@weber.test ${run}`,
      `${run}${' '.repeat(1_100)}at${' '.repeat(1_100)}weber dot test`,
      `${run}${' '.repeat(1_100)}(at) weber.test`,
    ])
    expect(maskPeople(`Mail ${LONG}@weber.test ok`, [])).toBe('Mail [removed] ok')
    expect(report(differing(texts))).toEqual({ differ: 0, examples: [] })
  })

  it('chains of spelled and worded addresses', () => {
    const texts = [2, 3, 7, 40, 200].flatMap((times) => [
      'a at b dot cd '.repeat(times),
      'a (at) b (dot) cd '.repeat(times),
      `a at b${' dot cd'.repeat(times)}`,
      `a (at) b${' (dot) cd'.repeat(times)}`,
      `a at b${' dot cd'.repeat(times)} at e dot fg`,
      `${'a at '.repeat(times)}b dot cd`,
      `${'a (at) '.repeat(times)}b.cd`,
      `${'a@'.repeat(times)}b.cd`,
      `a@${'b.'.repeat(times)}cd@e.fg`,
      `${'a@b.cd'.repeat(times)}`,
      `${'at '.repeat(times)}dot at`,
    ])
    expect(report(differing(texts))).toEqual({ differ: 0, examples: [] })
  })

  it('20,000 generated runs (seed 22968)', { timeout: 120_000 }, () => {
    const random = seeded(22_968)
    const atoms = [
      'a',
      'b.c',
      'cd',
      '市',
      '王',
      '1',
      '22',
      '.',
      '..',
      '-',
      '_',
      '%',
      '+',
      '@',
      '@',
      'at',
      'AT',
      'dot',
      '(at)',
      '[at]',
      '{ at }',
      '(dot)',
      '[ dot ]',
      ' ',
      ' ',
      '  ',
      '\n',
      'é',
      'e\u0301',
      '😀',
      ',',
      '(',
      ')',
      'ſ',
      'K',
    ]
    const texts = Array.from({ length: 20_000 }, (_, i) => {
      const parts = i % 2 ? atoms : [...MAILS, ...SPELLED, ...WORDED, ...JOINTS]
      return Array.from({ length: 2 + Math.floor(random.next() * (i % 2 ? 14 : 5)) }, () => random.pick(parts)).join('')
    })
    expect(texts.filter((text) => mainMask(text, []).out !== text).length).toBeGreaterThan(6_000)
    expect(report(differing(texts))).toEqual({ differ: 0, examples: [] })
  })
})

/**
 * K5: white space around the parts of a label may match in one way only, but what stands behind the label is still found.
 * The runs stay short here: main itself needs the cube of their length.
 */
const LABELS = [
  ...['account', 'acct', 'a/c', 'konto', 'Kontonummer', 'kto', 'kto.', 'BLZ', 'bankleitzahl', 'sort code', 'routing', 'VAT', 'ust-idnr', 'UStIdNr.'],
  ...['uid', 'UID.', 'tax id', 'tax number', 'tel', 'Tel.', 'telephone', 'phone', 'mobile', 'cell phone', 'cellphone', 'fax', 'handy', 'telefon'],
  ...['teléfono', 'telefono', 'whatsapp', 'whats app', 'wechat', 'we chat', 'weixin', 'skype', 'telegram', 'line id'],
  ...['账号', '帳號', '账户', '帳戶', '税号', '稅號', '电话', '電話', '手机', '手機', '微信'],
  ...['SWIFT', 'BIC', 'Swift code', 'BIC code', 'swift'],
]
const SPACES = ['', ' ', '\t', '\n', '\r\n', '\u00A0', '\u3000', '\u2028', ' \n\u00A0\t', ' '.repeat(40), '\u00A0 '.repeat(20), '\n'.repeat(30)]
const WORDS_BETWEEN = ['', 'id', 'ID', 'no', 'no.', 'number', 'nr', 'nr.', 'code', 'id no.', 'number id', 'idx', 'noone']
const SIGNS = ['', ':', '：', '#', '::', '# :', '-', '.']
const VALUES = ['12345678', 'wx_anna88', '+49 151 2345', '(030) 12/34', 'COBADEFFXXX', 'x', 'id', '号', '']

describe('K5: labels with any white space find what main finds', () => {
  it.each(LABELS)('%s', { timeout: 60_000 }, (label) => {
    const random = seeded(22_969)
    const texts: string[] = []
    for (const word of WORDS_BETWEEN)
      for (const sign of SIGNS)
        for (const value of VALUES) {
          // every space in each of the three places in turn, the other two at random
          const at = texts.length
          const [one, two, three] = [0, 1, 2].map((place) => (at % 3 === place ? (SPACES[Math.floor(at / 3) % SPACES.length] as string) : random.pick(SPACES)))
          texts.push(`Hi ${label}${one}${word}${two}${sign}${three}${value} ok`)
        }
    expect(texts.filter((text) => mainMask(text, []).out !== text).length).toBeGreaterThan(texts.length / 10)
    expect(report(differing(texts))).toEqual({ differ: 0, examples: [] })
  })

  it('10,000 generated chains of labels, white space and values (seed 22970)', { timeout: 120_000 }, () => {
    const random = seeded(22_970)
    const texts = Array.from({ length: 10_000 }, () =>
      Array.from({ length: 3 + Math.floor(random.next() * 9) }, () => random.pick(random.pick([LABELS, SPACES, SPACES, WORDS_BETWEEN, SIGNS, VALUES]))).join(
        '',
      ),
    )
    expect(texts.filter((text) => mainMask(text, []).out !== text).length).toBeGreaterThan(1_000)
    expect(report(differing(texts))).toEqual({ differ: 0, examples: [] })
  })
})

/** K6: a piece of a name without a letter or a digit names nobody. That is the one thing taken differently from main. */
describe('K6: names with free-standing dashes', () => {
  const MESSAGE = 'Dear Peter -- Weber, peter-weber, PeterWeber: 500 pcs -- FL-200 --- M8 .. (ok) && 5 – 6 — Weber -- Licht'

  it.each(['--', '---', '- -', '-- --', '..', '.', '&&', '()', '–', '——', '*** ***', '😀😀', '', '   '])('the name %j masks nothing', (name) => {
    for (const person of [true, false]) expect(maskPeople(MESSAGE, [{ mark: '[[BUYER]]', name, person }])).toBe(MESSAGE)
  })

  it.each([
    ['Peter -- Weber', ['Peter -- Weber', 'Peter', 'Weber']],
    ['Peter --- --- Weber', ['Peter --- --- Weber', 'Peter', 'Weber']],
    ['Peter Weber --', ['Peter Weber', 'Peter', 'Weber']],
    ['-- Peter Weber', ['Peter Weber', 'Peter', 'Weber']],
    ['-- Weber --', ['Weber']],
    ['Peter - Weber', ['Peter - Weber', 'Peter', 'Weber']],
  ] as const)('%s is masked by its words alone', (name, words) => {
    const texts = [MESSAGE, 'Weber', 'x -- Weber --', 'Peter\n--\nWeber', 'a -- b', '----', 'Peterweber -- Webers', '-Peter-Weber-']
    // dashes and space that only a free dash of the name would take along may stay or go
    const plain = (text: string) => text.replace(/[\s-]*(\[\[BUYER\]\])[\s-]*/g, '$1')
    for (const text of texts) {
      // main without the dash pieces: each word a party of its own
      const main = mainMask(
        text,
        words.map((word) => ({ mark: '[[BUYER]]', name: word })),
      ).out
      expect(plain(maskPeople(text, [{ mark: '[[BUYER]]', name, person: true }])), text).toBe(plain(main))
    }
  })

  it('every other name is taken as on main', () => {
    const names = [
      ...['Peter Weber', 'Anna-Lena Groß', 'Jean  Luc', "Pat O'Brien", 'J. R. Smith', 'Will Rose', 'MAY', 'X Æ A-12', '7 Eleven', 'A1', '王小明', '王 小明'],
      ...['Weber Licht GmbH', 'Weber-Licht GmbH & Co. KG', 'Best Ltd.', 'Acme, Inc.', '深圳光明股份有限公司', 'B&W', 'C+C (EU) Co.', 'Müller\tSöhne AG', 'éé'],
    ]
    const random = seeded(22_971)
    const forms = (name: string) => [
      name,
      name.toUpperCase(),
      name.toLowerCase(),
      name.replace(/\s+/g, '-'),
      name.replace(/[\s-]+/g, ''),
      name.replace(/\s+/g, ' - \n'),
    ]
    const pieces = [...names.flatMap(forms), ...names.flatMap((name) => name.split(/\s+/)), ' ', ' ', ' ', '-', '--', ', ', 's', '.', '\n']
    const found: { text: string; out: string; main: string }[] = []
    let masked = 0
    for (let i = 0; i < 10_000; i++) {
      const text = Array.from({ length: 1 + Math.floor(random.next() * 7) }, () => random.pick(pieces)).join('')
      const parties = [
        { mark: '[[BUYER]]', name: random.pick(names), person: true },
        { mark: '[[COMPANY]]', name: random.pick(names) },
      ]
      const main = mainMask(text, parties).out
      const out = maskPeople(text, parties)
      if (main !== text) masked++
      if (out !== main) found.push({ text: `${text} | ${parties.map(({ name }) => name).join(' | ')}`, out, main })
    }
    expect(masked).toBeGreaterThan(1_000)
    expect(report(found)).toEqual({ differ: 0, examples: [] })
  })
})
