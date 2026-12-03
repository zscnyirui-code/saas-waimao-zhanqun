// FIX-M-J5-B 独立验收测试（非实现方编写，J2-03）：J5-09 导出——适配器契约 TenantSystemLifecycle.exportTenantData。
// 运行在进程内的 builtin 内存实现与 sandbox 实现上（Logto/LiteLLM/Lago/Novu/Chatwoot/Trigger.dev/Umami/Langfuse 为 builtin，
// Hyperswitch 为 sandbox），不是真实系统集成；未对任何真实外部系统验证。
//
// 对实现者的接口约定（逐条断言）：
// exportTenantData(tenantId) => { exportedCount, exportId, sha256, records }
// - records 是该租户在该系统里的全部数据，且只含该租户；exportedCount === records.length
// - sha256 为 64 位小写十六进制；数据不变时连续两次导出 sha256 相同；数据变了 sha256 必须变
// - 无数据的租户返回 count 0、records 空，不报错；导出不删除任何数据（hasAnyTenantData 不变）
// - tenantId 与其他方法一样规范化（首尾空白去掉后等价）；非法 tenantId 与其他方法一样抛 invalid_input
// 两个入口都测：createAdapterSuite() 套件里的 9 个系统，以及直接用工厂函数新建的 9 个实例。
import { AppError } from '@platform/core'
import { beforeEach, describe, expect, it } from 'vitest'
import { createBuiltinAuthAdapter } from '../src/auth-storage-edge.ts'
import {
  createAdapterSuite,
  createBuiltinBillingMeterAdapter,
  createBuiltinInboxSyncAdapter,
  createBuiltinLlmObservabilityAdapter,
  createBuiltinModelGatewayAdapter,
  createBuiltinNotificationHubAdapter,
  createBuiltinSiteAnalyticsAdapter,
  createBuiltinWorkflowRuntimeAdapter,
  type PlatformAdapterSuite,
  type TenantSystemLifecycle,
} from '../src/index.ts'
import { createSandboxPaymentAdapter } from '../src/mail-payment-social-kyb.ts'

const SECRET = 'fix-m-j5-b-export-contract-signing-secret'

interface ExportResult {
  exportedCount: number
  exportId: string
  sha256: string
  records: readonly unknown[]
}
type WithExport = TenantSystemLifecycle & { exportTenantData(tenantId: string): Promise<ExportResult> }

type Systems = Pick<
  PlatformAdapterSuite,
  'auth' | 'payment' | 'billing' | 'observability' | 'modelGateway' | 'notification' | 'inbox' | 'workflow' | 'analytics'
>

const SOURCES: readonly (readonly [string, () => Systems])[] = [
  ['createAdapterSuite()', () => createAdapterSuite({ signingSecret: SECRET })],
  [
    '工厂函数实例',
    () => ({
      auth: createBuiltinAuthAdapter('local'),
      payment: createSandboxPaymentAdapter(SECRET) as Systems['payment'],
      billing: createBuiltinBillingMeterAdapter(),
      observability: createBuiltinLlmObservabilityAdapter(),
      modelGateway: createBuiltinModelGatewayAdapter(),
      notification: createBuiltinNotificationHubAdapter(),
      inbox: createBuiltinInboxSyncAdapter(),
      workflow: createBuiltinWorkflowRuntimeAdapter(),
      analytics: createBuiltinSiteAnalyticsAdapter(),
    }),
  ],
]

