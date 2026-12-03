// FIX-FRZ-06-AMT 第三轮独立验收测试（J2-03，由非实现方编写）：经 storefront-worker 回调入口锁住复审发现 C1-R。
//
// 目标行为（只经 webhook 入口端到端断言，不绑实现细节）：
// 1. 对任何“适配器认为签名有效”的报文（含大写 hex、合法签名后多一位 hex 等适配器接受的变体），
//    只要 status 或 reportedStatus 任一为 SUCCEEDED（含 reportedStatus 为非法值 / 小写 / PROCESSING / FAILED 的组合），
//    且手续费 pspFeeMinor 不在 [0, amountMinor]，入口必须拒收：
//    不得 200 accepted:true；适配器会话保持 PENDING；无结算流水；同一报文重试同样拒收；
//    之后主动对账不补单（repairedCount 0），绝不按手续费 0 补记。
//    可接受的拒收形态：422 validation_failed、400 invalid_input、200 accepted:false；
//    若实现选择把这些签名变体收紧为无效签名，也可 403 forbidden（同样要求会话 PENDING、无流水）。
// 2. 被拒后，PSP 用新 eventId、规范签名、合法手续费（600）发报文：200 accepted:true、SUCCEEDED、
//    会话 SUCCEEDED、恰好 1 笔流水（gross 30000 / fee 600 / net 29400）；重放多次只记 1 笔；对账不多记。
// 3. 不变式：单 SUCCEEDED ⇔ 恰 1 笔流水；会话 SUCCEEDED ⇒ 单 SUCCEEDED。
// 4. 签名无效仍 403 forbidden，且不触动会话与流水。

import { fromMajor } from '@platform/core'
import { createPlatformBackendRuntime, type PlatformBackendRuntime } from '@platform/orchestration'
import { describe, expect, it } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const WEBHOOK_API_DOMAIN = 'api.platform.test'
const ADMIN_CONTROL_DOMAIN = 'admin.example.test'
const DAY_MS = 24 * 60 * 60 * 1000

function createWorkerHarness(initialIso = '2026-11-28T05:00:00.000Z') {
  const currentMs = Date.parse(initialIso)
  const runtime: PlatformBackendRuntime = createPlatformBackendRuntime({ now: () => new Date(currentMs) })
  const worker = createStorefrontWorker({
    runtime,
    webhookApiDomain: WEBHOOK_API_DOMAIN,
    adminControlPlaneDomain: ADMIN_CONTROL_DOMAIN,
    nowMs: () => currentMs,
  })
  return { runtime, worker, nowMs: () => currentMs }
}

type Harness = ReturnType<typeof createWorkerHarness>

/** 注册租户并升到 T2（可发起在线收款） */
async function setupT2Tenant(harness: Harness, slug: string) {
  const { runtime } = harness
  const userId = `u-${slug}`
  const otp = await runtime.tenancy.requestLoginOtp({ email: `owner@${slug}.test`, ip: '203.0.113.10' })
  const reg = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId,
    tenantName: `${slug} Co`,
    tenantSlug: slug,
    idempotencyKey: `test-reg-${slug}`,
    ip: '203.0.113.10',
  })
  let ownerCtx = runtime.tenancy.switchTenantContext({ userId, targetTenantId: reg.tenant.id, requestId: `test-req-${slug}` })
  await runtime.wallet.topup({
    tenantId: reg.tenant.id,
    amount: fromMajor('50.00', 'USD'),
    channel: 'AIRWALLEX',
    idempotencyKey: `test-topup-${slug}`,
  })
  runtime.tenancy.markFirstTopupCompleted(reg.tenant.id)
  const kybCase = await runtime.tenancy.submitKybCase(ownerCtx, {
    registrationCountry: 'MY',
    registrationNumber: `202601-${slug}`,
    legalName: `${slug} Sdn Bhd`,
    legalRepresentative: 'Tan Mei Ling',
    registeredAddress: '10 Jalan Sultan, Kuala Lumpur',
    operatingAddress: '10 Jalan Sultan, Kuala Lumpur',
    beneficialOwners: [{ name: 'Tan Mei Ling', nationality: 'MY', residencyCountry: 'MY', ownershipPercent: 100 }],
    documents: [
      {
        docKind: 'BUSINESS_REGISTRATION',
        encryptedStorageKey: `enc/kyb/${slug}.pdf`,
        retainUntilIso: '2031-11-28T00:00:00.000Z',
      },
    ],
    domainOrCorporateEmailVerified: true,
    idempotencyKey: `test-kyb-${slug}`,
  })
  await runtime.tenancy.reviewKybCaseByStaff({
    staffId: 'test-staff-reviewer',
    staffRole: 'REVIEWER',
    tenantId: reg.tenant.id,
    caseId: kybCase.id,
    decision: 'APPROVE_T2',
    reason: 'Verified for online payment acceptance test',
  })
  ownerCtx = runtime.tenancy.switchTenantContext({ userId, targetTenantId: reg.tenant.id, requestId: `test-req-t2-${slug}` })
  return { tenant: reg.tenant, ownerCtx }
}

