// FU-FRZ-06-SEEDS 独立验收测试 · A 节（J2-03，由非实现方编写，实现方不得修改）。
// 规格：docs/engineering/fu-frz-06-seeds-spec.md。
// A.1 resolveHmacKeyMaterial 在 staging/production 拒绝所有 local-…-seed 形式的公开种子；local 不变。
// A.2 新增 resolvePackageSigningKey(provided, localSeed, env)：local 退回种子，staging/production 失败关闭。
// A.3 新增 deriveSigningKey(master, purpose)：hmacSha256Hex(master, 'platform-subkey:' + purpose)，purpose 受正则约束。

import { randomBytes } from 'node:crypto'
import { AppError } from '@platform/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as guards from '../src/guards.ts'
import { hmacSha256Hex, resolveAppProfile, resolveHmacKeyMaterial } from '../src/guards.ts'

// 后两者在实现前不存在：以命名空间取用，缺失时用例逐条失败而不是整个文件加载失败
type ResolvePackageSigningKey = (provided: string | undefined, localSeed: string, env?: Readonly<Record<string, string | undefined>>) => string
type DeriveSigningKey = (master: string, purpose: string) => string

function resolvePackageSigningKey(provided: string | undefined, localSeed: string, env?: Readonly<Record<string, string | undefined>>): string {
  const fn = (guards as Record<string, unknown>).resolvePackageSigningKey as ResolvePackageSigningKey | undefined
  if (typeof fn !== 'function') throw new Error('guards.ts 未导出 resolvePackageSigningKey')
  return env === undefined ? fn(provided, localSeed) : fn(provided, localSeed, env)
}

function deriveSigningKey(master: string, purpose: string): string {
  const fn = (guards as Record<string, unknown>).deriveSigningKey as DeriveSigningKey | undefined
  if (typeof fn !== 'function') throw new Error('guards.ts 未导出 deriveSigningKey')
  return fn(master, purpose)
}

/** 各包原来的公开本地种子；拼接写法避免仓库出现类密钥字面量 */
const TRADE_SEED = ['local', 'trade', 'hmac', 'seed'].join('-')
const SITE_SEED = ['local', 'site', 'hmac', 'seed'].join('-')
const CHANNEL_SEED = ['local', 'channel', 'seed'].join('-')
const STORAGE_SEED = ['local', 'storage', 'signing', 'seed'].join('-')
const DEV_SEED = ['local', 'dev', 'hmac', 'seed'].join('-')
const ALL_PUBLIC_SEEDS = [TRADE_SEED, SITE_SEED, CHANNEL_SEED, STORAGE_SEED, DEV_SEED] as const

const strongSecret = (): string => randomBytes(24).toString('hex')

function catchSync(action: () => unknown): unknown {
  try {
    action()
  } catch (err) {
    return err
  }
  return undefined
}

function expectCode(action: () => unknown, code: AppError['code']): void {
  const err = catchSync(action)
  expect(err, `应抛 AppError(${code})`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
}

const ENV_KEYS = ['APP_PROFILE', 'NODE_ENV', 'PLATFORM_SIGNING_SECRET', 'ADAPTER_MODE'] as const
let envSnap: Record<string, string | undefined> = {}
beforeEach(() => {
  envSnap = {}
  for (const k of ENV_KEYS) envSnap[k] = Object.hasOwn(process.env, k) ? process.env[k] : undefined
})
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (envSnap[k] === undefined) delete process.env[k]
    else process.env[k] = envSnap[k]
  }
})

