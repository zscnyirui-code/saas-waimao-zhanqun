// FU-FRZ-06-SEEDS 独立验收测试 · B 节 site-engine（J2-03，由非实现方编写，实现方不得修改）。
// 规格：docs/engineering/fu-frz-06-seeds-spec.md。签名预览令牌的签名键改用
// resolvePackageSigningKey(signingSecret, 本地种子)：local 无密钥仍可用，staging 无密钥/公开种子/短密钥失败关闭。

import { createHmac, randomBytes } from 'node:crypto'
import { createAdapterSuite } from '@platform/adapters'
import { AppError } from '@platform/core'
import { CORE_BLOCKS, createRegistry } from '@platform/sitespec'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSiteEngine, type SiteEngine } from '../src/index.ts'

const SITE_SEED = ['local', 'site', 'hmac', 'seed'].join('-')
const DEV_SEED = ['local', 'dev', 'hmac', 'seed'].join('-')
const REGISTRY = createRegistry(CORE_BLOCKS)
const BASE_NOW_MS = Date.parse('2026-12-03T12:00:00.000Z')
const TENANT = 'tenant-seeds-preview'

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

function useLocal(): void {
  delete process.env.APP_PROFILE
  delete process.env.PLATFORM_SIGNING_SECRET
  process.env.NODE_ENV = 'test'
}
function useStaging(): void {
  process.env.APP_PROFILE = 'staging'
  delete process.env.PLATFORM_SIGNING_SECRET
}

function createEngine(signingSecret: string | undefined): SiteEngine {
  // 依赖的适配器显式用 local 档位创建，只让被测包自身的签名键受 process.env 档位影响
  const suite = createAdapterSuite({ profile: 'local', signingSecret: randomBytes(16).toString('hex') })
  return createSiteEngine({
    edgeKv: suite.edgeKv,
    storage: suite.storage,
    customDomain: suite.customDomain,
    blockRegistry: REGISTRY,
    platformSiteRootDomain: 'sites.neutral-host.test',
    adminControlPlaneDomain: 'admin.control-plane.test',
    ...(signingSecret !== undefined ? { signingSecret } : {}),
  })
}

/** 发布两个版本，返回子域名；draft 版本只能经预览令牌访问 */
async function publishDraftAndLive(engine: SiteEngine): Promise<string> {
  const subdomain = engine.allocatePlatformSubdomain(TENANT, 'seeds-preview')
  await engine.publishStaticRelease({
    tenantId: TENANT,
    releaseId: 'rel-draft',
    trustLevel: 'T1',
    servingState: 'NORMAL',
    files: { 'index.html': { content: '<!doctype html><html><body>Draft Seeds</body></html>', contentType: 'text/html; charset=utf-8' } },
  })
  await engine.publishStaticRelease({
    tenantId: TENANT,
    releaseId: 'rel-live',
    trustLevel: 'T1',
    servingState: 'NORMAL',
    files: { 'index.html': { content: '<!doctype html><html><body>Live Seeds</body></html>', contentType: 'text/html; charset=utf-8' } },
  })
  return subdomain
}

function sign(engine: SiteEngine): string {
  return engine.createSignedPreviewToken({ tenantId: TENANT, releaseId: 'rel-draft', expiresAtMs: BASE_NOW_MS + 60_000 })
}

function preview(engine: SiteEngine, subdomain: string, token: string) {
  return engine.handleStorefrontRequest({ method: 'GET', hostname: subdomain, pathname: '/', query: { preview: token } }, BASE_NOW_MS + 1_000)
}

/** 攻击者用指定密钥伪造同一载荷的预览令牌 */
function forgeWith(key: string): string {
  const encoded = Buffer.from(JSON.stringify({ t: TENANT, r: 'rel-draft', e: BASE_NOW_MS + 60_000 }), 'utf8').toString('base64url')
  return `${encoded}.${createHmac('sha256', key).update(encoded).digest('base64url')}`
}

/** 创建引擎或签发预览令牌任一步抛 precondition_failed 即视为失败关闭 */
function expectFailClosed(signingSecret: string | undefined): void {
  let caught: unknown
  try {
    sign(createEngine(signingSecret))
  } catch (err) {
    caught = err
  }
  expect(caught, '应失败关闭并抛 AppError(precondition_failed)').toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe('precondition_failed')
}

describe('B site-engine：local 档位行为不变', () => {
  it('未设 APP_PROFILE、不传 signingSecret：签出的预览令牌能被同一实例验证并访问草稿', async () => {
    useLocal()
    const engine = createEngine(undefined)
    const subdomain = await publishDraftAndLive(engine)
    const res = await preview(engine, subdomain, sign(engine))
    expect(res.status).toBe(200)
    expect(res.body).toContain('Draft Seeds')
  })

  it('local 无密钥时签名键仍是原来的本地种子（逐字一致）', () => {
    useLocal()
    expect(sign(createEngine(undefined))).toBe(forgeWith(SITE_SEED))
  })

  it('local 传短密钥仍可用', async () => {
    useLocal()
    const engine = createEngine('short')
    const subdomain = await publishDraftAndLive(engine)
    expect((await preview(engine, subdomain, sign(engine))).status).toBe(200)
  })
})

describe('B site-engine：staging 档位失败关闭', () => {
  it('不传 signingSecret 抛 precondition_failed', () => {
    useStaging()
    expectFailClosed(undefined)
  })

  it('signingSecret 为空白抛 precondition_failed', () => {
    useStaging()
    expectFailClosed('   ')
  })

  it('signingSecret 为公开种子（本包种子、开发种子、大小写/空白变体）抛 precondition_failed', () => {
    useStaging()
    for (const seed of [SITE_SEED, DEV_SEED, `\t${SITE_SEED.toUpperCase()}\n`, ['local', 'storage', 'signing', 'seed'].join('-')]) {
      expectFailClosed(seed)
    }
  })

  it('signingSecret 短于 16 字符抛 precondition_failed', () => {
    useStaging()
    expectFailClosed('0123456789abcde')
  })

  it('production 档位与未设档位但 NODE_ENV=production 同样失败关闭', () => {
    process.env.APP_PROFILE = 'production'
    expectFailClosed(undefined)
    expectFailClosed(SITE_SEED)
    delete process.env.APP_PROFILE
    process.env.NODE_ENV = 'production'
    expectFailClosed(undefined)
  })
})

describe('B site-engine：staging 档位合法密钥可用', () => {
  it('16 字符以上密钥：预览令牌可用；用公开种子伪造的令牌返回 403', async () => {
    useStaging()
    const engine = createEngine(randomBytes(24).toString('hex'))
    const subdomain = await publishDraftAndLive(engine)
    const ok = await preview(engine, subdomain, sign(engine))
    expect(ok.status).toBe(200)
    expect(ok.body).toContain('Draft Seeds')
    expect((await preview(engine, subdomain, forgeWith(SITE_SEED))).status).toBe(403)
    expect((await preview(engine, subdomain, forgeWith(DEV_SEED))).status).toBe(403)
  })

  it('恰好 16 字符的密钥可用', async () => {
    useStaging()
    const engine = createEngine('0123456789abcdef')
    const subdomain = await publishDraftAndLive(engine)
    expect((await preview(engine, subdomain, sign(engine))).status).toBe(200)
  })
})
