// FU-HMAC-CTRL-CHARS 独立验收测试 · 适配器守卫（由非实现方编写，实现方不得修改）。
// 规格：docs/engineering/fu-hmac-ctrl-chars-spec.md 第 1、2、4 条。
// HMAC 会给短密钥补零，`公开种子 + '\0'` 与公开种子等价；非 local 档位必须拒绝含控制字符、
// 零宽与方向控制字符、行分隔符、BOM 的签名密钥，local 档位行为逐字不变。
// 源码里不放真实控制字符，一律用 \u 转义；公开种子用 join 拼接，避免密钥扫描误报。

import { AppError } from '@platform/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveHmacKeyMaterial, resolvePackageSigningKey } from '../src/guards.ts'

const LOCAL_DEV_HMAC_SEED = ['local', 'dev', 'hmac', 'seed'].join('-')
const TRADE_SEED = ['local', 'trade', 'hmac', 'seed'].join('-')
const EDITOR_PREVIEW_DEFAULT = ['default', 'editor', 'preview', 'hmac', 'key'].join('-')

/** 合法长度（>=16）、仅含可打印 ASCII 的强密钥 */
const STRONG_A = ['Zq8vLm2R', 't5Wx9Kp3', 'Hn6Jc4Ty'].join('')
const STRONG_B = ['Pk3', 'Vn7Qs', 'Bw2', 'Xr9', 'Lm5Dg8'].join('')

/** 规格列出的禁用字符（每个区间取首、尾与典型值）；name 用于用例标题 */
const FORBIDDEN: ReadonlyArray<{ readonly name: string; readonly ch: string; readonly trimmable: boolean }> = [
  { name: 'U+0000 NUL', ch: '\u0000', trimmable: false },
  { name: 'U+0001 SOH', ch: '\u0001', trimmable: false },
  { name: 'U+0008 BS', ch: '\u0008', trimmable: false },
  { name: 'U+0009 TAB', ch: '\u0009', trimmable: true },
  { name: 'U+000A LF', ch: '\u000A', trimmable: true },
  { name: 'U+000D CR', ch: '\u000D', trimmable: true },
  { name: 'U+001B ESC', ch: '\u001B', trimmable: false },
  { name: 'U+001F US', ch: '\u001F', trimmable: false },
  { name: 'U+007F DEL', ch: '\u007F', trimmable: false },
  { name: 'U+0080 PAD', ch: '\u0080', trimmable: false },
  { name: 'U+0085 NEL', ch: '\u0085', trimmable: false },
  { name: 'U+009F APC', ch: '\u009F', trimmable: false },
  { name: 'U+200B ZWSP', ch: '\u200B', trimmable: false },
  { name: 'U+200C ZWNJ', ch: '\u200C', trimmable: false },
  { name: 'U+200D ZWJ', ch: '\u200D', trimmable: false },
  { name: 'U+200E LRM', ch: '\u200E', trimmable: false },
  { name: 'U+200F RLM', ch: '\u200F', trimmable: false },
  { name: 'U+2028 LS', ch: '\u2028', trimmable: true },
  { name: 'U+2029 PS', ch: '\u2029', trimmable: true },
  { name: 'U+202A LRE', ch: '\u202A', trimmable: false },
  { name: 'U+202C PDF', ch: '\u202C', trimmable: false },
  { name: 'U+202E RLO', ch: '\u202E', trimmable: false },
  { name: 'U+2060 WJ', ch: '\u2060', trimmable: false },
  { name: 'U+2062 INVISIBLE TIMES', ch: '\u2062', trimmable: false },
  { name: 'U+2064 INVISIBLE PLUS', ch: '\u2064', trimmable: false },
  { name: 'U+2066 LRI', ch: '\u2066', trimmable: false },
  { name: 'U+2068 FSI', ch: '\u2068', trimmable: false },
  { name: 'U+2069 PDI', ch: '\u2069', trimmable: false },
  { name: 'U+FEFF BOM', ch: '\uFEFF', trimmable: true },
]

type Position = 'start' | 'middle' | 'end'

function place(ch: string, pos: Position, base: string = STRONG_A): string {
  if (pos === 'start') return ch + base
  if (pos === 'end') return base + ch
  const mid = Math.floor(base.length / 2)
  return base.slice(0, mid) + ch + base.slice(mid)
}

/**
 * 规格按 trim 后判断：JS 的 trim 会去掉首尾的 TAB/LF/CR/LS/PS/BOM，
 * 这几种只在中间位置断言拒绝；其余字符首、中、尾都要拒绝。
 */
const CASES: ReadonlyArray<{ readonly label: string; readonly key: string }> = FORBIDDEN.flatMap((f) =>
  (f.trimmable ? (['middle'] as const) : (['start', 'middle', 'end'] as const)).map((pos) => ({
    label: `${f.name} @${pos}`,
    key: place(f.ch, pos),
  })),
)

function expectPreconditionFailed(fn: () => unknown): void {
  let caught: unknown
  try {
    fn()
  } catch (err) {
    caught = err
  }
  expect(caught, '应抛出 AppError(precondition_failed)，实际未抛错').toBeDefined()
  expect(caught).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe('precondition_failed')
}

const ENV_KEYS = ['APP_PROFILE', 'NODE_ENV', 'ADAPTER_MODE', 'PLATFORM_SIGNING_SECRET'] as const
let savedEnv: Record<string, string | undefined> = {}

beforeEach(() => {
  savedEnv = {}
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k]
})

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
})

