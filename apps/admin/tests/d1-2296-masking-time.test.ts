// #2296, review round 2 (K2): the time to take an address out grows with the length of address and message, for any address the form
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
  /** ms of processor time: maskAddress for half of address and message, and for the whole */
  readonly half: number
  readonly full: number
  /** the contact rules alone, as main has them and as they are here; and maskPeople with the address */
  readonly main: number
  readonly here: number
  readonly people: number
}

const CAP_MS = 600
/** Below this a run is too short for its growth to say anything. */
const FLOOR_MS = 40
const GROWTH = 3
/** A single run this slow ends the set: it has failed, and the rest would only cost time. */
const GIVE_UP_MS = 1_500
const HARD_STOP_MS = 60_000
const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const SCRIPT = `
import { readFileSync, writeSync } from 'node:fs'
const { code, rules, pairs, contacts } = JSON.parse(readFileSync(0, 'utf8'))
const load = async (path) => { const m = await import(path); return m.default ?? m }
const [{ maskAddress, maskPeople }, { mainMask }] = [await load(code), await load(rules)]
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
for (let i = 0; i < 20; i++) { maskAddress('Ship to 12 Main Street 市 1', '12 Main Street, 市1'); maskPeople('Ship to a@b.test', [], [], 'x 1'); mainMask('Ship to a@b.test', []) }
for (const { name, address, message } of pairs) {
  // half as long and of the same shape: what ends the text ends the half too
  const cut = (text) => text.slice(0, Math.ceil(text.length / 2) - 1) + text.slice(-1)
  const half = time(() => maskAddress(cut(message), cut(address)))
  const full = half > ${GIVE_UP_MS} ? half : time(() => maskAddress(message, address))
  const skip = !contacts || full > ${GIVE_UP_MS}
  const main = skip ? 0 : time(() => mainMask(message, []))
  const here = skip ? 0 : time(() => maskPeople(message, [], [], null))
  const people = skip ? 0 : time(() => maskPeople(message, [], [], address))
  writeSync(1, JSON.stringify({ name, half, full, main, here, people }) + '\\n')
  if (full > ${GIVE_UP_MS}) break
}
`

function timed(pairs: readonly Pair[], contacts = false): Promise<Timed[]> {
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
        else if (error.killed)
          resolve([...done, { name: `${pairs[done.length]?.name} (stopped)`, half: HARD_STOP_MS, full: HARD_STOP_MS, main: 0, here: 0, people: 0 }])
        else reject(new Error(`the timing process failed: ${stderr || error.message}`))
      },
    )
    const at = (path: string) => new URL(path, import.meta.url).href
    child.stdin?.end(JSON.stringify({ code: at('../src/server/ai-privacy.ts'), rules: at('./d1-2296-main-masking-rules.ts'), pairs, contacts }))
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

describe('K2: the contact rules', { timeout: 90_000 }, () => {
  it('take no longer than on main, and an address adds no more than its own part', async () => {
    const pairs = [
      pair('one letter', '市', 'a'),
      ending('spaces', 'a ', 'b', `a${' '.repeat(999)}`),
      pair('digits', '1', '1'),
      pair('digits and spaces', '1 ', '1 '),
      pair('written-out e-mail addresses', 'a at b dot ', 'a at b dot '),
      pair('dots and digits', '01.22', '01.22'),
      pair('labels', 'tel ', 'tel '),
      pair('letters and digits like an IBAN', 'AB12', 'AB12'),
      pair('e-mail addresses that touch', 'a@b.cd', 'a@b.cd电话13800138000'),
      pair('plus signs', '+1 ', '+1 '),
    ]
    const results = await timed(pairs, true)
    expect(slow(results)).toEqual([])
    expect(results).toHaveLength(pairs.length)
    const worse = results
      .filter(({ main, here, people }) => here >= 2 * main + 60 || people >= 2 * main + 60 + CAP_MS)
      .map((r) => `${r.name}: main ${r.main.toFixed(0)} ms, here ${r.here.toFixed(0)} ms, with an address ${r.people.toFixed(0)} ms`)
    expect(worse).toEqual([])
  })
})
