// H1-14: ordinary spellings of phone numbers, messenger accounts, e-mail addresses and names are replaced before a payload
// goes to the model provider and come back exactly; ordinary business text next to them stays readable for the model.
// Every person, account, address and number below is made up.
import { describe, expect, it } from 'vitest'
import { redactPiiPayload, restorePiiPayload } from '../src/index.ts'

type Tag = 'EMAIL' | 'PHONE' | 'WECHAT' | 'PERSON'

const BUSINESS_LINE = 'Please quote 1000 pcs of LED Panel 60x60, 220-240 V'
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

/**
 * Each secret is gone as a whole and only a placeholder stands in its place: labels, separators and the words around it
 * are unchanged. A name may take one placeholder or one per word. Without a tag any kind of placeholder will do.
 */
function expectHidden(text: string, secrets: readonly string[], tag?: Tag) {
  const one = `\\[\\[PII_${tag ?? '[A-Z_]+'}_\\d+\\]\\]`
  let pattern = ''
  let done = 0
  for (const secret of secrets) {
    const at = text.indexOf(secret, done)
    if (at < 0) throw new Error(`test data: "${secret}" is not in "${text}"`)
    pattern += `${literal(text.slice(done, at))}${one}(?: ${one})*`
    done = at + secret.length
  }
  const shape = new RegExp(`^${pattern}${literal(text.slice(done))}$`, 'u')

  const payload = { message: text, history: [`${text}\n${BUSINESS_LINE}`], quantity: 1000, urgent: true, note: null }
  const { sanitized, map } = redactPiiPayload(payload)
  expect(sanitized.message).toMatch(shape)
  expect(sanitized.history[0]).toBe(`${sanitized.message}\n${BUSINESS_LINE}`)
  expect({ quantity: sanitized.quantity, urgent: sanitized.urgent, note: sanitized.note }).toEqual({ quantity: 1000, urgent: true, note: null })
  expect(restorePiiPayload(sanitized, map)).toEqual(payload)
}

describe('phone numbers after a label', () => {
  it.each([
    ['Phone number: 60123456789', '60123456789'],
    ['Tel. 612 345 678', '612 345 678'],
    ['Teléfono: 612 345 678', '612 345 678'],
    ['Telefon: 030 901820', '030 901820'],
    ['Tel: 030/901820', '030/901820'],
    ['Tel: +49 (0) 30 / 901820', '+49 (0) 30 / 901820'],
    ['هاتف: 0501234567', '0501234567'],
    ['هاتف: +٩٦٦ ٥٠ ١٢٣ ٤٥٦٧', '+٩٦٦ ٥٠ ١٢٣ ٤٥٦٧'],
  ])('%s', (text, phone) => expectHidden(text, [phone], 'PHONE'))
})

describe('phone numbers without a label', () => {
  it.each(['+49 (0) 30 / 901820', '+٩٦٦ ٥٠ ١٢٣ ٤٥٦٧', '0501234567', '02112345678', '00966501234567', '8613800000000', '202 555 0143'])('%s', (phone) => {
    expectHidden(phone, [phone], 'PHONE')
    expectHidden(`Please call ${phone} today`, [phone], 'PHONE')
  })
})

describe('a hyphenated number is hidden whatever follows it', () => {
  it.each(['Office 202-555-0143 W www.example.test', '202-555-0143 A. Lee', '202-555-0143 K', 'Call 202-555-0143 m', '202-555-0143 units'])('%s', (text) =>
    expectHidden(text, ['202-555-0143'], 'PHONE'),
  )
})