describe('FU-HMAC-CTRL-CHARS · resolveHmacKeyMaterial 非 local 档位拒绝控制字符', () => {
  for (const profile of ['staging', 'production'] as const) {
    describe(`${profile} 档位`, () => {
      it.each(CASES)(`含 $label 的合法长度密钥被拒（precondition_failed）`, ({ key }) => {
        expect(key.trim().length).toBeGreaterThanOrEqual(16)
        expectPreconditionFailed(() => resolveHmacKeyMaterial(profile, key))
      })

      it('公开开发种子 + "\\u0000" 被拒（防 HMAC 补零等价绕过）', () => {
        expectPreconditionFailed(() => resolveHmacKeyMaterial(profile, `${LOCAL_DEV_HMAC_SEED}\u0000`))
      })

      it('其他 local-…-seed 公开种子 + "\\u0000" 同样被拒', () => {
        expectPreconditionFailed(() => resolveHmacKeyMaterial(profile, `${TRADE_SEED}\u0000`))
        expectPreconditionFailed(() => resolveHmacKeyMaterial(profile, `${TRADE_SEED}\u0000\u0000\u0000`))
      })

      it('编辑器公开默认键 + "\\u0000" 被拒', () => {
        expectPreconditionFailed(() => resolveHmacKeyMaterial(profile, `${EDITOR_PREVIEW_DEFAULT}\u0000`))
      })

      it('短密钥含控制字符也被拒（检查在长度检查之前，结果仍为 precondition_failed）', () => {
        expectPreconditionFailed(() => resolveHmacKeyMaterial(profile, 'abc\u0000'))
      })

      it('合法强密钥通过并原样返回', () => {
        expect(resolveHmacKeyMaterial(profile, STRONG_A)).toBe(STRONG_A)
        expect(resolveHmacKeyMaterial(profile, STRONG_B)).toBe(STRONG_B)
      })

      it('含可打印标点与非 ASCII 字母的合法密钥通过（只拒规格列出的字符）', () => {
        const punct = `${STRONG_A}!#%&*+-./:;=?@^_~`
        expect(resolveHmacKeyMaterial(profile, punct)).toBe(punct)
        const unicode = `${STRONG_A}é中文ß`
        expect(resolveHmacKeyMaterial(profile, unicode)).toBe(unicode)
      })

      it('既有行为不变：公开种子本身、弱密钥、缺省仍被拒', () => {
        expectPreconditionFailed(() => resolveHmacKeyMaterial(profile, LOCAL_DEV_HMAC_SEED))
        expectPreconditionFailed(() => resolveHmacKeyMaterial(profile, 'short-key'))
        expectPreconditionFailed(() => resolveHmacKeyMaterial(profile, undefined))
        expectPreconditionFailed(() => resolveHmacKeyMaterial(profile, '   '))
      })
    })
  }
})

describe('FU-HMAC-CTRL-CHARS · resolveHmacKeyMaterial local 档位逐字不变', () => {
  it.each(CASES)(`local 下含 $label 的密钥不抛且原样返回`, ({ key }) => {
    expect(resolveHmacKeyMaterial('local', key)).toBe(key)
  })

  it('local 下公开种子 + "\\u0000" 不抛且原样返回', () => {
    const k = `${LOCAL_DEV_HMAC_SEED}\u0000`
    expect(resolveHmacKeyMaterial('local', k)).toBe(k)
  })

  it('local 下缺省仍退回本地开发种子', () => {
    expect(resolveHmacKeyMaterial('local', undefined)).toBe(LOCAL_DEV_HMAC_SEED)
    expect(resolveHmacKeyMaterial('local')).toBe(LOCAL_DEV_HMAC_SEED)
  })
})

describe('FU-HMAC-CTRL-CHARS · resolvePackageSigningKey 非 local 档位同样拒绝', () => {
  for (const profile of ['staging', 'production'] as const) {
    const env = { APP_PROFILE: profile }

    it.each(CASES)(`${profile}：含 $label 的密钥被拒`, ({ key }) => {
      expectPreconditionFailed(() => resolvePackageSigningKey(key, TRADE_SEED, env))
    })

    it(`${profile}：公开开发种子 + "\\u0000" 与包本地种子 + "\\u0000" 被拒`, () => {
      expectPreconditionFailed(() => resolvePackageSigningKey(`${LOCAL_DEV_HMAC_SEED}\u0000`, TRADE_SEED, env))
      expectPreconditionFailed(() => resolvePackageSigningKey(`${TRADE_SEED}\u0000`, TRADE_SEED, env))
      expectPreconditionFailed(() => resolvePackageSigningKey(`${EDITOR_PREVIEW_DEFAULT}\u0000`, EDITOR_PREVIEW_DEFAULT, env))
    })

    it(`${profile}：合法强密钥原样返回`, () => {
      expect(resolvePackageSigningKey(STRONG_A, TRADE_SEED, env)).toBe(STRONG_A)
    })
  }

  it('默认读取 process.env：APP_PROFILE=staging 时公开种子 + "\\u0000" 被拒', () => {
    process.env.APP_PROFILE = 'staging'
    delete process.env.NODE_ENV
    expectPreconditionFailed(() => resolvePackageSigningKey(`${LOCAL_DEV_HMAC_SEED}\u0000`, TRADE_SEED))
  })

  it('local：含控制字符的密钥不抛且原样返回，缺省退回包本地种子', () => {
    const env = { APP_PROFILE: 'local' }
    for (const { key } of CASES) {
      expect(resolvePackageSigningKey(key, TRADE_SEED, env)).toBe(key)
    }
    const k = `${TRADE_SEED}\u0000`
    expect(resolvePackageSigningKey(k, TRADE_SEED, env)).toBe(k)
    expect(resolvePackageSigningKey(undefined, TRADE_SEED, env)).toBe(TRADE_SEED)
  })
})
