// H1-14: a buyer's name or number written in one line with other words never reaches the model provider in readable form,
// ordinary product copy does, and restoring gives back the exact text.
// Every person, address and number below is made up.
import { describe, expect, it } from 'vitest'
import { redactPiiText, restorePiiText } from '../src/index.ts'

const PLACEHOLDER = /\[\[PII_[A-Z]+_\d+\]\]/g
const words = (text: string) => text.normalize('NFC').split(/[^\p{L}\p{M}\p{N}]+/u)

/** Every word of every name is gone, no digit is left, the opening label is untouched, and restoring is exact */
function expectHidden(text: string, names: readonly string[]) {
  const { text: sent, map } = redactPiiText(text)
  const readable = sent.replace(PLACEHOLDER, ' ')
  const left = words(readable)
  const leaked = names.flatMap((name) =>
    words(name).filter((word) => word !== '' && (left.includes(word) || (/\p{Script=Han}/u.test(word) && readable.includes(word)))),
  )
  expect(leaked, `still readable in "${sent}"`).toEqual([])
  expect(readable, `digits still readable in "${sent}"`).not.toMatch(/\d/)
  expect(sent).toMatch(/\[\[PII_[A-Z]+_\d+\]\]/)
  const label = /^[^:：]*[:：]/.exec(text)?.[0]
  if (label !== undefined && names.length > 0) expect(sent.startsWith(label), `label kept in "${sent}"`).toBe(true)
  expect(restorePiiText(sent, map)).toBe(text)
}

function expectReadable(text: string) {
  const { text: sent, map } = redactPiiText(text)
  expect(sent).toBe(text)
  expect(map.count).toBe(0)
  expect(restorePiiText(sent, map)).toBe(text)
}

describe('names in one-line signatures and forms', () => {
  it.each<[string, string[]]>([
    ['Full name: Maria email: m@x.com', ['Maria', 'm@x.com']],
    ['Contact name: Li phone: 13800000000', ['Li']],
    ['Buyer name: Kumar company: ABC', ['Kumar']],
    ['Contact: Maria tel +60 12-345 6789', ['Maria']],
    ['First name: John last name: Smith', ['John', 'Smith']],
    ['First name: John Last name: Smith Email: j@x.com', ['John', 'Smith', 'j@x.com']],
    ['Contact person: Anna Schmidt whatsapp: +49 1512 3456789', ['Anna', 'Schmidt']],
    ['Customer name: Omar Said country: Oman', ['Omar', 'Said']],
    ['Attn: Peter purchasing dept', ['Peter']],
    ['Attn: Peter Novak purchasing dept', ['Peter', 'Novak']],
    ['Contact: John needs samples', ['John']],
    ['Contact: John needs a quote', ['John']],
    ['Contact: John wants samples', ['John']],
    ['Contact: John can sign the order', ['John']],
    ['Contact: John has a question', ['John']],
    ['Contact: John Smith needs a quote', ['John', 'Smith']],
  ])('%s', (text, names) => expectHidden(text, names))

  it.each<[string, string[]]>([
    ['Contact: Hans braucht ein Angebot', ['Hans']],
    ['Contact: Jürgen Müller möchte Muster', ['Jürgen', 'Müller']],
    ['Contact: Siti perlu sebut harga', ['Siti']],
    ['Contact: Ahmad bin Ismail mahu sampel', ['Ahmad', 'Ismail']],
    ['Contact: Minh cần báo giá', ['Minh']],
    ['Contact: Nguyễn Văn Đức muốn đặt hàng', ['Nguyễn', 'Văn', 'Đức']],
    ['Contact: Juan necesita una oferta', ['Juan']],
    ['Contact: José Núñez quiere muestras', ['José', 'Núñez']],
    ['联系人：John needs', ['John']],
    ['联系人：John 需要报价', ['John']],
    ['联系人：王小明 电话：13800000000', ['王小明']],
    ['姓名：李雷 邮箱：lilei@x.com', ['李雷', 'lilei@x.com']],
  ])('other languages after a known label: %s', (text, names) => expectHidden(text, names))

  it.each<[string, string[]]>([
    ['Ansprechpartner: Hans Becker Telefon: +49 30 901820', ['Hans', 'Becker']],
    ['Nama: Siti Aminah telefon: +60 12-345 6789', ['Siti', 'Aminah']],
    ['Người liên hệ: Minh Tran điện thoại: +84 912 345 678', ['Minh', 'Tran']],
    ['Contacto: Juan Perez correo: juan@x.com', ['Juan', 'Perez', 'juan@x.com']],
    ['Nombre: Juan Perez teléfono: +34 612 345 678', ['Juan', 'Perez']],
  ])('label in the language itself: %s', (text, names) => expectHidden(text, names))
})