describe('messenger accounts', () => {
  it.each([
    ['我的微信是ann_test_01', 'ann_test_01'],
    ['微信号是 ann_test_01', 'ann_test_01'],
    ['my wechat is ann_test_01', 'ann_test_01'],
    ['WeChat number: ann_test_01', 'ann_test_01'],
    ['VX：ann_test_01', 'ann_test_01'],
  ])('WeChat: %s', (text, account) => expectHidden(text, [account], 'WECHAT'))

  it.each([
    ['QQ: 123456789', '123456789'],
    ['Line ID: ann_test', 'ann_test'],
    ['Zalo: 0912345678', '0912345678'],
  ])('%s', (text, account) => expectHidden(text, [account]))

  // The "@" and "live:" in front identify nobody, so they may stay or go
  it.each([
    ['Telegram: @ann_test', /^Telegram: @?\[\[PII_[A-Z_]+_\d+\]\]$/],
    ['Skype: live:ann_test', /^Skype: (?:live:)?\[\[PII_[A-Z_]+_\d+\]\]$/],
  ])('%s', (text, shape) => {
    const payload = { message: text }
    const { sanitized, map } = redactPiiPayload(payload)
    expect(sanitized.message).toMatch(shape)
    expect(restorePiiPayload(sanitized, map)).toEqual(payload)
  })
})

describe('an account field takes its own value and nothing else', () => {
  it.each([
    ['Zalo: +84 912 345 678', '+84 912 345 678'],
    ['Telegram: +49 1512 3456789', '+49 1512 3456789'],
    ['WeChat: +86 138 0000 0000', '+86 138 0000 0000'],
    ['QQ: 1234 56789', '1234 56789'],
  ])('a spaced number goes as a whole: %s', (text, number) => expectHidden(text, [number]))

  it.each<[string, string, string]>([
    ['Skype:\nPhone: 6234 5678', '6234 5678', 'PHONE'],
    ['QQ:\nContact: Ann Sample', 'Ann Sample', 'PERSON'],
    ['QQ: Contact: Ann Sample', 'Ann Sample', 'PERSON'],
    ['Telegram:\r\nMobile: 912 345 678', '912 345 678', 'PHONE'],
    ['Line ID:\nFull name: Ann Sample', 'Ann Sample', 'PERSON'],
    ['WeChat:\nPhone: 6234 5678', '6234 5678', 'PHONE'],
    ['Kontakt:\nContact: Ann Sample', 'Ann Sample', 'PERSON'],
  ])('an empty field leaves the next one alone: %j', (text, secret, tag) => expectHidden(text, [secret], tag as Tag))

  it.each(['Skype:\nWe need 500 pcs', 'QQ:\n1000 pcs', 'Zalo:\nLED Panel'])('no value from the next line: %j', (text) => {
    const { sanitized, map } = redactPiiPayload({ message: text })
    expect(sanitized.message).toBe(text)
    expect(map.count).toBe(0)
  })
})

describe('e-mail addresses', () => {
  it.each(['ann@example.com\u0301', 'ann@mail.example.co.uk\u0301', 'ann@example.com\ufe0f', 'ann@mail.example.co.uk\ufe0f'])(
    'with a mark behind it: %j',
    (text) => {
      // The mark itself may stay or go
      const payload = { message: `Email: ${text}` }
      const { sanitized, map } = redactPiiPayload(payload)
      expect(sanitized.message).toMatch(/^Email: \[\[PII_EMAIL_\d+\]\]\p{M}?$/u)
      expect(restorePiiPayload(sanitized, map)).toEqual(payload)
    },
  )

  it.each(['ann @ example.com', 'info@müller.example'])('%s', (email) => {
    expectHidden(`Email: ${email}`, [email], 'EMAIL')
    expectHidden(`Please write to ${email}, thanks`, [email], 'EMAIL')
  })
})

