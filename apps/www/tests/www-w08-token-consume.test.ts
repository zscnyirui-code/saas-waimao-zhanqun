// @vitest-environment happy-dom
// WWW-W08-TOKEN-CONSUME 独立验收测试（J2-03 测试先行 · UI-WW-01 / P0）：
// 覆盖：
// 1. 真实 HMAC-SHA256 签名令牌签发与验证（node:crypto createHmac + timingSafeEqual，零外部依赖）：
//    - 合法未过期令牌 GET 校验返回 valid（含动作类型、过期时间、目标摘要）且绝不消费 nonce（重复 GET 仍为 valid）；
//    - 伪造签名、篡改载荷或已过期令牌严格返回 expired / invalid_signature；
// 2. 真实 POST /api/quick-actions/consume（Cache-Control: no-store、严格 application/json 与同源校验、32KB 限制、防原型污染）：
//    - 首次 POST 消费合法签名令牌返回 200 与结构化执行回执（executed、动作回执编号、消费时间戳）；
//    - 同一令牌第二次 POST 严格返回 409 / already_used（一次性防重放）；
//    - 伪造签名或过期令牌 POST 返回 400 / 410 且不落消费状态；
// 3. 生产态硬守卫：NODE_ENV=production 时严格忽略 ?state= 覆盖参数，未配置签发密钥时 fail-closed；
// 4. ActionConfirmClient 接入真实 POST /api/quick-actions/consume：点击确认前零写请求、确认中防连点、
//    收到 already_used / expired 诚实切入失效态并给出登录后台处理入口；中英双语零混排、Tokens v2 零硬编码 hex、min-h-11。
import { createHmac } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'

const { localeState } = vi.hoisted(() => ({
  localeState: { current: 'zh-CN' as 'zh-CN' | 'en' },
}))

vi.mock('next-intl/server', () => ({
  getLocale: async () => localeState.current,
  getTranslations: async () => (key: string) => (key === 'common.skipToContent' ? (localeState.current === 'en' ? 'Skip to content' : '跳到正文') : key),
}))

