// FU-FRZ-06-SEEDS 独立验收测试 · B 节 trade-payments（J2-03，由非实现方编写，实现方不得修改）。
// 规格：docs/engineering/fu-frz-06-seeds-spec.md。报价令牌（形式发票二维码、买家只读链接）的签名键改用
// resolvePackageSigningKey(signingSecret, 本地种子)：local 无密钥仍可用，staging 无密钥/公开种子/短密钥失败关闭。

import { createHmac, randomBytes } from 'node:crypto'
import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink, TenantContext } from '@platform/core'
import { AppError } from '@platform/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TradePaymentsService } from '../src/index.ts'
import { createTradePaymentsService } from '../src/index.ts'

const TRADE_SEED = ['local', 'trade', 'hmac', 'seed'].join('-')
const DEV_SEED = ['local', 'dev', 'hmac', 'seed'].join('-')
const HOURS_24_MS = 24 * 60 * 60 * 1000
const TENANT_A = '55555555-5555-4555-8555-555555555555'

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

function createService(signingSecret: string | undefined, nowRef: { ms: number }): TradePaymentsService {
  // 支付适配器显式用 local 档位创建，只让被测包自身的签名键受 process.env 档位影响
  const suite = createAdapterSuite({ profile: 'local', signingSecret: randomBytes(16).toString('hex') })
  const audit: AuditSink & { entries: AuditEntry[] } = {
    entries: [],
    async record(entry: AuditEntry) {
      this.entries.push(entry)
    },
  }
  return createTradePaymentsService({
    paymentAdapter: suite.payment,
    audit,
    ...(signingSecret !== undefined ? { signingSecret } : {}),
    now: () => new Date(nowRef.ms),
  })
}

function ownerCtx(): TenantContext {
  return {
    tenantId: TENANT_A,
    userId: 'user-owner-seeds',
    membershipId: 'mem-owner-seeds',
    role: 'OWNER',
    grants: [],
    trustLevel: 'T2',
    locale: 'zh-CN',
    timeZone: 'Asia/Kuala_Lumpur',
    requestId: 'req-fu-frz06-seeds',
    ip: '203.0.113.30',
    country: 'MY',
  }
}

/** 建立收款账户并发出一张报价，返回已签发的二维码令牌与买家只读令牌 */
async function sendQuote(service: TradePaymentsService, nowRef: { ms: number }) {
  const ctx = ownerCtx()
  let account = await service.proposePayoutAccount(ctx, {
    channel: 'BANK_BENEFICIARY',
    beneficiaryName: 'Seeds Test Trading Sdn Bhd',
    maskedAccountDisplay: 'HSBC-MY ****1234',
    stepUpVerified: true,
    ownerConsented: true,
  })
  if (account.status !== 'ACTIVE_LOCKED') {
    nowRef.ms += HOURS_24_MS + 1_000
    const activated = service.activateMaturedPayoutAccounts(ctx.tenantId).find((a) => a.id === account.id)
    expect(activated?.status).toBe('ACTIVE_LOCKED')
    account = activated as typeof account
  }
  const draft = await service.createQuoteDraft(ctx, {
    inquiryId: 'inq-seeds-001',
    currency: 'USD',
    incoterm: 'FOB',
    lines: [{ sku: 'SKU-SEED-1', description: 'Seed Widget', quantity: 2, unitPriceMinor: 5_000, sourceFactId: 'fact-seed-1' }],
    payoutAccountId: account.id,
    validUntilIso: new Date(nowRef.ms + 7 * HOURS_24_MS).toISOString(),
  })
  return service.approveAndSendQuote(ctx, draft.id)
}

/** 用指定密钥重签令牌载荷（模拟攻击者拿公开种子伪造） */
function resignWith(token: string, key: string): string {
  const encoded = token.split('.')[0] ?? ''
  return `${encoded}.${createHmac('sha256', key).update(encoded).digest('hex')}`
}

/** 创建服务或签发令牌任一步抛 precondition_failed 即视为失败关闭 */
async function expectFailClosed(signingSecret: string | undefined): Promise<void> {
  const nowRef = { ms: Date.parse('2026-12-03T08:00:00.000Z') }
  let caught: unknown
  try {
    const service = createService(signingSecret, nowRef)
    await sendQuote(service, nowRef)
  } catch (err) {
    caught = err
  }
  expect(caught, '应失败关闭并抛 AppError(precondition_failed)').toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe('precondition_failed')
}