describe('names behind a lead-in, several names, lower case', () => {
  it.each<[string, string[]]>([
    ['Contact: my colleague John Smith', ['John', 'Smith']],
    ['Contact: our manager John Smith', ['John', 'Smith']],
    ['Contact: the buyer Anna Schmidt', ['Anna', 'Schmidt']],
    ['Contact: Ann and Bob Tan', ['Ann', 'Bob', 'Tan']],
    ['Contact: Ann or Bob Tan', ['Ann', 'Bob', 'Tan']],
    ['Contact: Ann und Bob Tan', ['Ann', 'Bob', 'Tan']],
    ['Contact: Ann oder Bob Tan', ['Ann', 'Bob', 'Tan']],
    ['Contact: Ann dan Bob Tan', ['Ann', 'Bob', 'Tan']],
    ['Contact: Ann & Bob Tan', ['Ann', 'Bob', 'Tan']],
    ['Contact: Ann, Bob and Carl Tan', ['Ann', 'Bob', 'Carl', 'Tan']],
    ['Contact: will smith', ['will', 'smith']],
    ['Contact: my linh', ['my', 'linh']],
    ['Contact: an nguyen', ['an', 'nguyen']],
    ['Contact: will smith and an nguyen', ['will', 'smith', 'an', 'nguyen']],
  ])('%s', (text, names) => expectHidden(text, names))
})

describe('product copy stays readable', () => {
  it.each([
    'Contact: our sales team today',
    'Contact: Silver alloy',
    'LED 5050-2835, SKU AB-2835-5050, part 304-316',
    '600x600x10 mm, 1200-1500 lm, 100-277 V',
    'USD 1,250.00, $12.50-15.00, MOQ 1000-5000 pcs',
    '2026-12-25, 25/12/2026, 2019-2026, since 1998',
    'HS 9405.42.0000, HS 940542, EN 60598-1',
    'WeChat support and WhatsApp chat available',
    'PAR30-12W-3000K, 220-240V, IP65, CRI 90, 50,000 h, HS 9405.42.0000, ISO 9001:2015, VALVE-304',
    'Cell: 18650-2500',
    'Cell: 18650-3000',
    'Cell: 21700-5000',
    'Cell: 26650-5000',
  ])('%s', (text) => expectReadable(text))

  it('Cell: 12345-6789 is a telephone number', () => expectHidden('Cell: 12345-6789', []))
})

describe('international numbers', () => {
  it.each([
    '+60123456789',
    '+60 12-345 6789',
    '+1 (202) 555-0143',
    '+1-202-555-0143',
    '+1.202.555.0143',
    '+44 20 7946 0958',
    '+44 (0)20 7946 0958',
    '+44 (0) 20 7946 0958',
    '+49 30/901820',
    '+33 1 23 45 67 89',
    '+86 138 0000 0000',
    '+55 (11) 91234-5678',
    '+7 (912) 345-67-89',
    '(+60) 12-345 6789',
    '+ 60 12 345 6789',
    '0060 12-345 6789',
    '0086-13800000000',
    '＋86 13800000000',
    '+60\u00a012\u00a0345\u00a06789',
    '+60 12\u2013345\u20136789',
  ])('%s', (phone) => {
    expectHidden(`Please call ${phone} today`, [])
    expectHidden(`Contact: Maria tel ${phone}`, ['Maria'])
  })
})

describe('long texts finish in time', () => {
  const LENGTH = 10_000
  const LIMIT_MS = 500
  const fill = (unit: string) => unit.repeat(Math.ceil(LENGTH / unit.length)).slice(0, LENGTH)
  it.each([
    ['plus signs only', fill('+')],
    ['plus signs with long digit runs', fill(`+${'1'.repeat(40)}`)],
    ['one plus sign and one digit run', `+${'1'.repeat(LENGTH - 1)}`],
    ['plus signs with spaced digits', fill('+1 23 45 67 89 01 23 45 ')],
    ['name labels without names', fill('Contact: ')],
    ['name labels with names', fill('Contact: Ann and Bob Tan ')],
    ['Chinese name labels', fill('联系人：')],
    ['a lower-case run', fill('a')],
    ['a lower-case run after a label', `Contact: ${fill('a')}`],
    ['lower-case words after a label', `Contact: ${fill('my abc ')}`],
    ['spaces after a label', `Contact: ${fill(' ')}`],
  ])('%s', (_name, text) => {
    const started = performance.now()
    const { text: sent, map } = redactPiiText(text)
    expect(performance.now() - started).toBeLessThan(LIMIT_MS)
    expect(restorePiiText(sent, map)).toBe(text)
  })
})
