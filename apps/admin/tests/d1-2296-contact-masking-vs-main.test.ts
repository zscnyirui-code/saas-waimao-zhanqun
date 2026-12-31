// #2296, review round 2 (K1): whatever contact detail main's masking takes out of a buyer's message is taken out here as well, with and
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