vi.mock('@/components/language-switcher', () => ({
  LanguageSwitcher: () => h('span', { 'data-test-lang': 'true' }, 'LANG'),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const WWW_SRC = resolve(HERE, '../src')
const TEST_HMAC_SECRET = 'test-hmac-secret-w08-quick-action-key'
const SAME_ORIGIN = 'https://www.example.invalid'
const CONSUME_URL = `${SAME_ORIGIN}/api/quick-actions/consume`
const ADMIN_URL = 'https://admin.example.invalid'

type QuickActionTokenKind = 'POST_CANCEL' | 'POST_CONFIRM' | 'VIEW_INQUIRY' | 'APPROVE_SOCIAL_DRAFT' | 'ACKNOWLEDGE_ALERT'
type QuickActionVerifyFailureReason = 'missing_secret' | 'invalid_signature' | 'expired' | 'already_used'

interface SignedQuickActionPayload {
  readonly v: 1
  readonly nonce: string
  readonly tenantId: string
  readonly userId: string
  readonly actionKind: QuickActionTokenKind
  readonly targetId: string
  readonly expiresAtMs: number
}

interface QuickActionExecutionReceipt {
  readonly receiptId: string
  readonly actionKind: QuickActionTokenKind
  readonly targetId: string
  readonly targetSummary: string
  readonly consumedAtIso: string
}

interface QuickActionNonceStore {
  has(nonce: string): boolean
  get(nonce: string): QuickActionExecutionReceipt | undefined
  set(nonce: string, receipt: QuickActionExecutionReceipt): void
  clear(): void
}

interface QuickActionTokenOptions {
  readonly secret?: string
  readonly nowMs?: number
  readonly store?: QuickActionNonceStore
}

interface QuickActionTokenMod {
  QUICK_ACTION_TTL_MS: number
  SUPPORTED_QUICK_ACTION_KINDS: readonly QuickActionTokenKind[]
  createMemoryQuickActionNonceStore: () => QuickActionNonceStore
  resetQuickActionNonceStore: () => void
  issueQuickActionToken: (
    input: {
      readonly tenantId: string
      readonly userId: string
      readonly actionKind: QuickActionTokenKind
      readonly targetId: string
      readonly nonce?: string
      readonly nowMs?: number
      readonly ttlMs?: number
      readonly expiresAtMs?: number
    },
    options?: QuickActionTokenOptions,
  ) => {
    readonly token: string
    readonly payload: SignedQuickActionPayload
    readonly expiresAtMs: number
    readonly expiresAtIso: string
    readonly actionKind: QuickActionTokenKind
    readonly targetSummary: string
  }
  verifyQuickActionToken: (
    token: string,
    options?: QuickActionTokenOptions,
  ) =>
    | {
        readonly ok: true
        readonly state: 'valid'
        readonly actionKind: QuickActionTokenKind
        readonly targetId: string
        readonly targetSummary: string
        readonly tenantId: string
        readonly userId: string
        readonly nonce: string
        readonly expiresAtMs: number
        readonly expiresAtIso: string
      }
    | {
        readonly ok: false
        readonly state: 'expired'
        readonly reason: QuickActionVerifyFailureReason
      }
  consumeQuickActionToken: (
    token: string,
    options?: QuickActionTokenOptions,
  ) =>
    | {
        readonly ok: true
        readonly status: 'executed'
        readonly executed: true
        readonly receipt: QuickActionExecutionReceipt
        readonly receiptId: string
        readonly consumedAtIso: string
        readonly actionKind: QuickActionTokenKind
        readonly targetSummary: string
      }
    | {
        readonly ok: false
        readonly status: QuickActionVerifyFailureReason
        readonly code: QuickActionVerifyFailureReason
        readonly executed: false
      }
}

interface ActionLinkStateMod {
  inspectActionLinkState: (
    token: string,
    overrideState?: string,
    options?: {
      readonly secret?: string
      readonly nowMs?: number
      readonly nodeEnv?: string
      readonly store?: QuickActionNonceStore
    },
  ) => {
    readonly state: 'valid' | 'executed' | 'expired'
    readonly reason?: string
    readonly actionKind?: QuickActionTokenKind
    readonly targetSummary?: string
    readonly expiresAtMs?: number
    readonly expiresAtIso?: string
  }
  resolveActionLinkState: (
    token: string,
    overrideState?: string,
    options?: {
      readonly secret?: string
      readonly nowMs?: number
      readonly nodeEnv?: string
      readonly store?: QuickActionNonceStore
    },
  ) => 'valid' | 'executed' | 'expired'
}

interface ConsumeRouteMod {
  MAX_CONSUME_BODY_BYTES: number
  POST: (request: Request) => Promise<Response>
  GET?: (request: Request) => Promise<Response>
}

interface ConfirmClientMod {
  ActionConfirmClient: (props: {
    locale: string
    token: string
    adminUrl: string
    initialState?: 'valid' | 'executed' | 'expired'
    actionKind?: 'POST_CANCEL' | 'POST_CONFIRM'
    targetSummary?: string
    expiresAtIso?: string
  }) => ReactElement
}

interface ActionPageMod {
  default: (props: { params: Promise<{ token: string }>; searchParams?: Promise<{ state?: string; action?: string }> }) => Promise<ReactElement>
}

async function loadSrcModule<T>(relPath: string): Promise<T> {
  const abs = resolve(WWW_SRC, relPath)
  expect(existsSync(abs), `缺少目标源码文件 apps/www/src/${relPath}`).toBe(true)
  return (await import(/* @vite-ignore */ abs)) as T
}

function collectScopedSourceFiles(relDirsAndFiles: readonly string[]): string[] {
  const out: string[] = []
  for (const rel of relDirsAndFiles) {
    const abs = resolve(WWW_SRC, rel)
    if (!existsSync(abs)) continue
    if (rel.endsWith('.ts') || rel.endsWith('.tsx')) {
      out.push(abs)
      continue
    }
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const child = join(dir, entry.name)
        if (entry.isDirectory()) walk(child)
        else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) out.push(child)
      }
    }
    walk(abs)
  }
  return out.sort()
}

function buildJsonConsumeRequest(
  body: unknown,
  init?: {
    origin?: string | null
    contentType?: string | null
    secFetchSite?: string
    url?: string
    rawBody?: BodyInit
  },
): Request {
  const headers = new Headers()
  const origin = init?.origin === undefined ? SAME_ORIGIN : init.origin
  if (origin !== null) headers.set('Origin', origin)
  const contentType = init?.contentType === undefined ? 'application/json' : init.contentType
  if (contentType !== null) headers.set('Content-Type', contentType)
  if (init?.secFetchSite) headers.set('Sec-Fetch-Site', init.secFetchSite)

  return new Request(init?.url ?? CONSUME_URL, {
    method: 'POST',
    headers,
    body: init?.rawBody !== undefined ? init.rawBody : JSON.stringify(body),
  })
}

