// FIX-M-J5-D 独立验收测试（非实现方编写，J2-03）：J5-09 保留期限到期清理——适配器契约 TenantSystemLifecycle.purgeExpiredTenantData。
// 运行在进程内的 builtin 内存实现与 sandbox 实现上（Logto/LiteLLM/Lago/Novu/Chatwoot/Trigger.dev/Umami/Langfuse 为 builtin，
// Hyperswitch 为 sandbox），不是真实系统集成；未对任何真实外部系统验证。
//
// 对实现者的接口约定（逐条断言）：
// purgeExpiredTenantData(tenantId, olderThan: Date) => { purgedCount, proofId }
// - 只删该租户、创建时间严格早于 olderThan 的带时间记录；更新的记录、别的租户的记录一概不动；
//   恰好等于 olderThan 的记录保留；幂等（第二次 purgedCount 0）；非法 tenantId 抛 AppError 'invalid_input'
// - 每个适配器给存下的记录打创建时间，时钟可注入：各工厂函数与 createAdapterSuite 接受可选 `now?: () => Date`
//   （默认 () => new Date()）。builtin 工厂为 `createX({ now })`；Logto 为 createBuiltinAuthAdapter(profile, { now })；
//   Hyperswitch sandbox 为 createSandboxPaymentAdapter(secret, { now })
// - 清理后 exportTenantData 不再含被清理的记录；没有带时间业务记录的系统可以返回 0，但绝不删除租户的组织/账户映射对象：
//   已开户租户清理后 hasAnyTenantData 仍为 true
// - purgedCount === 0 当且仅当导出内容不变（清了东西就要报数，报了数就要真删）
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

const SECRET = 'fix-m-j5-d-retention-contract-signing-secret'

type Clock = () => Date
interface PurgeResult {
  purgedCount: number
  proofId: string
}
interface ExportResult {
  exportedCount: number
  exportId: string
  sha256: string
  records: readonly unknown[]
}
type WithRetention = TenantSystemLifecycle & {
  purgeExpiredTenantData(tenantId: string, olderThan: Date): Promise<PurgeResult>
  exportTenantData(tenantId: string): Promise<ExportResult>
}

type Systems = Pick<
  PlatformAdapterSuite,
  'auth' | 'payment' | 'billing' | 'observability' | 'modelGateway' | 'notification' | 'inbox' | 'workflow' | 'analytics'
>

// 新接口在实现前不存在：经宽松类型调用，保证 tsc 在实现前后都干净
type AnyFactory = (...args: unknown[]) => unknown
const withNow = <T>(factory: unknown, ...args: unknown[]): T => (factory as AnyFactory)(...args) as T

const SOURCES: readonly (readonly [string, (now?: Clock) => Systems])[] = [
  ['createAdapterSuite({ now })', (now) => withNow<Systems>(createAdapterSuite, now ? { signingSecret: SECRET, now } : { signingSecret: SECRET })],
  [
    '工厂函数实例（{ now }）',
    (now) => {
      const o = now ? { now } : undefined
      return {
        auth: withNow<Systems['auth']>(createBuiltinAuthAdapter, 'local', o),
        payment: withNow<Systems['payment']>(createSandboxPaymentAdapter, SECRET, o),
        billing: withNow<Systems['billing']>(createBuiltinBillingMeterAdapter, o),
        observability: withNow<Systems['observability']>(createBuiltinLlmObservabilityAdapter, o),
        modelGateway: withNow<Systems['modelGateway']>(createBuiltinModelGatewayAdapter, o),
        notification: withNow<Systems['notification']>(createBuiltinNotificationHubAdapter, o),
        inbox: withNow<Systems['inbox']>(createBuiltinInboxSyncAdapter, o),
        workflow: withNow<Systems['workflow']>(createBuiltinWorkflowRuntimeAdapter, o),
        analytics: withNow<Systems['analytics']>(createBuiltinSiteAnalyticsAdapter, o),
      }
    },
  ],
]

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
    (s, tid, n) =>
      s.modelGateway.completeChat({
        tenantId: tid,
        taskKey: `task-${n}-${tid}`,
        primaryModel: 'deepseek-chat',
        fallbackModel: 'qwen-plus',
        dataLevel: 'INTERNAL',
        promptText: 'hello MOQ',
      }),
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

const TA = 'tenant-ret-alpha'
const TB = 'tenant-ret-bravo'
const T0 = Date.parse('2025-01-01T00:00:00.000Z') // 旧记录
const T1 = Date.parse('2026-06-01T00:00:00.000Z') // 新记录
const DAY = 86_400_000

const purge = (a: TenantSystemLifecycle, tid: string, olderThan: Date) => (a as WithRetention).purgeExpiredTenantData(tid, olderThan)
const exp = (a: TenantSystemLifecycle, tid: string) => (a as WithRetention).exportTenantData(tid)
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

function expectPurgeShape(r: PurgeResult): void {
  expect(Number.isInteger(r.purgedCount)).toBe(true)
  expect(r.purgedCount).toBeGreaterThanOrEqual(0)
  expect(typeof r.proofId).toBe('string')
  expect(r.proofId.trim().length).toBeGreaterThan(0)
}