describe('names', () => {
  it.each<[string, string[]]>([
    ['Kontakt: Hans Becker', ['Hans Becker']],
    ['Vorname: Hans Nachname: Becker', ['Hans', 'Becker']],
    ['聯絡人：王小明', ['王小明']],
    ['收货人：王小明', ['王小明']],
    ['联系人 王小明', ['王小明']],
    ['الاسم: ليلى سالم', ['ليلى سالم']],
    ['جهة الاتصال: ليلى سالم', ['ليلى سالم']],
    ['Contact: ليلى سالم', ['ليلى سالم']],
    ['联系人：张三、李四', ['张三', '李四']],
    ['Contact: Ann / Bob', ['Ann', 'Bob']],
  ])('%s', (text, names) => expectHidden(text, names, 'PERSON'))

  // "Name:" alone also stands in front of products, so a sign of a person is needed: here the title, which may stay or go
  it('Name: Ms Ann Sample', () => {
    const { sanitized, map } = redactPiiPayload({ message: 'Name: Ms Ann Sample' })
    expect(sanitized.message).toMatch(/^Name: (?:Ms )?\[\[PII_PERSON_\d+\]\](?: \[\[PII_PERSON_\d+\]\])*$/)
    expect(restorePiiPayload(sanitized, map)).toEqual({ message: 'Name: Ms Ann Sample' })
  })

  // Behind "，" any clause may follow, so a second bare name may be missed; the first one never
  it('联系人：张三，李四', () => {
    const { sanitized, map } = redactPiiPayload({ message: '联系人：张三，李四' })
    expect(sanitized.message).toMatch(/^联系人：\[\[PII_PERSON_\d+\]\]，(?:李四|\[\[PII_PERSON_\d+\]\])$/)
    expect(restorePiiPayload(sanitized, map)).toEqual({ message: '联系人：张三，李四' })
  })
})

const PLACEHOLDER = /\[\[PII_[A-Z_]+_\d+\]\]/g

describe('two phone numbers joined by a slash or a dash are both hidden', () => {
  it.each([
    ['Tel: 62345678 / 67654321', 'Tel: '],
    ['Tel: 62345678/67654321', 'Tel: '],
    ['Tel: 612 345 678 / 612 345 679', 'Tel: '],
    ['Tel: +65 6234 5678 / 6765 4321', 'Tel: '],
    ['+65 6234 5678 / 6765 4321', ''],
    ['Phone: 021-62345678 / 62345679', 'Phone: '],
    ['Tel: 612 345 678 - 612 345 679', 'Tel: '],
    ['Tel: 06 12 34 56 78 - 07 12 34 56 78', 'Tel: '],
    ['+33 6 12 34 56 78 / 138 0000 0000', ''],
  ])('%s', (text, label) => {
    // One placeholder for both or one for each
    const payload = { message: text, line: `${text}\n${BUSINESS_LINE}` }
    const { sanitized, map } = redactPiiPayload(payload)
    expect(sanitized.message.startsWith(label)).toBe(true)
    expect(sanitized.message.slice(label.length)).toMatch(/^\[\[PII_PHONE_\d+\]\](?: ?[/-] ?\[\[PII_PHONE_\d+\]\])?$/)
    expect(sanitized.line).toBe(`${sanitized.message}\n${BUSINESS_LINE}`)
    expect(restorePiiPayload(sanitized, map)).toEqual(payload)
  })
})

describe('nothing of a value under a contact key stays readable', () => {
  it.each<[string, string]>([
    ['contact', 'Ann Lee 0501234567'],
    ['contact', 'VX: ann_01'],
    ['contact', '202 555 0143'],
    ['contact', 'Ann Lee, Skype: live:ann_test'],
    ['contact', 'Ann Lee, +60 12-345 6789'],
    ['contact_person', 'Name: Ann Sample'],
    ['phone', '0501234567 ask for Ann'],
    ['wechat', 'my wechat is ann_test_01'],
    ['email', 'ann @ example.com (Ann)'],
  ])('%s: %s', (key, value) => {
    const payload = { [key]: value, list: { [key]: [value] }, message: BUSINESS_LINE }
    const { sanitized, map } = redactPiiPayload(payload)
    expect(sanitized.message).toBe(BUSINESS_LINE)
    for (const sent of [sanitized[key], (sanitized.list as Record<string, string[]>)[key]?.[0]]) {
      expect(sent).toMatch(/\[\[PII_[A-Z_]+_\d+\]\]/)
      expect(String(sent).replace(PLACEHOLDER, '')).not.toMatch(/[\p{L}\p{N}]/u)
    }
    expect(restorePiiPayload(sanitized, map)).toEqual(payload)
  })
})