describe('WWW-W08-TOKEN-CONSUME · ① 真实 HMAC-SHA256 签名令牌签发、GET 只验不消费与篡改/过期拦截', () => {
  const prevSecret = process.env.QUICK_ACTION_HMAC_SECRET

  beforeEach(() => {
    process.env.QUICK_ACTION_HMAC_SECRET = TEST_HMAC_SECRET
  })

  afterEach(async () => {
    if (prevSecret === undefined) delete process.env.QUICK_ACTION_HMAC_SECRET
    else process.env.QUICK_ACTION_HMAC_SECRET = prevSecret
    if (existsSync(resolve(WWW_SRC, 'lib/quick-action-token.ts'))) {
      const mod = await loadSrcModule<QuickActionTokenMod>('lib/quick-action-token.ts')
      mod.resetQuickActionNonceStore()
    }
  })

  it('使用 node:crypto createHmac + timingSafeEqual 校验：合法令牌重复 GET 校验始终返回 valid 且绝不消费 nonce', async () => {
    const tokenSrc = readFileSync(resolve(WWW_SRC, 'lib/quick-action-token.ts'), 'utf8')
    expect(tokenSrc).toContain('node:crypto')
    expect(tokenSrc).toContain('createHmac')
    expect(tokenSrc).toContain('timingSafeEqual')

    const tokenMod = await loadSrcModule<QuickActionTokenMod>('lib/quick-action-token.ts')
    const stateMod = await loadSrcModule<ActionLinkStateMod>('app/action/[token]/action-link-state.ts')
    const store = tokenMod.createMemoryQuickActionNonceStore()
    const baseNowMs = Date.parse('2026-12-15T10:00:00.000Z')

    const issued = tokenMod.issueQuickActionToken(
      {
        tenantId: 'tenant-lighting-01',
        userId: 'user-owner-01',
        actionKind: 'POST_CANCEL',
        targetId: 'sched-post-20261215-01',
        nonce: 'nonce-get-idempotent-001',
        nowMs: baseNowMs,
      },
      { secret: TEST_HMAC_SECRET },
    )

    expect(issued.expiresAtMs).toBe(baseNowMs + 15 * 60 * 1000)
    expect(issued.token).toMatch(/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/)

    // 模拟邮件安全网关预取 + 用户多次刷新打开 GET 页面：连续 3 次只验不消费
    for (let attempt = 1; attempt <= 3; attempt++) {
      const verified = tokenMod.verifyQuickActionToken(issued.token, {
        secret: TEST_HMAC_SECRET,
        nowMs: baseNowMs + attempt * 1000,
        store,
      })
      expect(verified.ok).toBe(true)
      if (verified.ok) {
        expect(verified.state).toBe('valid')
        expect(verified.actionKind).toBe('POST_CANCEL')
        expect(verified.expiresAtMs).toBe(issued.expiresAtMs)
        expect(verified.expiresAtIso).toBe('2026-12-15T10:15:00.000Z')
        expect(verified.targetSummary).toContain('sched-post-20261215-01')
      }

      const inspected = stateMod.inspectActionLinkState(issued.token, undefined, {
        secret: TEST_HMAC_SECRET,
        nowMs: baseNowMs + attempt * 1000,
        store,
      })
      expect(inspected.state).toBe('valid')
      expect(inspected.actionKind).toBe('POST_CANCEL')
      expect(inspected.expiresAtIso).toBe('2026-12-15T10:15:00.000Z')
      expect(inspected.targetSummary).toContain('sched-post-20261215-01')
    }

    expect(store.has('nonce-get-idempotent-001')).toBe(false)
  })

  it('兼容 notifications-hub-impl.ts 的 v1 base64url.hex HMAC 载荷结构，且伪造签名、篡改载荷与超时过期严格返回 expired / invalid_signature', async () => {
    const tokenMod = await loadSrcModule<QuickActionTokenMod>('lib/quick-action-token.ts')
    const stateMod = await loadSrcModule<ActionLinkStateMod>('app/action/[token]/action-link-state.ts')
    const baseNowMs = Date.parse('2026-12-15T10:00:00.000Z')

    // 1) 按 notifications-hub-impl.ts L485-499 原生格式构造签名令牌
    const hubPayload: SignedQuickActionPayload = {
      v: 1,
      nonce: 'hub-nonce-compat-001',
      tenantId: 'tenant-appliance-02',
      userId: 'user-sales-02',
      actionKind: 'APPROVE_SOCIAL_DRAFT',
      targetId: 'draft-social-889',
      expiresAtMs: baseNowMs + 15 * 60 * 1000,
    }
    const payloadB64 = Buffer.from(JSON.stringify(hubPayload), 'utf8').toString('base64url')
    const sigHex = createHmac('sha256', TEST_HMAC_SECRET).update(payloadB64).digest('hex')
    const hubToken = `${payloadB64}.${sigHex}`

    const hubVerified = tokenMod.verifyQuickActionToken(hubToken, { secret: TEST_HMAC_SECRET, nowMs: baseNowMs + 30_000 })
    expect(hubVerified.ok).toBe(true)
    if (hubVerified.ok) {
      expect(hubVerified.actionKind).toBe('APPROVE_SOCIAL_DRAFT')
      expect(hubVerified.targetId).toBe('draft-social-889')
    }

    // 2) 伪造签名（翻转末位 hex）
    const flippedLast = sigHex.endsWith('a') ? 'b' : 'a'
    const forgedSigToken = `${payloadB64}.${sigHex.slice(0, -1)}${flippedLast}`
    const forgedRes = tokenMod.verifyQuickActionToken(forgedSigToken, { secret: TEST_HMAC_SECRET, nowMs: baseNowMs })
    expect(forgedRes).toEqual({ ok: false, state: 'expired', reason: 'invalid_signature' })
    expect(stateMod.resolveActionLinkState(forgedSigToken, undefined, { secret: TEST_HMAC_SECRET, nowMs: baseNowMs })).toBe('expired')

    // 3) 篡改载荷（延长过期时间或替换 targetId，但保留原签名）
    const tamperedB64 = Buffer.from(JSON.stringify({ ...hubPayload, targetId: 'draft-hijacked-999' }), 'utf8').toString('base64url')
    const tamperedPayloadToken = `${tamperedB64}.${sigHex}`
    const tamperedRes = tokenMod.verifyQuickActionToken(tamperedPayloadToken, { secret: TEST_HMAC_SECRET, nowMs: baseNowMs })
    expect(tamperedRes).toEqual({ ok: false, state: 'expired', reason: 'invalid_signature' })

    // 4) 用错误密钥签发的令牌
    const wrongKeySig = createHmac('sha256', 'test-other-wrong-hmac-secret-key').update(payloadB64).digest('hex')
    const wrongKeyRes = tokenMod.verifyQuickActionToken(`${payloadB64}.${wrongKeySig}`, { secret: TEST_HMAC_SECRET, nowMs: baseNowMs })
    expect(wrongKeyRes).toEqual({ ok: false, state: 'expired', reason: 'invalid_signature' })

    // 5) 超过 15 分钟有效期的合法签名令牌
    const expiredRes = tokenMod.verifyQuickActionToken(hubToken, {
      secret: TEST_HMAC_SECRET,
      nowMs: baseNowMs + 15 * 60 * 1000 + 1,
    })
    expect(expiredRes).toEqual({ ok: false, state: 'expired', reason: 'expired' })
    expect(
      stateMod.resolveActionLinkState(hubToken, undefined, {
        secret: TEST_HMAC_SECRET,
        nowMs: baseNowMs + 16 * 60 * 1000,
      }),
    ).toBe('expired')
  })
})

