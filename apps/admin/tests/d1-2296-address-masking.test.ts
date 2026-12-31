// #2296, review rounds 1 and 3 (S1-S4, K7): taking a delivery address out of a buyer's message. Any address and any message end quickly, an
// address never switches off the masking of contacts and names, everyday words stay readable, and the usual spellings are recognised.
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { maskAddress, maskPeople } from '@/server/ai-privacy'

const MARK = '[removed]'

/** A fixed-seed generator (mulberry32): the same pairs in every run. */
function seeded(seed: number) {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] as T
  const text = (pieces: readonly string[], max: number) => {
    const length = 1 + Math.floor(next() * max)
    let out = ''
    while (out.length < length) out += pick(pieces)
    return out.slice(0, length)
  }
  return { next, pick, text }
}

// ---- S1 -----------------------------------------------------------------------------------------------------------------------

type Call = 'maskAddress' | 'maskPeople'
interface Pair {
  readonly address: string
  readonly message: string
}

const HARD_STOP_MS = 12_000
const LIMIT_MS = 200
const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const SCRIPT = `
import { readFileSync, writeSync } from 'node:fs'
const { module, call, pairs } = JSON.parse(readFileSync(0, 'utf8'))
const loaded = await import(module)
const run = loaded[call] ?? loaded.default[call]
for (const { message, address } of pairs) {
  let best = Infinity
  writeSync(1, 'start\\n')
  for (let i = 0; i < 3; i++) {
    const from = performance.now()
    if (call === 'maskPeople') run(message, [], [], address)
    else run(message, address)
    best = Math.min(best, performance.now() - from)
  }
  writeSync(1, best + '\\n')
}
`

/** Runs the pairs in a process of their own, so an endless one is stopped instead of freezing the suite. Best of three, in ms. */
function timed(call: Call, pairs: readonly Pair[]): Promise<{ times: number[]; stuckAt: number | null }> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', SCRIPT],
      { cwd: ROOT, env: { ...process.env, TSX_TSCONFIG_PATH: `${ROOT}apps/admin/tsconfig.json` }, timeout: HARD_STOP_MS, killSignal: 'SIGKILL' },
      (error, stdout, stderr) => {
        const lines = stdout.split('\n').filter(Boolean)
        const times = lines.filter((line) => line !== 'start').map(Number)
        const started = lines.length - times.length
        if (!error) resolve({ times, stuckAt: null })
        // stopped in the middle of a pair; anything else is a fault of the script, not a slow pair
        else if (error.killed && started > times.length) resolve({ times, stuckAt: times.length })
        else reject(new Error(`the timing process failed: ${stderr || error.message}`))
      },
    )
    child.stdin?.end(JSON.stringify({ module: new URL('../src/server/ai-privacy.ts', import.meta.url).href, call, pairs }))
  })
}

const HOSTILE: readonly (readonly [string, Pair])[] = [
  ['a row of commas', { address: 'a,,,,,,b', message: `a${','.repeat(60)}c` }],
  ['a long row of commas', { address: `a${','.repeat(500)}b`, message: `a${','.repeat(9_990)}c` }],
  ['a full stop, a comma and 2,000 spaces', { address: 'a., b', message: `a${' '.repeat(2_000)}c` }],
  ['a full stop, a comma and 9,990 spaces', { address: 'a., b', message: `a${' '.repeat(9_990)}c` }],
  ['512 separators', { address: ',. '.repeat(171).slice(0, 512), message: ',. '.repeat(3_334).slice(0, 10_000) }],
  ['one word again and again', { address: `${'a '.repeat(255)}b`, message: 'a '.repeat(5_000) }],
  ['one word and a comma again and again', { address: `${'a, '.repeat(170)}b`, message: 'a, '.repeat(3_333) }],
  ['many different parts of repeated words', { address: 'a a a 1,a a 1 a,a 1 a a,'.repeat(21), message: 'a a 1 '.repeat(1_666) }],
  ['Chinese characters without a break', { address: `${'路'.repeat(510)}1号`, message: '路'.repeat(10_000) }],
]