/** 报价总额 100000（10 × 10000 USD 分），开一笔 30000 定金收款链接，可选再开一笔 70000 尾款 */
async function createDepositLink(harness: Harness, ownerCtx: Awaited<ReturnType<typeof setupT2Tenant>>['ownerCtx'], slug: string, withBalance = false) {
  const tp = harness.runtime.tradePayments
  const payout = await tp.proposePayoutAccount(ownerCtx, {
    channel: 'AIRWALLEX_DIRECT',
    beneficiaryName: `${slug} Sdn Bhd`,
    maskedAccountDisplay: 'AWX ****7788',
    stepUpVerified: true,
    ownerConsented: true,
  })
  const draft = await tp.createQuoteDraft(ownerCtx, {
    inquiryId: `inq-${slug}`,
    currency: 'USD',
    incoterm: 'FOB',
    lines: [{ sku: 'LED-HB-150', description: 'Industrial Highbay 150W', quantity: 10, unitPriceMinor: 10_000 }],
    payoutAccountId: payout.id,
    validUntilIso: new Date(harness.nowMs() + 7 * DAY_MS).toISOString(),
  })
  const sent = await tp.approveAndSendQuote(ownerCtx, draft.id)
  const deposit = await tp.createMilestonePaymentLink(ownerCtx, {
    quoteId: sent.id,
    milestoneKind: 'DEPOSIT',
    amountMinor: 30_000,
    channel: 'AIRWALLEX_DIRECT',
    expiresAtIso: new Date(harness.nowMs() + 3 * DAY_MS).toISOString(),
    idempotencyKey: `test-pay-deposit-${slug}`,
  })
  const balance = withBalance
    ? await tp.createMilestonePaymentLink(ownerCtx, {
        quoteId: sent.id,
        milestoneKind: 'BALANCE',
        amountMinor: 70_000,
        channel: 'AIRWALLEX_DIRECT',
        expiresAtIso: new Date(harness.nowMs() + 3 * DAY_MS).toISOString(),
        idempotencyKey: `test-pay-balance-${slug}`,
      })
    : null
  return { deposit, balance }
}

/** 适配器里的支付单号（与 orchestration 测试的取法一致） */
function adapterSessionIdOf(runtime: PlatformBackendRuntime, tenantId: string, req: { id: string; checkoutUrl: string }): string {
  return runtime.adapters.payment.getSession(tenantId, req.id) ? req.id : decodeURIComponent(req.checkoutUrl.split('/').pop() ?? '')
}

/** 用平台签名键签名后按 sigFn 变形，经 worker 回调入口投递 */
async function postSignedWebhook(harness: Harness, payload: Record<string, unknown>, sigFn: (canonical: string) => string = (x) => x) {
  const rawBody = JSON.stringify(payload)
  const sig = sigFn(harness.runtime.adapters.payment.signWebhookPayload(rawBody))
  const res = await harness.worker.fetch(
    new Request(`https://${WEBHOOK_API_DOMAIN}/webhooks/payment`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-signature': sig },
      body: rawBody,
    }),
  )
  const body = (await res.json()) as { ok?: boolean; accepted?: boolean; deduplicated?: boolean; currentStatus?: string; code?: string }
  return { status: res.status, body }
}