// The parts listed here were hidden by the first version of the masking (#2169); more spellings must never cost one of them
describe('what the first version hid in ordinary contact lines stays hidden', () => {
  it.each<[string, string[]]>([
    ['Contact: Hans Becker, Tel: +49 30/901820', ['Hans', 'Becker', '901820']],
    ['Contact: Ann, Bob and Carl Tan', ['Ann', 'Bob', 'Carl', 'Tan']],
    ['Full name: Ann Sample, Email: ann@example.com', ['Ann', 'Sample', 'ann@', 'example.com']],
    ['Attn: Peter Novak', ['Peter', 'Novak']],
    ['Nama: Siti Aminah', ['Siti', 'Aminah']],
    ['Contacto: Juan Perez', ['Juan', 'Perez']],
    ['联系人：王经理，电话：021-62345678', ['王经理', '62345678']],
    ['联系人：王经理，质保两年', ['王经理']],
    ['联系人：张三，李四', ['张三']],
    ['收件人：李雷 13800000000', ['李雷', '13800000000']],
    ['Tel: 62345678', ['62345678']],
    ['Tel: 62345678 / 67654321', ['62345678']],
    ['+65 6234 5678 / 6765 4321', ['6234', '5678']],
    ['Tel: 612 345 678 / 612 345 679', ['678']],
    ['Tel: 202 555 0143', ['202', '555', '0143']],
    ['Tel: 612 345 678 - 612 345 679', ['612', '678 ']],
    ['Zalo: +84 912 345 678', ['84', '912', '345', '678']],
    ['WeChat:\nann_test_01', ['ann_test_01']],
    ['Tel: 202.555.0143', ['202', '555', '0143']],
    ['Tel: 300 600 1200', ['300', '600', '1200']],
    ['Tel: 0901210000', ['0901210000']],
    ['Phone: 0012345678905', ['0012345678905']],
    ['Phone: (202) 555-0143', ['202', '555', '0143']],
    ['Call 202-555-0143 today', ['202', '555', '0143']],
    ['Mobile: 0501234567', ['0501234567']],
    ['Cell: 12345-6789', ['12345', '6789']],
    ['Fax: 030 901820', ['030', '901820']],
    ['Landline 0755-12345678', ['0755', '12345678']],
    ['手机：138 0000 0000', ['138', '0000']],
    ['0060 12-345 6789', ['0060', '345', '6789']],
    ['WhatsApp 0501234567', ['0501234567']],
    ['https://wa.me/60123456789', ['60123456789']],
    ['WeChat: 0901210000', ['0901210000']],
    ['微信号：ann_test_01', ['ann_test_01']],
    ['WeChat ID ann_test_01', ['ann_test_01']],
    ['Ann Lee <ann@example.com>', ['ann@', 'example.com']],
    ['éann@example.com', ['ann@', 'example.com']],
  ])('%s', (text, hidden) => {
    const payload = { message: text }
    const { sanitized, map } = redactPiiPayload(payload)
    const readable = sanitized.message.replace(PLACEHOLDER, ' ')
    expect(
      hidden.filter((part) => readable.includes(part)),
      `still readable in "${sanitized.message}"`,
    ).toEqual([])
    expect(restorePiiPayload(sanitized, map)).toEqual(payload)
  })
})