describe('A.1 resolveHmacKeyMaterial 拒绝所有 local-…-seed 公开种子（staging/production）', () => {
  for (const profile of ['staging', 'production'] as const) {
    for (const seed of ALL_PUBLIC_SEEDS) {
      it(`${profile} 拒绝 ${seed}（precondition_failed）`, () => {
        expectCode(() => resolveHmacKeyMaterial(profile, seed), 'precondition_failed')
      })
    }

    it(`${profile} 拒绝大小写与首尾空白变体`, () => {
      const variants = [
        TRADE_SEED.toUpperCase(),
        `  ${SITE_SEED}  `,
        `\t${CHANNEL_SEED}\n`,
        ['Local', 'Storage', 'Signing', 'Seed'].join('-'),
        ` ${['local', 'Trade', 'Hmac', 'SEED'].join('-')} `,
        ['local', 'any', 'other', 'seed'].join('-'),
        ['LOCAL', 'SEED'].join('-'),
      ]
      for (const v of variants) {
        expectCode(() => resolveHmacKeyMaterial(profile, v), 'precondition_failed')
      }
    })

    it(`${profile} 仍拒绝缺失与短于 16 字符的密钥，接受 16 字符以上的普通密钥`, () => {
      expectCode(() => resolveHmacKeyMaterial(profile, undefined), 'precondition_failed')
      expectCode(() => resolveHmacKeyMaterial(profile, '   '), 'precondition_failed')
      expectCode(() => resolveHmacKeyMaterial(profile, '0123456789abcde'), 'precondition_failed')
      expect(resolveHmacKeyMaterial(profile, '0123456789abcdef')).toBe('0123456789abcdef')
      const s = strongSecret()
      expect(resolveHmacKeyMaterial(profile, s)).toBe(s)
    })
  }

  it('local 行为不变：公开种子原样返回，缺失时退回开发种子', () => {
    for (const seed of ALL_PUBLIC_SEEDS) {
      expect(resolveHmacKeyMaterial('local', seed)).toBe(seed)
    }
    expect(resolveHmacKeyMaterial('local', 'short')).toBe('short')
    expect(resolveHmacKeyMaterial('local', undefined)).toBe(DEV_SEED)
    expect(resolveHmacKeyMaterial('local', '  ')).toBe(DEV_SEED)
  })
})

describe('A.2 resolvePackageSigningKey 按档位取签名键', () => {
  const LOCAL_ENV = { NODE_ENV: 'test' } as const

  it('local（未设 APP_PROFILE）：无 provided 返回 localSeed，空白也视为无', () => {
    expect(resolvePackageSigningKey(undefined, TRADE_SEED, LOCAL_ENV)).toBe(TRADE_SEED)
    expect(resolvePackageSigningKey('', SITE_SEED, LOCAL_ENV)).toBe(SITE_SEED)
    expect(resolvePackageSigningKey('   ', CHANNEL_SEED, LOCAL_ENV)).toBe(CHANNEL_SEED)
    expect(resolvePackageSigningKey(undefined, STORAGE_SEED, { APP_PROFILE: 'local' })).toBe(STORAGE_SEED)
  })

  it('local：有 provided 原样返回（短密钥也允许）', () => {
    const s = strongSecret()
    expect(resolvePackageSigningKey(s, TRADE_SEED, LOCAL_ENV)).toBe(s)
    expect(resolvePackageSigningKey('short', TRADE_SEED, LOCAL_ENV)).toBe('short')
    expect(resolvePackageSigningKey(s, TRADE_SEED, { APP_PROFILE: 'local' })).toBe(s)
  })

  for (const profile of ['staging', 'production'] as const) {
    const env = { APP_PROFILE: profile, NODE_ENV: 'production' }

    it(`${profile}：缺失或空白 provided 抛 precondition_failed（不退回 localSeed）`, () => {
      expectCode(() => resolvePackageSigningKey(undefined, TRADE_SEED, env), 'precondition_failed')
      expectCode(() => resolvePackageSigningKey('', SITE_SEED, env), 'precondition_failed')
      expectCode(() => resolvePackageSigningKey('  ', CHANNEL_SEED, env), 'precondition_failed')
    })

    it(`${profile}：传入任何公开种子（含变体）抛 precondition_failed`, () => {
      for (const seed of ALL_PUBLIC_SEEDS) {
        expectCode(() => resolvePackageSigningKey(seed, TRADE_SEED, env), 'precondition_failed')
      }
      expectCode(() => resolvePackageSigningKey(` ${STORAGE_SEED.toUpperCase()} `, STORAGE_SEED, env), 'precondition_failed')
    })

    it(`${profile}：短于 16 字符抛 precondition_failed，16 字符以上原样返回`, () => {
      expectCode(() => resolvePackageSigningKey('0123456789abcde', TRADE_SEED, env), 'precondition_failed')
      expect(resolvePackageSigningKey('0123456789abcdef', TRADE_SEED, env)).toBe('0123456789abcdef')
      const s = strongSecret()
      expect(resolvePackageSigningKey(s, CHANNEL_SEED, env)).toBe(s)
    })
  }

  it('未设 APP_PROFILE 且 NODE_ENV=production：抛 precondition_failed（即使传了合法密钥也不落到 local）', () => {
    expectCode(() => resolvePackageSigningKey(undefined, TRADE_SEED, { NODE_ENV: 'production' }), 'precondition_failed')
    expectCode(() => resolvePackageSigningKey(strongSecret(), TRADE_SEED, { NODE_ENV: 'production' }), 'precondition_failed')
    expectCode(() => resolvePackageSigningKey(undefined, TRADE_SEED, { APP_PROFILE: '  ', NODE_ENV: ' Production ' }), 'precondition_failed')
  })

  it('非法 APP_PROFILE 抛 invalid_input（与 resolveAppProfile 一致）', () => {
    expectCode(() => resolvePackageSigningKey(strongSecret(), TRADE_SEED, { APP_PROFILE: 'prod' }), 'invalid_input')
    expectCode(() => resolveAppProfile({ APP_PROFILE: 'prod' }), 'invalid_input')
  })

  it('不传 env 时默认读 process.env', () => {
    delete process.env.APP_PROFILE
    process.env.NODE_ENV = 'test'
    expect(resolvePackageSigningKey(undefined, TRADE_SEED)).toBe(TRADE_SEED)
    process.env.APP_PROFILE = 'staging'
    expectCode(() => resolvePackageSigningKey(undefined, TRADE_SEED), 'precondition_failed')
    expectCode(() => resolvePackageSigningKey(TRADE_SEED, TRADE_SEED), 'precondition_failed')
    const s = strongSecret()
    expect(resolvePackageSigningKey(s, TRADE_SEED)).toBe(s)
  })
})