describe('WWW-W08-TOKEN-CONSUME · ② POST /api/quick-actions/consume 真实一次性消费、防重放与安全边界', () => {
  const prevSecret = process.env.QUICK_ACTION_HMAC_SECRET

  beforeEach(async () => {
    process.env.QUICK_ACTION_HMAC_SECRET = TEST_HMAC_SECRET
    if (existsSync(resolve(WWW_SRC, 'lib/quick-action-token.ts'))) {
      const mod = await loadSrcModule<QuickActionTokenMod>('lib/quick-action-token.ts')
      mod.resetQuickActionNonceStore()
    }
  })

  afterEach(async () => {
    if (prevSecret === undefined) delete process.env.QUICK_ACTION_HMAC_SECRET
    else process.env.QUICK_ACTION_HMAC_SECRET = prevSecret
    if (existsSync(resolve(WWW_SRC, 'lib/quick-action-token.ts'))) {
      const mod = await loadSrcModule<QuickActionTokenMod>('lib/quick-action-token.ts')
      mod.resetQuickActionNonceStore()
    }
  })

  it('首次 POST 返回 200 与结构化回执（executed、receiptId、consumedAtIso），第二次重放严格返回 409 / already_used', async () => {
    const tokenMod = await loadSrcModule<QuickActionTokenMod>('lib/quick-action-token.ts')
    const routeMod = await loadSrcModule<ConsumeRouteMod>('app/api/quick-actions/consume/route.ts')

    const issued = tokenMod.issueQuickActionToken(
      {
        tenantId: 'tenant-alpha',
        userId: 'user-owner-1',
        actionKind: 'POST_CANCEL',
        targetId: 'post-schedule-7788',
      },
      { secret: TEST_HMAC_SECRET },
    )

    // 首次消费：200 + executed: true + 结构化回执
    const firstRes = await routeMod.POST(
      buildJsonConsumeRequest({
        token: issued.token,
        confirm: true,
        idempotencyKey: 'idem-w08-001',
      }),
    )
    expect(firstRes.status).toBe(200)
    expect(firstRes.headers.get('cache-control')).toContain('no-store')
    expect(firstRes.headers.get('x-content-type-options')).toBe('nosniff')

    const firstBody = (await firstRes.json()) as {
      ok: boolean
      status: string
      executed: boolean
      receiptId: string
      consumedAtIso: string
      actionKind: string
      targetSummary: string
      receipt: QuickActionExecutionReceipt
    }
    expect(firstBody.ok).toBe(true)
    expect(firstBody.status).toBe('executed')
    expect(firstBody.executed).toBe(true)
    expect(firstBody.receiptId).toMatch(/^qar_[a-f0-9]{16}$/)
    expect(Number.isNaN(Date.parse(firstBody.consumedAtIso))).toBe(false)
    expect(firstBody.receipt.receiptId).toBe(firstBody.receiptId)
    expect(firstBody.receipt.consumedAtIso).toBe(firstBody.consumedAtIso)
    expect(firstBody.receipt.actionKind).toBe('POST_CANCEL')
    expect(firstBody.receipt.targetSummary).toContain('post-schedule-7788')

    // 同一令牌第二次 POST：严格返回 409 / already_used
    const replayRes = await routeMod.POST(
      buildJsonConsumeRequest({
        token: issued.token,
        confirm: true,
        idempotencyKey: 'idem-w08-002',
      }),
    )
    expect(replayRes.status).toBe(409)
    expect(replayRes.headers.get('cache-control')).toContain('no-store')
    const replayBody = (await replayRes.json()) as { ok: boolean; status: string; code: string; executed: boolean }
    expect(replayBody.ok).toBe(false)
    expect(replayBody.status).toBe('already_used')
    expect(replayBody.code).toBe('already_used')
    expect(replayBody.executed).toBe(false)

    // 消费后再次 GET 校验也必须报告已使用（expired / already_used）
    const afterConsumeVerify = tokenMod.verifyQuickActionToken(issued.token, { secret: TEST_HMAC_SECRET })
    expect(afterConsumeVerify).toEqual({ ok: false, state: 'expired', reason: 'already_used' })
  })

  it('伪造签名返回 400、过期令牌返回 410，且均不落消费状态', async () => {
    const tokenMod = await loadSrcModule<QuickActionTokenMod>('lib/quick-action-token.ts')
    const routeMod = await loadSrcModule<ConsumeRouteMod>('app/api/quick-actions/consume/route.ts')

    const validIssued = tokenMod.issueQuickActionToken(
      {
        tenantId: 'tenant-alpha',
        userId: 'user-owner-1',
        actionKind: 'POST_CONFIRM',
        targetId: 'post-schedule-9900',
        nonce: 'nonce-forged-attempt-never-burns',
      },
      { secret: TEST_HMAC_SECRET },
    )

    // 伪造签名尝试：返回 400 invalid_signature，且绝不消耗真实 nonce
    const badChar = validIssued.token.endsWith('0') ? '1' : '0'
    const forgedToken = `${validIssued.token.slice(0, -1)}${badChar}`
    const forgedRes = await routeMod.POST(buildJsonConsumeRequest({ token: forgedToken, confirm: true }))
    expect(forgedRes.status).toBe(400)
    expect(forgedRes.headers.get('cache-control')).toContain('no-store')
    const forgedBody = (await forgedRes.json()) as { ok: boolean; code: string; executed: boolean }
    expect(forgedBody).toMatchObject({ ok: false, code: 'invalid_signature', executed: false })

    // 真实未篡改令牌仍可正常首次消费（证明伪造请求未污染 nonce 状态）
    const genuineRes = await routeMod.POST(buildJsonConsumeRequest({ token: validIssued.token, confirm: true }))
    expect(genuineRes.status).toBe(200)

    // 已过期令牌：返回 410 expired 且不写入消费表
    const expiredIssued = tokenMod.issueQuickActionToken(
      {
        tenantId: 'tenant-alpha',
        userId: 'user-owner-1',
        actionKind: 'POST_CANCEL',
        targetId: 'post-expired-1122',
        nonce: 'nonce-expired-1122',
        expiresAtMs: Date.now() - 60_000,
      },
      { secret: TEST_HMAC_SECRET },
    )
    const expiredRes = await routeMod.POST(buildJsonConsumeRequest({ token: expiredIssued.token, confirm: true }))
    expect(expiredRes.status).toBe(410)
    expect(expiredRes.headers.get('cache-control')).toContain('no-store')
    const expiredBody = (await expiredRes.json()) as { ok: boolean; code: string; status: string; executed: boolean }
    expect(expiredBody).toMatchObject({ ok: false, status: 'expired', code: 'expired', executed: false })
  })

  it('严格执行同源校验、application/json 校验、32KB 载荷上限与防原型污染（被拒请求绝不消费令牌）', async () => {
    const tokenMod = await loadSrcModule<QuickActionTokenMod>('lib/quick-action-token.ts')
    const routeMod = await loadSrcModule<ConsumeRouteMod>('app/api/quick-actions/consume/route.ts')

    expect(routeMod.MAX_CONSUME_BODY_BYTES).toBe(32 * 1024)

    const issued = tokenMod.issueQuickActionToken(
      {
        tenantId: 'tenant-sec',
        userId: 'user-sec',
        actionKind: 'POST_CANCEL',
        targetId: 'post-sec-guard-01',
      },
      { secret: TEST_HMAC_SECRET },
    )

    // 1) 跨源 Origin / null Origin / Sec-Fetch-Site: cross-site -> 403
    const crossOriginRes = await routeMod.POST(buildJsonConsumeRequest({ token: issued.token, confirm: true }, { origin: 'https://attacker.example.invalid' }))
    expect(crossOriginRes.status).toBe(403)
    expect(crossOriginRes.headers.get('cache-control')).toContain('no-store')

    const nullOriginRes = await routeMod.POST(buildJsonConsumeRequest({ token: issued.token, confirm: true }, { origin: 'null' }))
    expect(nullOriginRes.status).toBe(403)

    const missingOriginRes = await routeMod.POST(buildJsonConsumeRequest({ token: issued.token, confirm: true }, { origin: null }))
    expect(missingOriginRes.status).toBe(403)

    const crossSiteFetchRes = await routeMod.POST(buildJsonConsumeRequest({ token: issued.token, confirm: true }, { secFetchSite: 'cross-site' }))
    expect(crossSiteFetchRes.status).toBe(403)

    // 2) 非 application/json -> 415
    const formContentTypeRes = await routeMod.POST(
      buildJsonConsumeRequest({ token: issued.token, confirm: true }, { contentType: 'application/x-www-form-urlencoded' }),
    )
    expect(formContentTypeRes.status).toBe(415)
    expect(formContentTypeRes.headers.get('cache-control')).toContain('no-store')

    // 3) 超过 32KB 请求体（无 Content-Length 的流式分块也必须被拦截） -> 413
    const oversizedPayload = JSON.stringify({
      token: issued.token,
      confirm: true,
      idempotencyKey: 'x'.repeat(33 * 1024),
    })
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const bytes = encoder.encode(oversizedPayload)
        controller.enqueue(bytes.subarray(0, 16 * 1024))
        controller.enqueue(bytes.subarray(16 * 1024))
        controller.close()
      },
    })
    const oversizedReq = new Request(CONSUME_URL, {
      method: 'POST',
      headers: {
        Origin: SAME_ORIGIN,
        'Content-Type': 'application/json',
      },
      body: stream,
      // @ts-expect-error Node fetch duplex option for ReadableStream body
      duplex: 'half',
    })
    const oversizedRes = await routeMod.POST(oversizedReq)
    expect(oversizedRes.status).toBe(413)
    expect(oversizedRes.headers.get('cache-control')).toContain('no-store')

    // 4) 原型污染载荷（__proto__ / constructor / prototype） -> 400 且 Object.prototype 零污染
    for (const maliciousRaw of [
      `{"token":${JSON.stringify(issued.token)},"confirm":true,"__proto__":{"pollutedW08":true}}`,
      `{"token":${JSON.stringify(issued.token)},"confirm":true,"constructor":{"prototype":{"pollutedW08":true}}}`,
      `{"token":${JSON.stringify(issued.token)},"confirm":true,"prototype":{"pollutedW08":true}}`,
    ]) {
      const protoRes = await routeMod.POST(buildJsonConsumeRequest(null, { rawBody: maliciousRaw }))
      expect(protoRes.status).toBe(400)
      expect(Object.hasOwn(Object.prototype, 'pollutedW08')).toBe(false)
    }

    // 5) 以上所有非法请求均未消费令牌，合法请求仍可 200 一次性核销
    const cleanRes = await routeMod.POST(buildJsonConsumeRequest({ token: issued.token, confirm: true }))
    expect(cleanRes.status).toBe(200)
  })
})

