// #2296, review round 2 (K2, K4): the time to take an address and the contact details out grows with the length of address and message, for any address the form
// takes (512 characters) and any message (10,000). Each set runs in a process of its own that is stopped when it takes too long. Counted is
// the processor time of that process, the best of several runs, so a busy machine does not change the result; and besides a generous cap,
// twice the input may not take three times as long.
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

interface Pair {
  readonly name: string
  readonly address: string
  readonly message: string
}
interface Timed {
  readonly name: string
  /** ms of processor time for half of address and message, and for the whole */
  readonly half: number
  readonly full: number
}

const CAP_MS = 600
/** Below this a run is too short for its growth to say anything. */
const FLOOR_MS = 40
const GROWTH = 3
/** maskAddress; maskPeople with nothing but the message; maskPeople with address, contacts and names. */
type Call = 'address' | 'message' | 'everything'
/** A single run this slow ends the set: it has failed, and the rest would only cost time. */
const GIVE_UP_MS = 1_500
const HARD_STOP_MS = 60_000
const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const SCRIPT = `
import { readFileSync, writeSync } from 'node:fs'
const { code, pairs, call } = JSON.parse(readFileSync(0, 'utf8'))
const loaded = await import(code)
const { maskAddress, maskPeople } = loaded.default ?? loaded
const parties = [{ mark: '[[BUYER]]', name: 'Peter Weber', person: true }, { mark: '[[COMPANY]]', name: 'Weber Licht GmbH' }]
const run = {
  address: (message, address) => maskAddress(message, address),
  message: (message) => maskPeople(message, [], [], null),
  everything: (message, address) => maskPeople(message, parties, ['peter@weber.com', '+49 151 2345678'], address),
}[call]
const time = (run) => {
  let best = Infinity
  let spent = 0
  for (let i = 0; i < 7 && spent < 400; i++) {
    const from = process.cpuUsage()
    run()
    const { user, system } = process.cpuUsage(from)
    best = Math.min(best, (user + system) / 1000)
    spent += (user + system) / 1000
  }
  return best
}
for (let i = 0; i < 20; i++) run('Ship to 12 Main Street 市 1, a@b.test', '12 Main Street, 市1')
for (const { name, address, message } of pairs) {
  // half as long and of the same shape: what ends the text ends the half too
  const cut = (text) => text.slice(0, Math.ceil(text.length / 2) - 1) + text.slice(-1)
  const half = time(() => run(cut(message), cut(address)))
  const full = half > ${GIVE_UP_MS} ? half : time(() => run(message, address))
  writeSync(1, JSON.stringify({ name, half, full }) + '\\n')
  if (full > ${GIVE_UP_MS}) break
}
`

function timed(pairs: readonly Pair[], call: Call = 'address'): Promise<Timed[]> {
  for (const { name, address, message } of pairs) if (address.length > 512 || message.length > 10_000) throw new Error(`${name} is longer than the form takes`)
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', SCRIPT],
      {
        cwd: ROOT,
        env: { ...process.env, TSX_TSCONFIG_PATH: `${ROOT}apps/admin/tsconfig.json` },
        timeout: HARD_STOP_MS,
        killSignal: 'SIGKILL',
        maxBuffer: 1e8,
      },
      (error, stdout, stderr) => {
        const done = stdout
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Timed)
        if (!error) resolve(done)
        else if (error.killed) resolve([...done, { name: `${pairs[done.length]?.name} (stopped)`, half: HARD_STOP_MS, full: HARD_STOP_MS }])
        else reject(new Error(`the timing process failed: ${stderr || error.message}`))
      },
    )
    const at = (path: string) => new URL(path, import.meta.url).href
    child.stdin?.end(JSON.stringify({ code: at('../src/server/ai-privacy.ts'), pairs, call }))
  })
}

const slow = (results: readonly Timed[]) =>
  results
    .filter(({ half, full }) => full >= CAP_MS || (full >= FLOOR_MS && full >= GROWTH * half))
    .map(({ name, half, full }) => `${name}: ${half.toFixed(0)} ms for half, ${full.toFixed(0)} ms for all`)

const fill = (piece: string, length: number) => piece.repeat(Math.ceil(length / piece.length)).slice(0, length)
const pair = (name: string, address: string, message: string): Pair => ({ name, address: fill(address, 512), message: fill(message, 10_000) })
/** The address ends in something the message does not have, so nothing is found early. */
const ending = (name: string, address: string, end: string, message: string): Pair => ({
  name,
  address: fill(address, 512 - end.length) + end,
  message: fill(message, 10_000),
})

const SPLITTING = [...'省市区區县縣镇鎮乡村路街道号']

/** A fixed-seed generator (mulberry32). */
function seeded(seed: number) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('K2: the address part, for every character an address is split at', { timeout: 90_000 }, () => {
  it.each(SPLITTING)('%s', async (sign) => {
    const pairs = [
      ending('alone, a number at the end', sign, '1', sign),
      ending('alone, the message has the number too', sign, '1', `${sign.repeat(600)}1`),
      pair('with a number each time', `${sign}1`, `${sign}1`),
      ending('with a number each time, another at the end', `${sign}1`, '2', `${sign}1`),
      pair('a number after every few', `${sign.repeat(5)}1`, sign),
      pair('with commas', `${sign.repeat(5)}1，`, `${sign.repeat(5)}，`),
      ending('behind another character', `中${sign}`, '1', `中${sign}`),
    ]
    const results = await timed(pairs)
    expect(slow(results)).toEqual([])
    expect(results).toHaveLength(pairs.length)
  })

  it('all of them mixed', async () => {
    const all = SPLITTING.join('')
    const pairs = [
      ending('in a row', all, '1', all),
      pair('in a row, with numbers', `${all}1`, `${all}1`),
      ending('in a row, spaced', SPLITTING.join(' '), '1', SPLITTING.join(' ')),
      pair('with commas', `${all}1,`, `${all}1 `),
      ending('two by two', '市区', '1', '市区市'),
    ]
    const results = await timed(pairs)
    expect(slow(results)).toEqual([])
    expect(results).toHaveLength(pairs.length)
  })
})