// 每个系统：取适配器 + 写一条第 n 份业务数据（用于“数据变了 sha256 要变”与跨租户）
type Writer = (s: Systems, tid: string, n: number) => Promise<unknown>
const SYSTEMS: readonly (readonly [string, (s: Systems) => TenantSystemLifecycle, Writer])[] = [
  ['logto', (s) => s.auth, (s, tid, n) => s.auth.createSession({ tenantId: tid, userId: `user-${n}-${tid}`, ttlSec: 3600 })],
  [
    'hyperswitch',
    (s) => s.payment,
    (s, tid, n) =>
      s.payment.createHostedCheckout({
        tenantId: tid,
        requestId: `req-${n}-${tid}`,
        channel: 'HYPERSWITCH_PAYPAL',
        amountMinor: 5000 + n,
        currency: 'USD',
        idempotencyKey: `pay-${n}-${tid}`,
      }),
  ],
  [
    'lago',
    (s) => s.billing,
    (s, tid, n) =>
      s.billing.creditTenantWallet({ tenantId: tid, currency: 'USD', amountMicros: 25_000_000n + BigInt(n), idempotencyKey: `credit-${n}-${tid}` }),
  ],
  [
    'langfuse',
    (s) => s.observability,
    (s, tid, n) =>
      s.observability.recordTrace({
        tenantId: tid,
        traceName: `trace-${n}-${tid}`,
        model: 'deepseek-chat',
        redactedInput: '[REDACTED_EMAIL] asks MOQ',
        latencyMs: 300 + n,
      }),
  ],
  [
    'litellm',
    (s) => s.modelGateway,
    (s, tid, n) => s.modelGateway.issueTenantVirtualKey({ tenantId: tid, monthlyBudgetMinor: 10_000, idempotencyKey: `vk-${n}-${tid}` }),
  ],
  [
    'novu',
    (s) => s.notification,
    (s, tid, n) =>
      s.notification.triggerWorkflow({
        tenantId: tid,
        eventKey: 'inquiry.received',
        recipient: `ops-${n}@${tid}.example`,
        channel: 'IN_APP',
        idempotencyKey: `notif-${n}-${tid}`,
      }),
  ],
  [
    'chatwoot',
    (s) => s.inbox,
    (s, tid, n) => s.inbox.openConversation({ tenantId: tid, channel: 'WEB', buyerHandle: `buyer-${n}-${tid}`, idempotencyKey: `conv-${n}-${tid}` }),
  ],
  [
    'trigger-dev',
    (s) => s.workflow,
    (s, tid, n) =>
      s.workflow.triggerTask({
        tenantId: tid,
        workflowKey: 'site.generate',
        payload: { locale: 'en-US', marker: `${n}-${tid}` },
        idempotencyKey: `wf-${n}-${tid}`,
      }),
  ],
  [
    'umami',
    (s) => s.analytics,
    (s, tid, n) =>
      s.analytics.recordPageView({
        tenantId: tid,
        siteId: `site-${tid}`,
        pathname: `/products/p-${n}`,
        visitorDailyHash: `vhash_${n}_${tid}`,
        countryCode: 'DE',
      }),
  ],
]

const TA = 'tenant-exp-alpha'
const TB = 'tenant-exp-bravo'
const HEX64 = /^[0-9a-f]{64}$/

const exp = (a: TenantSystemLifecycle, tid: string) => (a as WithExport).exportTenantData(tid)
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))

async function expectAppErrorCode(p: Promise<unknown>, code: string): Promise<void> {
  try {
    await p
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe(code)
    return
  }
  expect.fail(`应抛 AppError ${code}`)
}