describe('ordinary business text stays readable', () => {
  const CONTACT_LINE = 'Contact: Ann Sample, Tel: +60 12-345 6789, WeChat: ann_test_01'

  it.each([
    '0402 0603 0805 1206 capacitors',
    'HS code 8536.50.80',
    'PO 4500123456',
    'M8x1.25',
    '220-240 V',
    'Name: LED Panel 60x60',
    'Line speed: 120 m/min',
    'Telegraphic transfer 30/70',
    'MOQ 1000 pcs',
    'Model name: AX-200',
    'Delivery 2026-12-25',
    'Delivery 25.12.2026',
    'Delivery 25/12/2026',
    '交货日期 2026年12月25日',
    'USD 1,250.00',
    'EUR 12.50-15.00 per piece',
    '单价 ¥3200.00',
    'HS code 0901210000',
    'HS code: 0901210000, 0902100000',
    '海关编码 0902100000',
    'EAN 0012345678905',
    'Barcode: 0012345678905',
    'OE number 0445110183',
    'Part No. 0445110183',
    '规格 300 600 1200 毫米',
    '数量 200 500 1000 箱',
    '250 500 1000 ml',
    '200 500 1000 bags',
    '300 600 1200 cartons',
    'Solar cell: 156/182/210 mm',
    'Solar cell: 156.75/158.75/166 mm',
    'Solar cell: 166.75 / 182.2 mm',
    'Dimensions: 600 400 1800',
    '300 300 4000 lumens',
    'Ref. 0281002315',
    'Reference: 0281002315',
    'Certificate No. 0123456789',
    '注册号 0123456789',
    'Kontakt: Silver alloy',
    'Name: Stainless Steel Ball Valve',
    'Name: 太阳能路灯',
    '联系人 请填写',
  ])('%s', (text) => {
    const alone = redactPiiPayload({ message: text })
    expect(alone.sanitized.message).toBe(text)
    expect(alone.map.count).toBe(0)

    const payload = { above: `${text}\n${CONTACT_LINE}`, below: `${CONTACT_LINE}\n${text}`, sameLine: `${text}; ${CONTACT_LINE}` }
    const { sanitized, map } = redactPiiPayload(payload)
    const contact = redactPiiPayload({ message: CONTACT_LINE }).sanitized.message
    expect(contact).toMatch(/^Contact: \[\[PII_PERSON_1\]\], Tel: \[\[PII_PHONE_1\]\], WeChat: \[\[PII_WECHAT_1\]\]$/)
    expect(sanitized).toEqual({ above: `${text}\n${contact}`, below: `${contact}\n${text}`, sameLine: `${text}; ${contact}` })
    expect(restorePiiPayload(sanitized, map)).toEqual(payload)
  })
})