for (const [sourceName, build] of SOURCES) {
  describe(`FIX-M-J5-D 保留期清理适配器契约（${sourceName}；builtin/sandbox，非真实系统）`, () => {
    let s: Systems
    let clockMs = T0
    beforeEach(() => {
      clockMs = T0
      s = build(() => new Date(clockMs))
    })

    // A：开户 + T0 一份旧数据 + T1 一份新数据；B：开户 + T0 一份旧数据
    const seedOldAndFresh = async (pick: (x: Systems) => TenantSystemLifecycle, write: Writer) => {
      clockMs = T0
      await pick(s).provisionTenant(TA, `prov-${TA}`)
      await pick(s).provisionTenant(TB, `prov-${TB}`)
      await write(s, TA, 1)
      await write(s, TB, 1)
      clockMs = T1
      await write(s, TA, 2)
    }

    describe.each(SYSTEMS)('%s', (_system, pick, write) => {
      it('9 个系统都实现 purgeExpiredTenantData，返回非负整数 purgedCount 与非空 proofId', async () => {
        await seedOldAndFresh(pick, write)
        expect(typeof (pick(s) as Partial<WithRetention>).purgeExpiredTenantData).toBe('function')
        expectPurgeShape(await purge(pick(s), TA, new Date(T1)))
      })

      it('截止时间早于全部记录、或恰好等于记录创建时间（严格早于才删）：purgedCount 0，导出 sha256 不变', async () => {
        await seedOldAndFresh(pick, write)
        const before = await exp(pick(s), TA)
        const r1 = await purge(pick(s), TA, new Date(T0 - DAY))
        expectPurgeShape(r1)
        expect(r1.purgedCount).toBe(0)
        const r2 = await purge(pick(s), TA, new Date(T0))
        expect(r2.purgedCount).toBe(0)
        const after = await exp(pick(s), TA)
        expect(after.sha256).toBe(before.sha256)
        expect(after.exportedCount).toBe(before.exportedCount)
      })

      it('purgedCount > 0 当且仅当导出内容变了；清理后已开户租户的组织/账户对象仍在（hasAnyTenantData 仍 true，导出非空）', async () => {
        await seedOldAndFresh(pick, write)
        const before = await exp(pick(s), TA)
        clockMs = T1 + 10 * 365 * DAY // P3：截止时间不得晚于适配器时钟，先把时钟推到截止时间
        const r = await purge(pick(s), TA, new Date(T1 + 10 * 365 * DAY))
        expectPurgeShape(r)
        const after = await exp(pick(s), TA)
        expect(after.sha256 !== before.sha256).toBe(r.purgedCount > 0)
        expect(after.exportedCount).toBeLessThanOrEqual(before.exportedCount)
        expect(await pick(s).hasAnyTenantData(TA)).toBe(true)
        expect(after.exportedCount).toBeGreaterThan(0)
      })

      it('幂等：同一截止时间连续清理两次，第二次 purgedCount 0、导出不变', async () => {
        await seedOldAndFresh(pick, write)
        const cutoff = new Date(T1 + DAY)
        clockMs = T1 + DAY
        await purge(pick(s), TA, cutoff)
        const mid = await exp(pick(s), TA)
        for (let i = 0; i < 2; i++) {
          const again = await purge(pick(s), TA, cutoff)
          expectPurgeShape(again)
          expect(again.purgedCount).toBe(0)
        }
        expect((await exp(pick(s), TA)).sha256).toBe(mid.sha256)
      })

      it('跨租户：清理 A（截止时间在全部记录之后）不动 B 的任何记录', async () => {
        await seedOldAndFresh(pick, write)
        const bBefore = await exp(pick(s), TB)
        clockMs = T1 + 10 * 365 * DAY
        await purge(pick(s), TA, new Date(T1 + 10 * 365 * DAY))
        const bAfter = await exp(pick(s), TB)
        expect(bAfter.sha256).toBe(bBefore.sha256)
        expect(bAfter.exportedCount).toBe(bBefore.exportedCount)
        expect(await pick(s).hasAnyTenantData(TB)).toBe(true)
      })

      it('tenantId 规范化：带首尾空白清理与规范值等价，之后用规范值再清理为 0', async () => {
        await seedOldAndFresh(pick, write)
        const cutoff = new Date(T1 + DAY)
        clockMs = T1 + DAY
        await purge(pick(s), `  ${TA}\t`, cutoff)
        expect((await purge(pick(s), TA, cutoff)).purgedCount).toBe(0)
      })

      it('非法 tenantId（空串、路径穿越）抛 invalid_input，且不影响任何租户的数据', async () => {
        await seedOldAndFresh(pick, write)
        const a = await exp(pick(s), TA)
        const b = await exp(pick(s), TB)
        clockMs = T1 + DAY
        await expectAppErrorCode(purge(pick(s), '   ', new Date(T1 + DAY)), 'invalid_input')
        await expectAppErrorCode(purge(pick(s), `../${TA}`, new Date(T1 + DAY)), 'invalid_input')
        expect((await exp(pick(s), TA)).sha256).toBe(a.sha256)
        expect((await exp(pick(s), TB)).sha256).toBe(b.sha256)
      })
    })

    // 有保留期限的四个系统（统计明细、模型调用记录、聊天记录）：旧记录确实被删、新记录保留、B 不动
    describe('有保留期限的系统：旧记录被删、等于截止时间的新记录保留、别的租户不动', () => {
      it('umami：旧访客明细从导出中消失，新访客明细保留；B 的旧明细保留', async () => {
        await seedOldAndFresh((x) => x.analytics, SYSTEMS.find(([k]) => k === 'umami')?.[2] as Writer)
        const r = await purge(s.analytics, TA, new Date(T1))
        expect(r.purgedCount).toBeGreaterThan(0)
        const a = json((await exp(s.analytics, TA)).records)
        expect(a).not.toContain(`vhash_1_${TA}`)
        expect(a).toContain(`vhash_2_${TA}`)
        expect(json((await exp(s.analytics, TB)).records)).toContain(`vhash_1_${TB}`)
        expect(await s.analytics.hasAnyTenantData(TA)).toBe(true)
        expect((await purge(s.analytics, TA, new Date(T1))).purgedCount).toBe(0)
      })

      it('chatwoot：旧会话被删（purgedCount 1），新会话保留；B 的旧会话保留', async () => {
        await seedOldAndFresh((x) => x.inbox, SYSTEMS.find(([k]) => k === 'chatwoot')?.[2] as Writer)
        const r = await purge(s.inbox, TA, new Date(T1))
        expect(r.purgedCount).toBe(1)
        expect(s.inbox.listConversations(TA).map((c) => c.buyerHandle)).toEqual([`buyer-2-${TA}`])
        expect(s.inbox.listConversations(TB).map((c) => c.buyerHandle)).toEqual([`buyer-1-${TB}`])
        const a = json((await exp(s.inbox, TA)).records)
        expect(a).not.toContain(`buyer-1-${TA}`)
        expect(a).toContain(`buyer-2-${TA}`)
        expect((await purge(s.inbox, TA, new Date(T1))).purgedCount).toBe(0)
      })

      it('litellm：旧调用记录被删（purgedCount 1），新调用保留；B 的旧调用保留', async () => {
        await seedOldAndFresh((x) => x.modelGateway, SYSTEMS.find(([k]) => k === 'litellm')?.[2] as Writer)
        const r = await purge(s.modelGateway, TA, new Date(T1))
        expect(r.purgedCount).toBe(1)
        expect(s.modelGateway.listTenantCalls(TA).map((c) => c.taskKey)).toEqual([`task-2-${TA}`])
        expect(s.modelGateway.listTenantCalls(TB).map((c) => c.taskKey)).toEqual([`task-1-${TB}`])
        expect(json((await exp(s.modelGateway, TA)).records)).not.toContain(`task-1-${TA}`)
        expect((await purge(s.modelGateway, TA, new Date(T1))).purgedCount).toBe(0)
      })

      it('langfuse：旧轨迹被删（purgedCount 1），新轨迹保留；B 的旧轨迹保留', async () => {
        await seedOldAndFresh((x) => x.observability, SYSTEMS.find(([k]) => k === 'langfuse')?.[2] as Writer)
        const r = await purge(s.observability, TA, new Date(T1))
        expect(r.purgedCount).toBe(1)
        expect(s.observability.listTraces(TA).map((x) => x.traceName)).toEqual([`trace-2-${TA}`])
        expect(s.observability.listTraces(TB).map((x) => x.traceName)).toEqual([`trace-1-${TB}`])
        expect(json((await exp(s.observability, TA)).records)).not.toContain(`trace-1-${TA}`)
        expect((await purge(s.observability, TA, new Date(T1))).purgedCount).toBe(0)
      })
    })
  })

  describe(`FIX-M-J5-D 默认时钟（${sourceName} 不传 now；builtin/sandbox）`, () => {
    it('不传 now 时用当前时间：截止时间在一分钟前不删，会话创建之后的当前时刻删（截止时间不晚于当前时钟，P3）', async () => {
      const s = build()
      const tid = 'tenant-ret-default'
      await s.inbox.provisionTenant(tid, `prov-${tid}`)
      await s.inbox.openConversation({ tenantId: tid, channel: 'WEB', buyerHandle: 'buyer-default', idempotencyKey: 'conv-default' })
      expect((await purge(s.inbox, tid, new Date(Date.now() - 60_000))).purgedCount).toBe(0)
      expect(s.inbox.listConversations(tid)).toHaveLength(1)
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect((await purge(s.inbox, tid, new Date(Date.now()))).purgedCount).toBe(1)
      expect(s.inbox.listConversations(tid)).toHaveLength(0)
      expect(await s.inbox.hasAnyTenantData(tid)).toBe(true)
    })
  })
}