for (const [sourceName, build] of SOURCES) {
  describe(`FIX-M-J5-B 导出适配器契约（${sourceName}；builtin/sandbox，非真实系统）`, () => {
    let s: Systems
    beforeEach(() => {
      s = build()
    })

    // 开户 + 一份业务数据
    const seed = async (pick: (x: Systems) => TenantSystemLifecycle, write: Writer, tid: string, n = 1) => {
      await pick(s).provisionTenant(tid, `prov-${tid}`)
      await write(s, tid, n)
    }

    describe.each(SYSTEMS)('%s', (_system, pick, write) => {
      it('有数据时返回 exportedCount === records.length > 0、64 位小写十六进制 sha256、非空 exportId', async () => {
        await seed(pick, write, TA)
        expect(await pick(s).hasAnyTenantData(TA)).toBe(true)
        const r = await exp(pick(s), TA)
        expect(Array.isArray(r.records)).toBe(true)
        expect(r.records.length).toBeGreaterThan(0)
        expect(r.exportedCount).toBe(r.records.length)
        expect(r.sha256).toMatch(HEX64)
        expect(typeof r.exportId).toBe('string')
        expect(r.exportId.trim().length).toBeGreaterThan(0)
      })

      it('数据不变时连续两次导出 sha256、数量、records 完全一致（确定性）', async () => {
        await seed(pick, write, TA)
        const r1 = await exp(pick(s), TA)
        const r2 = await exp(pick(s), TA)
        expect(r2.sha256).toBe(r1.sha256)
        expect(r2.exportedCount).toBe(r1.exportedCount)
        expect(json(r2.records)).toBe(json(r1.records))
      })

      it('数据变化后 sha256 改变、数量增加', async () => {
        await seed(pick, write, TA)
        const before = await exp(pick(s), TA)
        await write(s, TA, 2)
        const after = await exp(pick(s), TA)
        expect(after.sha256).toMatch(HEX64)
        expect(after.sha256).not.toBe(before.sha256)
        expect(after.exportedCount).toBeGreaterThan(before.exportedCount)
        expect(after.exportedCount).toBe(after.records.length)
      })

      it('没有任何数据的租户：返回 count 0、records 为空、sha256 合法，不报错，也不凭空建数据', async () => {
        const r = await exp(pick(s), 'tenant-exp-empty')
        expect(r.exportedCount).toBe(0)
        expect(r.records).toEqual([])
        expect(r.sha256).toMatch(HEX64)
        expect(await pick(s).hasAnyTenantData('tenant-exp-empty')).toBe(false)
      })

      it('导出不删除任何数据：导出后 hasAnyTenantData 仍为 true，再导出数量不变；purge 后再导出为 0', async () => {
        await seed(pick, write, TA)
        const r1 = await exp(pick(s), TA)
        expect(await pick(s).hasAnyTenantData(TA)).toBe(true)
        const r2 = await exp(pick(s), TA)
        expect(r2.exportedCount).toBe(r1.exportedCount)
        await pick(s).purgeTenantData(TA)
        expect(await pick(s).hasAnyTenantData(TA)).toBe(false)
        const r3 = await exp(pick(s), TA)
        expect(r3.exportedCount).toBe(0)
        expect(r3.records).toEqual([])
      })

      it('跨租户：A 的导出不含 B 的任何记录；B 增加数据后 A 的数量与 sha256 不变', async () => {
        await seed(pick, write, TA)
        const aBefore = await exp(pick(s), TA)
        await seed(pick, write, TB)
        await write(s, TB, 2)
        const aAfter = await exp(pick(s), TA)
        expect(aAfter.exportedCount).toBe(aBefore.exportedCount)
        expect(aAfter.sha256).toBe(aBefore.sha256)
        expect(json(aAfter.records)).not.toContain(TB)
        const b = await exp(pick(s), TB)
        expect(b.exportedCount).toBeGreaterThan(0)
        expect(json(b.records)).not.toContain(TA)
        expect(b.sha256).not.toBe(aAfter.sha256)
      })

      it('tenantId 规范化：首尾带空白与规范值导出结果一致', async () => {
        await seed(pick, write, TA)
        const plain = await exp(pick(s), TA)
        const padded = await exp(pick(s), `  ${TA}\t`)
        expect(padded.exportedCount).toBe(plain.exportedCount)
        expect(padded.sha256).toBe(plain.sha256)
      })

      it('非法 tenantId（空串、路径穿越）与其他生命周期方法一样抛 invalid_input', async () => {
        await expectAppErrorCode(exp(pick(s), '   '), 'invalid_input')
        await expectAppErrorCode(exp(pick(s), '../tenant-exp-alpha'), 'invalid_input')
      })
    })
  })
}