describe('S1: any address and any message end quickly', () => {
  it.each(HOSTILE)('maskAddress: %s', { timeout: 40_000 }, async (_name, pair) => {
    expect(pair.address.length).toBeLessThanOrEqual(512)
    expect(pair.message.length).toBeLessThanOrEqual(10_000)
    const { times, stuckAt } = await timed('maskAddress', [pair])
    expect(stuckAt, `still running after ${HARD_STOP_MS} ms`).toBeNull()
    expect(times).toHaveLength(1)
    expect(times[0]).toBeLessThan(LIMIT_MS)
  })

  it.each(HOSTILE.slice(0, 3))('maskPeople: %s', { timeout: 40_000 }, async (_name, pair) => {
    const { times, stuckAt } = await timed('maskPeople', [pair])
    expect(stuckAt, `still running after ${HARD_STOP_MS} ms`).toBeNull()
    expect(times[0]).toBeLessThan(LIMIT_MS)
  })

  it('maskAddress: 60 random pairs (seed 2296)', { timeout: 40_000 }, async () => {
    const random = seeded(2296)
    const pieces = ['a', 'b', '1', ' ', ' ', ',', '.', '，', '。', '、', '-', '\n', 'a,', 'a ', ', ', '., ', '路', '区']
    const pairs = Array.from({ length: 60 }, () => {
      const some = Array.from({ length: 2 + Math.floor(random.next() * 4) }, () => random.pick(pieces))
      return { address: random.text(some, 512), message: random.text(some, 10_000) }
    })
    const { times, stuckAt } = await timed('maskAddress', pairs)
    expect(stuckAt === null ? null : { stuckAt, address: pairs[stuckAt]?.address.slice(0, 80) }).toBeNull()
    expect(times).toHaveLength(pairs.length)
    expect(pairs.filter((_, i) => (times[i] ?? Number.POSITIVE_INFINITY) >= LIMIT_MS).map((pair) => pair.address.slice(0, 80))).toEqual([])
  })
})

// ---- S2 -----------------------------------------------------------------------------------------------------------------------

const PARTIES = [{ mark: '[[BUYER]]', name: 'Peter Weber', person: true }]
const CONTACTS = ['peter@weber.test', '089-1234-5678']
const LETTER = 'Hello, I am Peter Weber. Write to peter@weber.test or 089-1234-5678, IBAN DE89 3704 0044 0532 0130 00. Quote 500 pcs.'
const LETTER_MASKED = `Hello, I am [[BUYER]]. Write to ${MARK} or ${MARK}, IBAN ${MARK}. Quote 500 pcs.`
const forModel = (address: string | null) => maskPeople(LETTER, PARTIES, CONTACTS, address)
/** Pieces of the e-mail address, the telephone number and the IBAN that must not be left over. */
const CONTACT_PIECES = ['peter', 'weber.test', '1234', '5678', '3704', '0532']

describe('S2: an address never switches the other masking off', () => {
  it('masks contacts and names without an address (the measure for the rest)', () => {
    expect(forModel(null)).toBe(LETTER_MASKED)
  })

  it.each(['.', '...', '-', '@', ',', '+', '- -', '.,;', '\n', '，。', '[', ']', '[]', '()', '/', '*', '\\', '$&'])(
    'an address of %j alone masks nothing and changes nothing',
    (address) => {
      expect(forModel(address)).toBe(LETTER_MASKED)
      expect(maskAddress(LETTER, address)).toBe(LETTER)
    },
  )

  it('a part without a letter or a digit masks nothing, next to a real one', () => {
    expect(maskAddress('Quote 500 pcs. Ship to 12 Dock Road. -- @ Thanks.', '12 Dock Road, ----, @@@@, . . .')).toBe(
      `Quote 500 pcs. Ship to ${MARK}. -- @ Thanks.`,
    )
  })

  it('a long text does not grow', () => {
    const text = 'x'.repeat(10_000)
    for (const address of ['.', '-', '@', '...']) expect(maskAddress(`${text}.-@`, address)).toBe(`${text}.-@`)
  })

  it('200 random addresses without a letter or a digit (seed 22961)', () => {
    const random = seeded(22961)
    const signs = [...'.,;:-_@+*?^${}()|[]\\/#&!~\'" \n\t，。、；']
    for (let i = 0; i < 200; i++) {
      const address = random.text(signs, 12)
      expect(forModel(address), JSON.stringify(address)).toBe(LETTER_MASKED)
      expect(maskAddress(LETTER, address), JSON.stringify(address)).toBe(LETTER)
    }
  })

  it.each(['weber.test', 'peter@', 'test, 089', '1234-5678', '089 1234', 'DE89 3704', '0044 0532', 'Weber', 'write to peter', 'peter weber'])(
    'an address of %j leaves no piece of a contact',
    (address) => {
      const out = forModel(address)
      expect(CONTACT_PIECES.filter((piece) => out.toLowerCase().includes(piece))).toEqual([])
    },
  )

  it('300 random addresses made of pieces of the contacts leave none of them (seed 22962)', () => {
    const random = seeded(22962)
    const pieces = [
      'Peter',
      'Weber',
      'weber',
      'test',
      '089',
      '1234',
      '5678',
      'DE89',
      '3704',
      '0044',
      '0532',
      '0130',
      '00',
      'IBAN',
      'or',
      '.',
      '@',
      '-',
      ' ',
      ', ',
      '\n',
    ]
    for (let i = 0; i < 300; i++) {
      const address = Array.from({ length: 1 + Math.floor(random.next() * 6) }, () => random.pick(pieces)).join('')
      const out = forModel(address)
      expect(
        CONTACT_PIECES.filter((piece) => out.toLowerCase().includes(piece)),
        JSON.stringify(address),
      ).toEqual([])
    }
  })

  it.each(['P.O. Box 0800 1234 5678, 10115 Berlin', 'Lot 089-1234-9999 Dock Road, Tel. 030 4455 6677', 'Peter Weber, 200 300 4000 Harbour Road'])(
    'an address that holds numbers like a telephone number is still removed whole: %s',
    (address) => {
      const out = maskPeople(`Quote 500 pcs. Ship to ${address}. Many thanks`, PARTIES, CONTACTS, address)
      expect(out).toMatch(/^Quote 500 pcs\. Ship to /)
      expect(out).toMatch(/Many thanks$/)
      expect(address.match(/[\p{L}\p{N}]{2,}/gu)?.filter((word) => out.includes(word))).toEqual([])
    },
  )
})