async function setupDeposit(slug: string) {
  const harness = createWorkerHarness()
  const { tenant, ownerCtx } = await setupT2Tenant(harness, slug)
  const { deposit } = await createDepositLink(harness, ownerCtx, slug)
  const sid = adapterSessionIdOf(harness.runtime, tenant.id, deposit)
  return { harness, tenant, ownerCtx, deposit, sid }
}

async function probeStatus(harness: Harness, tenantId: string, depositId: string): Promise<string> {
  const res = await harness.runtime.tradePayments.ingestPaymentEvent({
    eventId: `probe-${Math.random().toString(36).slice(2)}`,
    tenantId,
    paymentRequestId: depositId,
    reportedStatus: 'PROCESSING',
  })
  return res.currentStatus
}

function rowsOf(harness: Harness, tenantId: string, depositId: string) {
  return harness.runtime.tradePayments.listSettlementRows(tenantId).filter((r) => r.paymentRequestId === depositId)
}

/** 不变式：单 SUCCEEDED ⇔ 恰 1 笔流水；会话 SUCCEEDED ⇒ 单 SUCCEEDED */
async function expectInvariant(harness: Harness, tenantId: string, depositId: string, sid: string): Promise<string> {
  const status = await probeStatus(harness, tenantId, depositId)
  const rows = rowsOf(harness, tenantId, depositId)
  expect(rows).toHaveLength(status === 'SUCCEEDED' ? 1 : 0)
  if (harness.runtime.adapters.payment.getSession(tenantId, sid)?.status === 'SUCCEEDED') {
    expect(status).toBe('SUCCEEDED')
  }
  return status
}

type Res = { status: number; body: { accepted?: boolean; code?: string; currentStatus?: string } }

function isRejected(res: Res, allowForbidden: boolean): boolean {
  if (res.status === 200) return res.body.accepted === false
  if (res.status === 422) return res.body.code === 'validation_failed'
  if (res.status === 400) return res.body.code === 'invalid_input'
  if (res.status === 403) return allowForbidden && res.body.code === 'forbidden'
  return false
}

const sameSig = (s: string) => s
const upperSig = (s: string) => s.toUpperCase()
const trailingNibbleSig = (s: string) => `${s}0`

interface Variant {
  readonly name: string
  readonly slug: string
  readonly sigFn: (s: string) => string
  /** 签名变体：允许实现收紧为无效签名而返回 403 */
  readonly sigVariant: boolean
  readonly fields: Record<string, unknown>
}

const variants: readonly Variant[] = [
  { name: 'G1 大写 hex 签名', slug: 'r3-g1', sigFn: upperSig, sigVariant: true, fields: {} },
  { name: 'G2 合法签名尾随 1 位 hex', slug: 'r3-g2', sigFn: trailingNibbleSig, sigVariant: true, fields: {} },
  { name: 'G1+G3 大写签名且 reportedStatus=bogus', slug: 'r3-g13', sigFn: upperSig, sigVariant: true, fields: { reportedStatus: 'bogus' } },
  { name: 'G3 reportedStatus=bogus、status=SUCCEEDED', slug: 'r3-g3', sigFn: sameSig, sigVariant: false, fields: { reportedStatus: 'bogus' } },
  {
    name: 'G3b reportedStatus=succeeded（小写）、status=SUCCEEDED',
    slug: 'r3-g3b',
    sigFn: sameSig,
    sigVariant: false,
    fields: { reportedStatus: 'succeeded' },
  },
  { name: 'G3d reportedStatus=PROCESSING、status=SUCCEEDED', slug: 'r3-g3d', sigFn: sameSig, sigVariant: false, fields: { reportedStatus: 'PROCESSING' } },
  { name: 'G3e reportedStatus=FAILED、status=SUCCEEDED', slug: 'r3-g3e', sigFn: sameSig, sigVariant: false, fields: { reportedStatus: 'FAILED' } },
  { name: 'G3f 无 reportedStatus、status=SUCCEEDED', slug: 'r3-g3f', sigFn: sameSig, sigVariant: false, fields: { reportedStatus: undefined } },
]