describe('no digit of a labelled number stays readable, whatever its label, spelling and surroundings', () => {
  const LABELS = [
    ...['Tel', 'Phone', 'Phone number', 'Mobile', 'Mobile no.', 'Cell phone', 'Fax', 'WhatsApp', 'Zalo', 'Telegram', 'WeChat'],
    ...['Telefon', 'Handy', 'Téléphone', 'Teléfono', 'Móvil', 'Telefone', 'Celular', 'Telefono', 'Telefoon', 'Telepon'],
    ...['Телефон', 'Тел', 'Điện thoại', 'هاتف', '电话', '手机', '手机号', '联系电话', '電話', '전화'],
  ]
  const NUMBERS = [
    ...['62345678', '6234 5678', '612 345 678', '612-345-678', '612.345.678', '06 12 34 56 78', '06.12.34.56.78', '030 901820', '030/901820'],
    ...['202 555 0143', '202-555-0143', '(202) 555-0143', '+1 (202) 555-0143', '+44 (0)20 7946 0958', '+49 30 901820', '+49 (0) 30 / 901820'],
    ...['+33 6 12 34 56 78', '0033 6 12 34 56 78', '+34 612 345 678', '+55 11 91234-5678', '(11) 91234-5678', '+7 (495) 123-45-67', '8 (495) 123-45-67'],
    ...['+84 912 345 678', '0912 345 678', '+971 50 123 4567', '0501234567', '00966501234567', '+90 532 123 45 67', '+91 98765 43210'],
    ...['13800000000', '138 0000 0000', '138-0000-0000', '+86 138 0000 0000', '021-62345678', '(0755) 12345678', '+62 812-3456-7890'],
    ...['+82 10-1234-5678', '+81\u00a090\u20131234\u20135678', '+60123456789'],
  ]
  const COLONS = [': ', ':', '：', ' : ', ':  ']
  const JOINTS = [' / ', '/', ' - ', ' – ']
  const REST = [
    ...['', '.', ' today', ', thanks', ' A. Lee', ' W www.example.test', ' W: example.test', ' K', ' m', ' units', ' 米', '只加微信', '。谢谢'],
    ...[' (Ann)', ' - Ann', '，张三', ' Email: ann@example.com', '\nAnn', '\nMOQ 500 pcs', ', MOQ 500 pcs', '; 4000 K', '\nTel:', ' شكرا', ' спасибо'],
  ]
  const digitsOf = (text: string) => text.replace(/\D/g, '')

  it('every label with every spelling, 24,800 texts in all', { timeout: 10_000 }, () => {
    let seed = 20261225
    const pick = <T>(list: readonly T[]): T => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
      return list[(seed >>> 8) % list.length] as T
    }
    const leaks: string[] = []
    let texts = 0
    for (const label of LABELS) {
      for (const number of NUMBERS) {
        for (let round = 0; round < 20; round += 1) {
          // Two rounds in five hold a second number
          const joined = round % 5 < 2 ? `${pick(JOINTS)}${pick(NUMBERS)}` : ''
          const rest = pick(REST)
          const text = `${pick(['', '', 'Hello, ', 'Ann Lee\n', '你好，'])}${label}${pick(COLONS)}${number}${joined}${rest}`
          const { sanitized, map } = redactPiiPayload({ message: text })
          texts += 1
          // Only digits of the text behind the numbers may be left, in their order
          const left = digitsOf(sanitized.message.replace(PLACEHOLDER, ''))
          const restored = restorePiiPayload(sanitized, map).message === text
          if (!restored || !digitsOf(rest).endsWith(left)) leaks.push(`${JSON.stringify(text)} -> ${JSON.stringify(sanitized.message)}`)
        }
      }
    }
    expect(texts).toBe(LABELS.length * NUMBERS.length * 20)
    expect(texts).toBeGreaterThan(20_000)
    expect(leaks.slice(0, 20), `${leaks.length} texts with readable digits`).toEqual([])
  })
})

describe('ordinary text right next to contact data stays readable', () => {
  it.each([
    ['联系人：王经理，质保两年', /^联系人：\[\[PII_PERSON_\d+\]\]，质保两年$/],
    ['联系人：王经理，黄铜阀门', /^联系人：\[\[PII_PERSON_\d+\]\]，黄铜阀门$/],
    ['HS code 0901210000, please call 0501234567', /^HS code 0901210000, please call \[\[PII_PHONE_\d+\]\]$/],
    // The first material was hidden before and may be; the second must not be
    ['Contact: Copper / Brass', /^Contact: (?:Copper|\[\[PII_PERSON_\d+\]\]) \/ Brass$/],
    ['Name: Stainless Steel Ball Valve, Tel: 62345678', /^Name: Stainless Steel Ball Valve, Tel: \[\[PII_PHONE_\d+\]\]$/],
  ])('%s', (text, shape) => {
    const payload = { message: text }
    const { sanitized, map } = redactPiiPayload(payload)
    expect(sanitized.message).toMatch(shape)
    expect(restorePiiPayload(sanitized, map)).toEqual(payload)
  })

  it('codes in fields of their own', () => {
    const payload = { hs_code: '0901210000', ean: '0012345678905', phone: '0501234567' }
    const { sanitized, map } = redactPiiPayload(payload)
    expect(sanitized).toEqual({ hs_code: '0901210000', ean: '0012345678905', phone: '[[PII_PHONE_1]]' })
    expect(restorePiiPayload(sanitized, map)).toEqual(payload)
  })
})