describe('WWW-W08-TOKEN-CONSUME · ③ 生产态硬守卫（NODE_ENV=production 忽略 ?state= 且缺失密钥 fail-closed）', () => {
  const prevSecret = process.env.QUICK_ACTION_HMAC_SECRET

  afterEach(() => {
    vi.unstubAllEnvs()
    if (prevSecret === undefined) delete process.env.QUICK_ACTION_HMAC_SECRET
    else process.env.QUICK_ACTION_HMAC_SECRET = prevSecret
  })

  it('NODE_ENV=production 时严格忽略 ?state=valid 与 ?state=executed 覆盖参数，禁止通过查询串伪造状态', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    process.env.QUICK_ACTION_HMAC_SECRET = TEST_HMAC_SECRET

    const tokenMod = await loadSrcModule<QuickActionTokenMod>('lib/quick-action-token.ts')
    const stateMod = await loadSrcModule<ActionLinkStateMod>('app/action/[token]/action-link-state.ts')
    const pageMod = await loadSrcModule<ActionPageMod>('app/action/[token]/page.tsx')

    // 1) 伪造令牌试图通过 ?state=valid 绕过签名验证 -> 生产态必须仍为 expired
    expect(stateMod.resolveActionLinkState('expired-sample-only', 'valid', { nodeEnv: 'production', secret: TEST_HMAC_SECRET })).toBe('expired')
    localeState.current = 'zh-CN'
    const forgedPageEl = await pageMod.default({
      params: Promise.resolve({ token: 'forged-unsigned-token' }),
      searchParams: Promise.resolve({ state: 'valid' }),
    })
    const forgedHtml = renderToStaticMarkup(forgedPageEl)
    expect(forgedHtml).toContain(zhCN.pages.actionConfirm.expiredHeading)
    expect(forgedHtml).not.toContain('type="submit"')

    // 2) 合法未消费签名令牌试图通过 ?state=executed 伪造执行回执 -> 生产态必须忽略 ?state=，保持待确认 valid 且不消费 nonce
    const validIssued = tokenMod.issueQuickActionToken(
      {
        tenantId: 'tenant-prod',
        userId: 'user-prod',
        actionKind: 'POST_CANCEL',
        targetId: 'post-prod-001',
      },
      { secret: TEST_HMAC_SECRET },
    )
    expect(stateMod.resolveActionLinkState(validIssued.token, 'executed', { nodeEnv: 'production', secret: TEST_HMAC_SECRET })).toBe('valid')

    const validPageEl = await pageMod.default({
      params: Promise.resolve({ token: encodeURIComponent(validIssued.token) }),
      searchParams: Promise.resolve({ state: 'executed' }),
    })
    const validHtml = renderToStaticMarkup(validPageEl)
    expect(validHtml).toContain(zhCN.pages.actionConfirm.title)
    expect(validHtml).toContain('type="submit"')
    expect(validHtml).not.toContain(zhCN.pages.actionConfirm.executedReceiptValue)
  })

  it('未配置 QUICK_ACTION_HMAC_SECRET 时，真实签名验证、生产态页面与消费接口全部 fail-closed', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    delete process.env.QUICK_ACTION_HMAC_SECRET

    const tokenMod = await loadSrcModule<QuickActionTokenMod>('lib/quick-action-token.ts')
    const stateMod = await loadSrcModule<ActionLinkStateMod>('app/action/[token]/action-link-state.ts')
    const routeMod = await loadSrcModule<ConsumeRouteMod>('app/api/quick-actions/consume/route.ts')
    const pageMod = await loadSrcModule<ActionPageMod>('app/action/[token]/page.tsx')

    const signedWithKnownKey = tokenMod.issueQuickActionToken(
      {
        tenantId: 'tenant-prod',
        userId: 'user-prod',
        actionKind: 'POST_CONFIRM',
        targetId: 'post-prod-002',
      },
      { secret: TEST_HMAC_SECRET },
    )

    // 无密钥时校验真实签名令牌必须 fail-closed
    expect(tokenMod.verifyQuickActionToken(signedWithKnownKey.token)).toEqual({
      ok: false,
      state: 'expired',
      reason: 'missing_secret',
    })
    expect(stateMod.resolveActionLinkState('sample-confirm-only', 'valid', { nodeEnv: 'production' })).toBe('expired')

    localeState.current = 'en'
    const pageEl = await pageMod.default({
      params: Promise.resolve({ token: signedWithKnownKey.token }),
      searchParams: Promise.resolve({ state: 'valid' }),
    })
    const html = renderToStaticMarkup(pageEl)
    expect(html).toContain(en.pages.actionConfirm.expiredHeading)
    expect(html).not.toContain('type="submit"')

    // 消费接口在缺失密钥时同样 fail-closed 拒绝执行
    const consumeRes = await routeMod.POST(buildJsonConsumeRequest({ token: signedWithKnownKey.token, confirm: true }))
    expect(consumeRes.status).toBe(503)
    expect(consumeRes.headers.get('cache-control')).toContain('no-store')
    const consumeBody = (await consumeRes.json()) as { ok: boolean; executed: boolean; code: string }
    expect(consumeBody).toMatchObject({ ok: false, executed: false, code: 'missing_secret' })
  })
})