describe('A.3 deriveSigningKey 子密钥派生', () => {
  it('输出等于 hmacSha256Hex(master, "platform-subkey:" + purpose)，为 64 位十六进制', () => {
    const master = strongSecret()
    for (const purpose of ['trade', 'site', 'channel', 'storage']) {
      const sub = deriveSigningKey(master, purpose)
      expect(sub).toBe(hmacSha256Hex(master, `platform-subkey:${purpose}`))
      expect(sub).toMatch(/^[a-f0-9]{64}$/)
    }
  })

  it('确定性：同一主密钥同一用途多次派生结果相同', () => {
    const master = strongSecret()
    const a = deriveSigningKey(master, 'trade')
    for (let i = 0; i < 5; i += 1) expect(deriveSigningKey(master, 'trade')).toBe(a)
  })

  it('同一主密钥不同用途得到互不相同的子密钥', () => {
    const master = strongSecret()
    const subs = ['trade', 'site', 'channel', 'storage'].map((p) => deriveSigningKey(master, p))
    expect(new Set(subs).size).toBe(4)
  })

  it('不同主密钥同一用途得到不同子密钥', () => {
    expect(deriveSigningKey(strongSecret(), 'site')).not.toBe(deriveSigningKey(strongSecret(), 'site'))
  })

  it('子密钥不等于主密钥，也不包含主密钥', () => {
    const master = strongSecret()
    const sub = deriveSigningKey(master, 'channel')
    expect(sub).not.toBe(master)
    expect(sub.includes(master)).toBe(false)
  })

  it('子密钥可通过 staging 的 resolvePackageSigningKey（长度足够、非公开种子）', () => {
    const sub = deriveSigningKey(strongSecret(), 'storage')
    expect(resolvePackageSigningKey(sub, STORAGE_SEED, { APP_PROFILE: 'staging' })).toBe(sub)
  })

  it('purpose 边界：2 字符与 40 字符合法', () => {
    const master = strongSecret()
    expect(deriveSigningKey(master, 'ab')).toMatch(/^[a-f0-9]{64}$/)
    expect(deriveSigningKey(master, `a${'b'.repeat(39)}`)).toMatch(/^[a-f0-9]{64}$/)
    expect(deriveSigningKey(master, 'trade-v2')).toMatch(/^[a-f0-9]{64}$/)
  })

  it('非法 purpose 抛 invalid_input', () => {
    const master = strongSecret()
    const bad = [
      '',
      'a',
      'Trade',
      'TRADE',
      '1trade',
      '-trade',
      'trade!',
      'trade:x',
      'trade_x',
      ' trade',
      'trade ',
      'trade.site',
      `a${'b'.repeat(40)}`,
      'trade\n',
    ]
    for (const purpose of bad) {
      expectCode(() => deriveSigningKey(master, purpose), 'invalid_input')
    }
  })
})