describe('hostile texts of 10,000 characters finish in time', () => {
  const LENGTH = 10_000
  const LIMIT_MS = 500
  const fill = (unit: string) => unit.repeat(Math.ceil(LENGTH / unit.length)).slice(0, LENGTH)

  it.each([
    ['one digit run', fill('1')],
    ['zeros', fill('0')],
    ['short digit groups', fill('050 ')],
    ['size codes', fill('0402 0603 0805 1206 ')],
    ['Arabic digits', fill('٥٠ ')],
    ['slashes and brackets', fill('0 (/ ')],
    ['a phone label and spaces', `Tel. ${fill(' ')}`],
    ['phone labels', fill('Phone number: ')],
    ['messenger labels', fill('Telegram: @ Skype: live: Line ID: ')],
    ['a WeChat label and spaces', `my wechat is ${fill(' ')}`],
    ['Chinese WeChat labels', fill('我的微信是')],
    ['a letter run', fill('a')],
    ['at signs with spaces', fill('a @ ')],
    ['spaces before an at sign', `a${fill(' ')}@`],
    ['spaces after an at sign', `a @${fill(' ')}`],
    ['dots after an at sign', `a@${fill('ü.')}`],
    ['name labels', fill('Vorname: Nachname: ')],
    ['a name label and spaces', `联系人${fill(' ')}`],
    ['a list of Chinese names', `联系人：${fill('张三、')}`],
    ['a list of names with slashes', `Contact: ${fill('Ann / ')}`],
    ['joined phone numbers', `Tel: ${fill('62345678 / ')}`],
    ['a number, spaces and a digit', `Tel: 6234567${fill(' ').repeat(8)}8`],
    ['a number, tabs and a digit', `Tel: 6234567${fill('\t').repeat(8)}8`],
    ['numbers joined by dashes', `Tel: ${fill('62345678 - ')}`],
    ['a labelled digit run', `Zalo: ${fill('912 ')}`],
    ['an account label and spaces', `Zalo${fill(' ')}`],
    ['empty account fields', fill('Skype:\nQQ:\n')],
    ['marks behind an address', `ann@example.com${fill('\u0301')}`],
    ['letters before a spaced at sign', `${fill('a')} @ b`],
    ['a code label and codes', fill('Ref. 0281002315, ')],
    ['codes behind one label', `HS code ${fill('0901210000, ')}`],
    ['Arabic letters after a label', `Contact: ${fill('ليلى ')}`],
  ])('%s', (_name, text) => {
    const payload = { message: text }
    let best = Number.POSITIVE_INFINITY
    for (let round = 0; round < 3; round += 1) {
      const started = performance.now()
      const { sanitized, map } = redactPiiPayload(payload)
      const restored = restorePiiPayload(sanitized, map)
      best = Math.min(best, performance.now() - started)
      expect(restored).toEqual(payload)
    }
    expect(best).toBeLessThan(LIMIT_MS)
  })
})

describe('a value ends where the next contact detail begins', () => {
  it.each<[string, string[]]>([
    ['QQ: 123456789.Tel: 62345678', ['123456789', '62345678']],
    ['QQ:123456789-Tel:62345678', ['123456789', '62345678']],
    ['Skype: ann.Contact: Hans Becker', ['ann', 'Hans Becker']],
    ['WeChat: ann.name.88', ['ann.name.88']],
    ['WeChat: mobile.88', ['mobile.88']],
  ])('%s', (text, secrets) => {
    expectHidden(text, secrets)
  })

  it('an at sign before an address leaves no part of the address readable', () => {
    const payload = { message: 'Contact me @ ann.lee@smith.com' }
    const { sanitized, map } = redactPiiPayload(payload)
    expect(sanitized.message).not.toMatch(/ann|lee|smith/)
    expect(restorePiiPayload(sanitized, map)).toEqual(payload)
  })
})