// ---- S3 -----------------------------------------------------------------------------------------------------------------------

describe('S3: everyday words stay in the message', () => {
  it.each([
    ['Germany', 'Price for LED panel in Germany? Germany only'],
    ['LED', 'LED panels, LED strips and led drivers'],
    ['100', 'We want 100 pcs of 100 W'],
    ['a', 'I am a buyer at a mall, a big one'],
    ['德国', '请报价，发往德国，谢谢'],
    ['United States', 'Do you sell to the United States? United States plugs please'],
    ['Trinidad and Tobago', 'We import into Trinidad and Tobago every month'],
    ['United Arab Emirates', 'Our office is in the United Arab Emirates.'],
    ['12 Rose Ave, Springfield, United States', 'Do you sell to the United States? Springfield has a dealer'],
    ['5 Quay Road, LED, 100, Germany', 'We want 100 LED panels for Germany'],
    ['Vereinigte Staaten', 'Lieferung in die Vereinigte Staaten'],
  ])('%j alone takes nothing out', (address, message) => {
    expect(maskAddress(message, address)).toBe(message)
  })

  it('takes out other parts of several words, and leaves the country behind them', () => {
    expect(maskAddress('Freight to Los Angeles, then all over the United States', '12 Rose Ave, Los Angeles, United States')).toBe(
      `Freight to ${MARK}, then all over the United States`,
    )
    expect(maskAddress('Meet us in Haus C today', 'Industriestr. 14, Haus C, Germany')).toBe(`Meet us in ${MARK} today`)
  })
})

// ---- S4 -----------------------------------------------------------------------------------------------------------------------

/** [how it is written, the address in its column, the words in the message] */
const SPELLINGS: readonly (readonly [string, string, string])[] = [
  ['ss for ß', 'Musterstraße 5', 'Musterstrasse 5'],
  ['ß for ss', 'Musterstrasse 5', 'Musterstraße 5'],
  ['capitals with SS for ß', 'Musterstraße 5', 'MUSTERSTRASSE 5'],
  ['no umlaut', '80331 München', '80331 Munchen'],
  ['an umlaut the form lacks', '80331 Munchen', '80331 MÜNCHEN'],
  ['decomposed accents in the message', '5 Café Street'.normalize('NFC'), '5 Café Street'.normalize('NFD')],
  ['decomposed accents in the form', '5 Café Street'.normalize('NFD'), '5 Café Street'.normalize('NFC')],
  ['full width in the message', '12 Main Street', '１２　Ｍａｉｎ　Ｓｔｒｅｅｔ'],
  ['full width in the form', '１２ Ｍａｉｎ Ｓｔｒｅｅｔ', '12 main street'],
  ['the house number first', 'Hauptstr. 5', '5 Hauptstr'],
  ['the house number last', '12 Main Street', 'Main Street 12'],
  ['the postcode last', '10115 Berlin', 'Berlin 10115'],
  ['the postcode first', 'Berlin 10115', '10115 Berlin'],
  ['the postcode last, behind a comma', '10115 Berlin', 'Berlin, 10115'],
]
const ROAD = '科技园路12号'