describe('K2: the address part, other pairs', { timeout: 90_000 }, () => {
  it('many short parts, repeated words, marks and wide characters', async () => {
    const numbers = Array.from({ length: 140 }, (_, i) => `${i % 12} ${Math.floor(i / 12)}`).join(',')
    const pairs = [
      pair('many different parts of two words', numbers, '1 2 '),
      pair('many parts, the same', 'a b,', 'a b '),
      pair('many parts of one letter more each', Array.from({ length: 30 }, (_, i) => 'a '.repeat(i + 1)).join(','), 'a '),
      ending('one word again and again', 'a ', 'b', 'a '),
      ending('a Han character without a break', '中', '文', '中'),
      pair('combining marks', 'a\u0301\u0301\u0301', 'a\u0301\u0301\u0301'),
      pair('one letter that folds to many', '\uFDFA', '\uFDFA'),
      pair('emoji', '😀', '😀'),
      pair('separators', ',. ', ' .,'),
    ]
    const results = await timed(pairs)
    expect(slow(results)).toEqual([])
    expect(results).toHaveLength(pairs.length)
  })

  it('40 random pairs (seed 22967)', async () => {
    const next = seeded(22_967)
    const pieces = [...SPLITTING, '中', '山', '1', '2', '12', 'a', 'b', ' ', ' ', ',', '，', '\n', '.', '-']
    const pairs = Array.from({ length: 40 }, (_, i) => {
      const some = Array.from({ length: 1 + Math.floor(next() * 5) }, () => pieces[Math.floor(next() * pieces.length)] as string)
      const run = (length: number) => {
        let text = ''
        while (text.length < length) text += some[Math.floor(next() * some.length)]
        return text.slice(0, length)
      }
      return { name: `${i}: ${JSON.stringify(some.join('|'))}`, address: `${run(511)}1`, message: run(10_000) }
    })
    const results = await timed(pairs)
    expect(slow(results)).toEqual([])
    expect(results).toHaveLength(pairs.length)
  })
})

/** Messages the e-mail rules, and the others, could read again and again from every place. */
const RUNS: readonly Pair[] = [
  ...['市', 'a', '1', '.', '%', '_', '+', '-', '@', 'é', '\u0301'].map((sign) => pair(`only ${sign}`, '市', sign)),
  ...['a@', '市@', 'a@b.', 'a@1.', '1@'].flatMap((head) =>
    ['市', 'a', '1', '.', '-', 'a.', '1.'].map((sign) => ({ name: `${head} and then ${sign}`, address: '市1', message: `${head}${fill(sign, 9_990)}` })),
  ),
  pair('@ after every letter', 'a', 'a@'),
  pair('an address without its end, again and again', 'a', 'a@b.1'),
  pair('dots and digits', '01.22', '01.22'),
  { name: 'a long word, then long space', address: 'a b', message: `${'a'.repeat(5_000)}${' '.repeat(4_999)}b` },
  { name: 'a long word, then long space and at', address: 'a b', message: `${'a'.repeat(3_300)}${' '.repeat(3_300)}at${' '.repeat(3_300)}(` },
  { name: 'a long word before (at', address: 'a b', message: `${'a'.repeat(5_000)}(${' '.repeat(4_990)}at` },
  { name: 'a spelled address, then a long word', address: 'a b', message: `a (at) ${'b'.repeat(9_990)}` },
  { name: 'a worded address, then a long word', address: 'a b', message: `a at ${'b'.repeat(9_990)}` },
  pair('words and space', 'a ', `a${' '.repeat(99)}`),
  pair('one space more each time', 'a', Array.from({ length: 140 }, (_, i) => `a${' '.repeat(i)}`).join('')),
  pair('at, at, at', 'at', 'at '),
  pair('(at) (at) (at)', 'at', 'a (at) '),
  pair('worded addresses in a chain', 'a at b dot ', 'a at b dot '),
  pair('worded, one dot again and again', 'a', 'b dot '),
  { name: 'worded, a long chain of dots', address: 'a', message: `a at b${fill(' dot c', 9_990)}` },
  pair('spelled, a long chain of dots', 'a', 'a (at) b (dot) '),
  pair('addresses that touch', 'a@b.cd', 'a@b.cd电话13800138000'),
  pair('addresses that touch through %', 'a@b.cd', 'a@b.cd%'),
  pair('digits and spaces', '1 ', '1 '),
  pair('labels', 'tel ', 'tel '),
  pair('letters and digits like an IBAN', 'AB12', 'AB12'),
  pair('plus signs', '+1 ', '+1 '),
  pair('a name again and again', 'Peter', 'Peter '),
  pair('half a name and space', 'Peter', `Peter${' '.repeat(200)}`),
]
const GROUPS = Array.from({ length: 8 }, (_, group) => RUNS.filter((_run, i) => i % 8 === group))

describe('K4: maskPeople as a whole', { timeout: 90_000 }, () => {
  for (const call of ['message', 'everything'] as const)
    it.each(GROUPS.map((group, i) => [i + 1, group] as const))(
      `${call === 'message' ? 'a message alone' : 'with address, contacts and names'}, set %i`,
      async (_i, group) => {
        const results = await timed(group, call)
        expect(slow(results)).toEqual([])
        expect(results).toHaveLength(group.length)
      },
    )
})
