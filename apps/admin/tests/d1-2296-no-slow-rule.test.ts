// #2296, review round 3 (K5, K6, K8): no rule of the masking is slow for any message, name or contact the forms take. The texts are built, not
// remembered: every piece the rules know, and every two of them, repeated up to 10,000 characters; in front of them the worst ones a wider
// search found for each rule. A process of its own does the work and is stopped when it takes too long, so a hang fails and blocks nothing.
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

interface Case {
  /** the message is `before`, then `piece` again and again (and `rest`, for the second half), then `after` */
  readonly before?: string
  readonly piece: string
  readonly rest?: string
  readonly after?: string
  readonly name?: string
  readonly person?: boolean
  readonly contact?: string
}

const HARD_STOP_MS = 40_000
const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
// Short messages come first, so a rule that needs the cube of the length shows itself in a second. Counted is processor time, the best of
// several runs. Slow is: 40 ms for 600 characters, 150 ms for 2,400, 600 ms for 10,000, or 200 ms with twice the
// length taking three times as long.
const SCRIPT = `
import { readFileSync, writeSync } from 'node:fs'
const { code, cases } = JSON.parse(readFileSync(0, 'utf8'))
const loaded = await import(code)
const { maskPeople } = loaded.default ?? loaded
const fill = (piece, length) => piece.repeat(Math.ceil(length / piece.length)).slice(0, length)
const message = ({ before = '', piece, rest, after = '!' }, length) => {
  const room = length - before.length - after.length
  return before + (rest ? fill(piece, Math.floor(room / 2)) + fill(rest, Math.ceil(room / 2)) : fill(piece, room)) + after
}
const once = (one, length) => {
  const text = message(one, length)
  const parties = one.name === undefined ? [] : [{ mark: '[[BUYER]]', name: one.name, person: one.person }]
  const from = process.cpuUsage()
  maskPeople(text, parties, one.contact === undefined ? [] : [one.contact])
  const { user, system } = process.cpuUsage(from)
  return (user + system) / 1000
}
/** the best of a few runs; the first good one is enough */
const time = (one, length, enough) => {
  let best = Infinity
  for (let i = 0; i < 5 && best >= enough; i++) {
    best = Math.min(best, once(one, length))
    // far beyond it, another try changes nothing
    if (enough && best > 4 * enough) break
  }
  return best
}
const verdict = (one) => {
  for (const [length, limit] of [[600, 40], [2400, 150], [10000, 600]]) {
    if ((one.before ?? '').length > length / 2) continue
    const ms = time(one, length, limit)
    if (ms >= limit) return ms.toFixed(0) + ' ms for ' + length + ' characters'
  }
  const full = time(one, 10000, 200)
  if (full < 200) return null
  const half = time(one, 5000, 0)
  return full >= 3 * half ? half.toFixed(0) + ' ms for 5000 characters, ' + full.toFixed(0) + ' ms for 10000' : null
}
for (let i = 0; i < 30; i++) once({ piece: 'Tel 030 1234567, a@b.cd ', name: 'Peter Weber', person: true, contact: 'a@b.cd' }, 600)
let slow = 0
for (const one of cases) {
  const why = verdict(one)
  if (why) writeSync(1, JSON.stringify(one).slice(0, 160) + ': ' + why + '\\n')
  // enough to see which rule it is
  if (why && ++slow === 8) break
}
writeSync(1, 'done\\n')
`

function slowOnes(cases: readonly Case[]): Promise<string[]> {
  for (const { name = '', contact = '' } of cases) if (name.length > 300 || contact.length > 320) throw new Error('longer than the form takes')
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', SCRIPT],
      {
        cwd: ROOT,
        env: { ...process.env, TSX_TSCONFIG_PATH: `${ROOT}apps/admin/tsconfig.json` },
        timeout: HARD_STOP_MS,
        killSignal: 'SIGKILL',
      },
      (error, stdout, stderr) => {
        const lines = stdout.split('\n').filter(Boolean)
        if (error && !error.killed) reject(new Error(`the timing process failed: ${stderr || error.message}`))
        else resolve(lines.at(-1) === 'done' ? lines.slice(0, -1) : [...lines, `stopped after ${HARD_STOP_MS / 1000} s`])
      },
    )
    child.stdin?.end(JSON.stringify({ code: new URL('../src/server/ai-privacy.ts', import.meta.url).href, cases }))
  })
}

const SPACES = [' ', '\t', '\n', '\r', '\u00A0', '\u3000', '\u2028']
const LABELS = [
  ...[
    'account',
    'acct',
    'a/c',
    'konto',
    'kontonummer',
    'kto.',
    'blz',
    'bankleitzahl',
    'sort code',
    'routing',
    'vat',
    'ust-idnr.',
    'uid',
    'tax id',
    'tax number',
  ],
  ...[
    'Tel',
    'tel.',
    'telephone',
    'phone',
    'mobile',
    'cell phone',
    'fax',
    'handy',
    'telefon',
    'teléfono',
    'whats app',
    'we chat',
    'weixin',
    'skype',
    'telegram',
  ],
  ...['line id', '账号', '帳號', '账户', '帳戶', '税号', '稅號', '电话', '電話', '手机', '手機', '微信', 'SWIFT', 'BIC', 'SWIFT code'],
]