describe('WWW-W08-TOKEN-CONSUME · ④ ActionConfirmClient 真实消费交互、防连点、失效降级与双语/Tokens v2 卫生', () => {
  const prevSecret = process.env.QUICK_ACTION_HMAC_SECRET
  let host: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    process.env.QUICK_ACTION_HMAC_SECRET = TEST_HMAC_SECRET
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    if (existsSync(resolve(WWW_SRC, 'lib/quick-action-token.ts'))) {
      const mod = await loadSrcModule<QuickActionTokenMod>('lib/quick-action-token.ts')
      mod.resetQuickActionNonceStore()
    }
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
    if (prevSecret === undefined) delete process.env.QUICK_ACTION_HMAC_SECRET
    else process.env.QUICK_ACTION_HMAC_SECRET = prevSecret
    if (existsSync(resolve(WWW_SRC, 'lib/quick-action-token.ts'))) {
      const mod = await loadSrcModule<QuickActionTokenMod>('lib/quick-action-token.ts')
      mod.resetQuickActionNonceStore()
    }
  })

  it.each(['zh-CN', 'en'] as const)(
    '%s：挂载零写请求，确认中防连点，首次确认展示真实回执编号与时间戳，重放（already_used）或过期诚实切入失效态并提供后台登录入口',
    async (locale) => {
      const tokenMod = await loadSrcModule<QuickActionTokenMod>('lib/quick-action-token.ts')
      const routeMod = await loadSrcModule<ConsumeRouteMod>('app/api/quick-actions/consume/route.ts')
      const clientMod = await loadSrcModule<ConfirmClientMod>('app/action/[token]/confirm-client.tsx')

      const issued = tokenMod.issueQuickActionToken(
        {
          tenantId: 'tenant-ui',
          userId: 'user-ui',
          actionKind: 'POST_CANCEL',
          targetId: 'sched-ui-post-42',
        },
        { secret: TEST_HMAC_SECRET },
      )

      let releaseFirstPost: (() => void) | null = null
      const gatePromise = new Promise<void>((res) => {
        releaseFirstPost = res
      })

      const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        await gatePromise
        const url = typeof input === 'string' ? (input.startsWith('http') ? input : `${SAME_ORIGIN}${input}`) : input.toString()
        const headers = new Headers(init?.headers)
        if (!headers.has('Origin')) headers.set('Origin', SAME_ORIGIN)
        const req = new Request(url, {
          method: init?.method ?? 'POST',
          headers,
          body: init?.body ?? null,
        })
        return routeMod.POST(req)
      })
      vi.stubGlobal('fetch', fetchSpy)

      // 1) 组件挂载后、点击确认前：零写请求
      await act(async () => {
        root.render(
          h(
            StrictMode,
            null,
            h(clientMod.ActionConfirmClient, {
              locale,
              token: issued.token,
              adminUrl: ADMIN_URL,
              actionKind: 'POST_CANCEL',
              targetSummary: issued.targetSummary,
              expiresAtIso: issued.expiresAtIso,
            }),
          ),
        )
      })
      expect(fetchSpy).toHaveBeenCalledTimes(0)

      const submitBtn = host.querySelector<HTMLButtonElement>('form[method="post"] button[type="submit"]')
      expect(submitBtn).not.toBeNull()
      expect(submitBtn?.className).toContain('min-h-11')
      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      // 2) 快速连续点击两次提交：确认中防连点（仅发出 1 次 POST 请求且按钮进入 disabled）
      await act(async () => {
        submitBtn?.click()
        submitBtn?.click()
      })
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(submitBtn?.disabled).toBe(true)

      const [, firstInit] = fetchSpy.mock.calls[0] ?? []
      const sentPayload = JSON.parse(String(firstInit?.body ?? '{}')) as {
        token: string
        confirm: boolean
        idempotencyKey: string
      }
      expect(sentPayload.token).toBe(issued.token)
      expect(sentPayload.confirm).toBe(true)
      expect(typeof sentPayload.idempotencyKey).toBe('string')
      expect(sentPayload.idempotencyKey.length).toBeGreaterThanOrEqual(8)

      // 放行首次 POST 响应：UI 切换为 executed 真实回执态
      await act(async () => {
        releaseFirstPost?.()
        await Promise.resolve()
      })
      await act(async () => {
        await Promise.resolve()
      })

      const copy = (locale === 'en' ? en : zhCN).pages.actionConfirm
      expect(host.querySelector('h1')?.textContent).toBe(copy.executedHeading)
      expect(host.textContent ?? '').toContain(copy.badgeExecuted)
      expect(host.textContent ?? '').toMatch(/qar_[a-f0-9]{16}/)
      expect(host.querySelector('button[type="submit"]')).toBeNull()
      const adminLinkAfterExec = host.querySelector<HTMLAnchorElement>(`a[href="${ADMIN_URL}/login"]`)
      expect(adminLinkAfterExec).not.toBeNull()
      expect(adminLinkAfterExec?.className).toContain('min-h-11')
      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      // 3) 模拟另一旧标签页持有同一令牌（挂载时 initialState='valid'）再次点击确认 -> 收到 409 already_used 诚实切入失效态
      await act(async () => {
        root.render(
          h(clientMod.ActionConfirmClient, {
            locale,
            token: issued.token,
            adminUrl: ADMIN_URL,
            initialState: 'valid',
            actionKind: 'POST_CANCEL',
          }),
        )
      })
      const secondSubmitBtn = host.querySelector<HTMLButtonElement>('form[method="post"] button[type="submit"]')
      expect(secondSubmitBtn).not.toBeNull()

      await act(async () => {
        secondSubmitBtn?.click()
        await Promise.resolve()
      })
      await act(async () => {
        await Promise.resolve()
      })

      expect(fetchSpy).toHaveBeenCalledTimes(2)
      expect(host.querySelector('h1')?.textContent).toBe(copy.expiredHeading)
      expect(host.textContent ?? '').toContain(copy.badgeExpired)
      expect(host.querySelector('button[type="submit"]')).toBeNull()
      expect(host.querySelector('[role="alert"]')).not.toBeNull()
      const adminLinkOnReplay = host.querySelector<HTMLAnchorElement>(`a[href="${ADMIN_URL}/login"]`)
      expect(adminLinkOnReplay).not.toBeNull()
      expect(adminLinkOnReplay?.textContent).toBe(copy.goAdmin)
      expect(adminLinkOnReplay?.className).toContain('min-h-11')
      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    },
  )

  it('独占路径源码卫生：Tokens v2 零硬编码 hex / rgb / hsl 色值，交互控件具备 min-h-11（>=44px）', () => {
    const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/g
    const FUNC_COLOR_RE = /\b(?:rgb|rgba|hsl|hsla)\s*\(/g

    const scopedFiles = collectScopedSourceFiles(['app/action', 'app/api/quick-actions', 'lib/quick-action-token.ts'])
    expect(scopedFiles.length).toBeGreaterThanOrEqual(5)

    for (const abs of scopedFiles) {
      const rel = relative(WWW_SRC, abs).replace(/\\/g, '/')
      const src = readFileSync(abs, 'utf8')
      expect(src.match(HEX_COLOR_RE) ?? [], `${rel} 禁止硬编码 hex 色值`).toEqual([])
      expect(src.match(FUNC_COLOR_RE) ?? [], `${rel} 禁止硬编码 rgb/hsl 颜色函数`).toEqual([])
    }
  })
})