describe('B trade-payments：local 档位行为不变', () => {
  it('未设 APP_PROFILE、NODE_ENV=test、不传 signingSecret：可创建并签发令牌，同一实例能验证', async () => {
    useLocal()
    const nowRef = { ms: Date.parse('2026-12-03T08:00:00.000Z') }
    const service = createService(undefined, nowRef)
    const sent = await sendQuote(service, nowRef)
    const verified = service.verifyInvoiceQrToken(sent.verificationQrToken)
    expect(verified.valid).toBe(true)
    expect(verified.beneficiaryName).toBe('Seeds Test Trading Sdn Bhd')
    expect(verified.quoteNumber).toBe(sent.quoteNumber)
  })

  it('local 无密钥时签名键仍是原来的本地种子（逐字一致）', async () => {
    useLocal()
    const nowRef = { ms: Date.parse('2026-12-03T08:00:00.000Z') }
    const service = createService(undefined, nowRef)
    const sent = await sendQuote(service, nowRef)
    expect(resignWith(sent.verificationQrToken, TRADE_SEED)).toBe(sent.verificationQrToken)
  })

  it('local 传短密钥仍可用（local 不做长度要求）', async () => {
    useLocal()
    const nowRef = { ms: Date.parse('2026-12-03T08:00:00.000Z') }
    const service = createService('short', nowRef)
    const sent = await sendQuote(service, nowRef)
    expect(service.verifyInvoiceQrToken(sent.verificationQrToken).valid).toBe(true)
  })
})

describe('B trade-payments：staging 档位失败关闭', () => {
  it('不传 signingSecret 抛 precondition_failed', async () => {
    useStaging()
    await expectFailClosed(undefined)
  })

  it('signingSecret 为空白抛 precondition_failed', async () => {
    useStaging()
    await expectFailClosed('   ')
  })

  it('signingSecret 为公开种子（本包种子、开发种子、大小写/空白变体）抛 precondition_failed', async () => {
    useStaging()
    for (const seed of [TRADE_SEED, DEV_SEED, ` ${TRADE_SEED.toUpperCase()} `, ['local', 'channel', 'seed'].join('-')]) {
      await expectFailClosed(seed)
    }
  })

  it('signingSecret 短于 16 字符抛 precondition_failed', async () => {
    useStaging()
    await expectFailClosed('0123456789abcde')
  })

  it('production 档位同样失败关闭', async () => {
    process.env.APP_PROFILE = 'production'
    await expectFailClosed(undefined)
    await expectFailClosed(TRADE_SEED)
  })

  it('未设 APP_PROFILE 且 NODE_ENV=production 不落到 local 种子', async () => {
    delete process.env.APP_PROFILE
    process.env.NODE_ENV = 'production'
    await expectFailClosed(undefined)
  })
})

describe('B trade-payments：staging 档位合法密钥可用', () => {
  it('16 字符以上密钥：签发的令牌能被同一实例验证；用公开种子重签的伪造令牌被拒', async () => {
    useStaging()
    const nowRef = { ms: Date.parse('2026-12-03T08:00:00.000Z') }
    const service = createService(randomBytes(24).toString('hex'), nowRef)
    const sent = await sendQuote(service, nowRef)
    expect(service.verifyInvoiceQrToken(sent.verificationQrToken).valid).toBe(true)
    expect(service.verifyInvoiceQrToken(resignWith(sent.verificationQrToken, TRADE_SEED))).toEqual({ valid: false })
    expect(service.verifyInvoiceQrToken(resignWith(sent.verificationQrToken, DEV_SEED))).toEqual({ valid: false })
  })

  it('恰好 16 字符的密钥可用', async () => {
    useStaging()
    const nowRef = { ms: Date.parse('2026-12-03T08:00:00.000Z') }
    const service = createService('0123456789abcdef', nowRef)
    const sent = await sendQuote(service, nowRef)
    expect(service.verifyInvoiceQrToken(sent.verificationQrToken).valid).toBe(true)
  })
})