describe('K8: no rule is slow', { timeout: 60_000 }, () => {
  it('the worst texts of the wide search, by rule', async () => {
    const e = ['a', '市', '1', '.', 'a.', 'a@', 'a@b.', 'a (at) b (dot) ', 'a at b dot ', 'a at ', `a${' '.repeat(99)}`]
    const digits = ['1', '1 ', '1-', '01 ', '01.22', '0-1', '+1 ', '+1(', '(030) ', '00', '00 ', 'DE12', 'AB12 ', 'DE 1', 'ATU', '12.']
    const cases: Case[] = [
      // LABELLED: white space behind a label, once and again and again; a value that never gets its digit
      ...['电话', 'line id', 'Konto', 'Tel'].flatMap((before) => [' ', '\n\u2028', '\u3000\n'].map((piece) => ({ before, piece }))),
      { piece: 'Tel ', rest: ' ' },
      { piece: 'Tel ', rest: '\n' },
      { piece: '-kto.' },
      { piece: '+tel.' },
      { piece: 'tel(' },
      { piece: '电话a' },
      // BANK_CODE
      ...['SWIFT', 'SWIFT code', 'BIC:'].flatMap((before) => ['\u3000', '\u00A0 ', '\u2028\r'].map((piece) => ({ before, piece }))),
      // the e-mail rules, then IBAN, CARD, VAT_NUMBER and the telephone rules
      ...[...e, ...digits].flatMap((piece) => ['', 'a@', 'a at b', '+1', '0'].flatMap((before) => ['!', 'x', '1'].map((after) => ({ before, piece, after })))),
    ]
    expect(await slowOnes(cases)).toEqual([])
  })

  it('every piece the rules know, and every two of them', async () => {
    const pieces = [
      ...['a', '\u0301', '市', '1', ' ', '\n', '\u00A0', '\u3000', '.', ',', '-', '_', '+', '/', '(', ')', '[', ':', '#', '@'],
      ...['at', '(at)', 'dot', ' dot ', 'tel', 'kto.', '电话', 'line id', 'no.', 'SWIFT', 'DE12'],
    ]
    const cases = pieces.flatMap((piece, i) => [
      ...['', 'tel', 'a@b.', '+1'].map((before) => ({ before, piece })),
      // again and again, a+b is b+a
      ...pieces.slice(i + 1).map((other) => ({ piece: piece + other })),
      ...pieces.flatMap((other) => (other === piece ? [] : [{ before: 'tel 1', piece, rest: other }])),
    ])
    expect(cases.length).toBeGreaterThan(1_300)
    expect(await slowOnes(cases)).toEqual([])
  })

  it('K5: every label with white space, a sign or a word behind it', async () => {
    const cases = LABELS.flatMap((label) =>
      SPACES.flatMap((space) => [
        { before: label, piece: space, after: 'x' },
        { before: `${label}${space.repeat(300)}id${space.repeat(300)}:`, piece: space, after: 'x' },
        { before: `${label}${space.repeat(250)}no.`, piece: space, after: '#' },
      ]),
    )
    // a mix of all kinds, and the label again after every few
    const mixed = LABELS.flatMap((label) => [{ before: label, piece: SPACES.join(''), after: 'x' }, { piece: `${label}${' '.repeat(200)}` }])
    expect(await slowOnes([...mixed, ...cases])).toEqual([])
  })

  it('K6: names and contacts as long as the form takes', async () => {
    const fill = (piece: string, length: number) => piece.repeat(Math.ceil(length / piece.length)).slice(0, length)
    const names = [
      'a b --',
      'a b --a b ',
      'a -',
      '--a ',
      '-a',
      '-',
      '- ',
      '--',
      ' -',
      'a ',
      'aa ',
      'a-',
      'a. ',
      '.',
      ', ',
      '市',
      '市 ',
      '\u3000',
      '😀 ',
      'may ',
    ]
    const messages = ['-', ' ', '\u3000', '- ', ' -', 'a', 'a ', 'a-', 'a -', '--a ', 'a b --', '市', '.', '\n-']
    const cases = messages.flatMap((piece) => [
      ...names.flatMap((name) => [
        { piece, name: `${fill(name, 198)} b`, person: true },
        { piece, name: `${fill(name, 295)} GmbH` },
        { piece: `a${fill(piece, 99)}`, name: fill(name, 200).trim() || '-', person: true },
      ]),
      { piece, name: 'a b --a b', person: true },
      { piece, name: 'Peter -- Weber', person: true },
      { piece, contact: `${fill(piece, 318).trim()}b` },
      { piece, contact: `${fill('a-', 300)}@b.cd` },
    ])
    expect(await slowOnes(cases)).toEqual([])
  })
})