describe('S4: the usual spellings of an address are recognised', () => {
  it.each(SPELLINGS)('%s', (_name, address, written) => {
    expect(maskAddress(`Quote 500 pcs to ${written} please`, address)).toBe(`Quote 500 pcs to ${MARK} please`)
  })

  it('in one line of a longer address', () => {
    const out = maskAddress('Ship to MUSTERSTRASSE 5, Munchen 80331, thanks', 'Haus C\nMusterstraße 5\n80331 München\nGermany')
    expect(out).toMatch(/^Ship to \[removed\]/)
    expect(out).toMatch(/, thanks$/)
    expect(out).not.toMatch(/muster|munchen|80331/i)
  })

  it('keeps the text around it letter for letter, also where folding changes its length', () => {
    const before = 'Größe ßßß, İİİ ﬁﬁﬁ, ＡＢＣ e\u0301e\u0301, 😀 to '
    expect(maskAddress(`${before}12 Main Street, Grüße aus İzmir`, '12 Main Street')).toBe(`${before}${MARK}, Grüße aus İzmir`)
  })

  it('does not join words that stand apart, nor a part of a longer number', () => {
    for (const [address, message] of [
      ['Hauptstr. 5', 'We have 5 shops; the one in Hauptstr is closed'],
      ['Unit 5', 'Use Unit 50 or 50 Unit racks'],
    ] as const)
      expect(maskAddress(message, address)).toBe(message)
  })

  it.each([
    [`广东省深圳市南山区${ROAD}`, ROAD],
    [`广东省深圳市南山区${ROAD}`, '科技园路 12 号'],
    [`广东省深圳市南山区${ROAD}`, '科 技 园 路 12 号'],
    ['广东省 深圳市 南山区 科技园路 12 号', ROAD],
    [`深圳市南山区${ROAD}`, `深圳市 南山区 科技园路 12 号`],
    [`深圳市南山区${ROAD}`, '科技园路１２号'],
    [ROAD, '科技园路 12 号'],
  ])('Chinese: %s written as %s', (address, written) => {
    expect(maskAddress(`报价500件，请寄到${written}，谢谢`, address)).toBe(`报价500件，请寄到${MARK}，谢谢`)
  })
})

// ---- K7 -----------------------------------------------------------------------------------------------------------------------

describe('K7: a road behind a Chinese city, in its own right', () => {
  it.each([
    ['上海市 Nanjing Road 100', 'ship to Nanjing Road 100', `ship to ${MARK}`],
    ['上海市 Nanjing Road 100', 'ship to NANJING ROAD, 100 please', `ship to ${MARK} please`],
    ['上海市Nanjing Road 100', 'ship to Nanjing Road 100', `ship to ${MARK}`],
    ['中国上海市黄浦区 Nanjing Road 100', 'ship to Nanjing Road 100', `ship to ${MARK}`],
    ['上海市 Nanjing Road 100, 200001', 'ship to Nanjing Road 100 today', `ship to ${MARK} today`],
    ['深圳市 Keji 12', 'to Keji 12.', `to ${MARK}.`],
    ['上海市 Nanjing Road 100', '送到上海市 Nanjing Road 100', `送到${MARK}`],
    ['深圳市南山区科技园路12号', '送到科技园路12号', `送到${MARK}`],
  ])('address %s, message %s', (address, message, expected) => {
    expect(maskAddress(message, address)).toBe(expected)
    expect(maskPeople(message, [], [], address)).toBe(expected)
  })

  it.each([
    // one word, no house number, or too few Han characters: the text says nothing about where somebody lives
    ['上海市 Nanjing Road 100', 'Road 5, Nanjing, 上海市'],
    ['上海市 Nanjing Road', 'the Nanjing Road shop'],
    ['上海市 100', '100 pcs'],
    ['北京市朝阳5', '朝阳5'],
  ])('address %s leaves %s readable', (address, message) => {
    expect(maskAddress(message, address)).toBe(message)
  })
})