function overFeePayload(tenantId: string, sid: string, depositId: string, eventId: string, fields: Record<string, unknown>, pspFeeMinor = 30_001) {
  const p: Record<string, unknown> = {
    eventId,
    tenantId,
    paymentRequestId: depositId,
    requestId: sid,
    status: 'SUCCEEDED',
    reportedStatus: 'SUCCEEDED',
    amountMinor: 30_000,
    currency: 'USD',
    pspFeeMinor,
    ...fields,
  }
  for (const k of Object.keys(p)) if (p[k] === undefined) delete p[k]
  return p
}

function goodPayload(tenantId: string, sid: string, depositId: string, eventId: string) {
  return overFeePayload(tenantId, sid, depositId, eventId, {}, 600)
}

describe('FIX-FRZ-06-AMT R3 / C1-R 回调入口：签名与状态变体下的手续费超额 SUCCEEDED 一律拒收', () => {
  for (const v of variants) {
    it(`${v.name}：首次与重试 3 次均拒收；会话仍 PENDING、无流水；对账 2 次 repairedCount 0 且不按手续费 0 补记`, async () => {
      const { harness, tenant, deposit, sid } = await setupDeposit(v.slug)
      const payload = overFeePayload(tenant.id, sid, deposit.id, `evt-${v.slug}-bad`, v.fields)
      for (let i = 0; i < 4; i += 1) {
        const res = await postSignedWebhook(harness, payload, v.sigFn)
        expect(res.body.accepted).not.toBe(true)
        expect(isRejected(res, v.sigVariant)).toBe(true)
        expect(harness.runtime.adapters.payment.getSession(tenant.id, sid)?.status).toBe('PENDING')
        expect(rowsOf(harness, tenant.id, deposit.id)).toHaveLength(0)
      }
      for (let i = 0; i < 2; i += 1) {
        const recon = await harness.runtime.tradePayments.reconcilePendingPaymentsWithAdapter(tenant.id)
        expect(recon.repairedCount).toBe(0)
      }
      expect(harness.runtime.adapters.payment.getSession(tenant.id, sid)?.status).toBe('PENDING')
      expect(harness.runtime.tradePayments.listSettlementRows(tenant.id)).toHaveLength(0)
      expect(await expectInvariant(harness, tenant.id, deposit.id, sid)).not.toBe('SUCCEEDED')
    })

    it(`${v.name}：被拒后 PSP 换新 eventId 发合法报文（手续费 600）重放 4 次：恰 1 笔流水 fee 600 / net 29400，会话与单均 SUCCEEDED，对账不多记`, async () => {
      const { harness, tenant, deposit, sid } = await setupDeposit(`${v.slug}-fix`)
      const bad = await postSignedWebhook(harness, overFeePayload(tenant.id, sid, deposit.id, `evt-${v.slug}-fix-bad`, v.fields), v.sigFn)
      expect(isRejected(bad, v.sigVariant)).toBe(true)

      const good = goodPayload(tenant.id, sid, deposit.id, `evt-${v.slug}-fix-good`)
      for (let i = 0; i < 4; i += 1) {
        const res = await postSignedWebhook(harness, good)
        expect(res.status).toBe(200)
        expect(res.body.accepted).toBe(true)
        expect(res.body.currentStatus).toBe('SUCCEEDED')
        expect(rowsOf(harness, tenant.id, deposit.id)).toHaveLength(1)
      }
      expect(harness.runtime.adapters.payment.getSession(tenant.id, sid)?.status).toBe('SUCCEEDED')
      expect((await harness.runtime.tradePayments.reconcilePendingPaymentsWithAdapter(tenant.id)).repairedCount).toBe(0)
      const rows = harness.runtime.tradePayments.listSettlementRows(tenant.id)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.grossMinor).toBe(30_000)
      expect(rows[0]?.currency).toBe('USD')
      expect(rows[0]?.pspFeeMinor).toBe(600)
      expect(rows[0]?.netMinor).toBe(29_400)
      expect(await expectInvariant(harness, tenant.id, deposit.id, sid)).toBe('SUCCEEDED')
    })
  }

  it('手续费为负（-1）配大写签名：拒收、会话 PENDING、无流水', async () => {
    const { harness, tenant, deposit, sid } = await setupDeposit('r3-neg-upper')
    const res = await postSignedWebhook(harness, overFeePayload(tenant.id, sid, deposit.id, 'evt-r3-neg-upper', {}, -1), upperSig)
    expect(isRejected(res, true)).toBe(true)
    expect(harness.runtime.adapters.payment.getSession(tenant.id, sid)?.status).toBe('PENDING')
    expect((await harness.runtime.tradePayments.reconcilePendingPaymentsWithAdapter(tenant.id)).repairedCount).toBe(0)
    expect(harness.runtime.tradePayments.listSettlementRows(tenant.id)).toHaveLength(0)
  })

  it('签名无效（全零、截掉末位、换一位）：无论手续费超额还是合法都 403 forbidden；会话 PENDING、无流水、对账不补单', async () => {
    const { harness, tenant, deposit, sid } = await setupDeposit('r3-badsig')
    const flipLast = (s: string) => s.slice(0, -1) + (s.endsWith('0') ? '1' : '0')
    const badSigs: ReadonlyArray<(s: string) => string> = [(s) => '0'.repeat(s.length), (s) => s.slice(0, -1), flipLast, () => '']
    let n = 0
    for (const sigFn of badSigs) {
      for (const fee of [30_001, 600]) {
        n += 1
        const res = await postSignedWebhook(harness, overFeePayload(tenant.id, sid, deposit.id, `evt-r3-badsig-${n}`, {}, fee), sigFn)
        expect(res.status).toBe(403)
        expect(res.body.code).toBe('forbidden')
      }
    }
    expect(harness.runtime.adapters.payment.getSession(tenant.id, sid)?.status).toBe('PENDING')
    expect((await harness.runtime.tradePayments.reconcilePendingPaymentsWithAdapter(tenant.id)).repairedCount).toBe(0)
    expect(harness.runtime.tradePayments.listSettlementRows(tenant.id)).toHaveLength(0)
    expect(await expectInvariant(harness, tenant.id, deposit.id, sid)).not.toBe('SUCCEEDED')
  })

  it('跨租户：B 租户 tenantId 搭 A 的单号、大写签名、手续费超额：不入账；A 会话 PENDING、A/B 均无流水、A 对账不补单', async () => {
    const a = await setupDeposit('r3-cross-a')
    const { tenant: tenantB } = await setupT2Tenant(a.harness, 'r3-cross-b')
    for (const [eventId, fee, sigFn] of [
      ['evt-r3-cross-over-upper', 30_001, upperSig],
      ['evt-r3-cross-over-nibble', 30_001, trailingNibbleSig],
      ['evt-r3-cross-ok', 600, sameSig],
    ] as const) {
      let res: Res | null = null
      try {
        res = await postSignedWebhook(a.harness, overFeePayload(tenantB.id, a.sid, a.deposit.id, eventId, {}, fee), sigFn)
      } catch {
        res = null
      }
      if (res) expect(res.body.accepted).not.toBe(true)
    }
    expect(a.harness.runtime.adapters.payment.getSession(a.tenant.id, a.sid)?.status).toBe('PENDING')
    expect((await a.harness.runtime.tradePayments.reconcilePendingPaymentsWithAdapter(a.tenant.id)).repairedCount).toBe(0)
    expect(a.harness.runtime.tradePayments.listSettlementRows(a.tenant.id)).toHaveLength(0)
    expect(a.harness.runtime.tradePayments.listSettlementRows(tenantB.id)).toHaveLength(0)
  })
})
