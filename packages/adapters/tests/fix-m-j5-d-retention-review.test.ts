// FIX-M-J5-D 安全预审反例（独立验收测试，非实现方编写，J2-03）：保留期清理 purgeExpiredTenantData 的适配器侧缺陷 C1、C2、C3、P3。
// 运行在进程内的 builtin 内存实现与 sandbox 实现上（Hyperswitch 为 sandbox，其余为 builtin），不是真实系统集成；
// 不涉及数据库（适配器层），未对任何真实外部系统验证。
//
// 对实现者的接口约定（逐条断言）：
// C1 umami：清理到期的访问明细必须保留汇总。summarizeSite 与导出里 kind 'site_stats' 的 pageViews / uniqueVisitors 清理前后不变；
//    被清理的明细（访客日哈希）不再出现在导出里；明细全部到期的站点仍报告原来的总数。
// C2 chatwoot：保留期（共用规范 §5.5 聊天记录 90 天）按消息执行：旧会话里有新消息时保留新消息和会话外壳；只删早于截止时间的消息；
//    会话本身和它的全部消息都早于截止时间时才删会话。消息时间取追加时注入时钟的时间。
// C3 chatwoot：清理后重放原幂等键（openConversation / appendMessage）返回 deduplicated:true，不得重建已清理的内容；
//    只保留键级墓碑，不保留消息正文。
// P3 纵深防御：olderThan 晚于适配器当前时钟 → AppError 'invalid_input'，什么都不删。
import { AppError } from '@platform/core'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createAdapterSuite,
  createBuiltinInboxSyncAdapter,
  createBuiltinSiteAnalyticsAdapter,
  type PlatformAdapterSuite,
  type TenantSystemLifecycle,
} from '../src/index.ts'

type Clock = () => Date
interface PurgeResult {
  purgedCount: number
  proofId: string
}
interface ExportResult {
  exportedCount: number
  sha256: string
  records: readonly unknown[]
}
type WithRetention = {
  purgeExpiredTenantData(tenantId: string, olderThan: Date): Promise<PurgeResult>
  exportTenantData(tenantId: string): Promise<ExportResult>
}
type AnyFactory = (...args: unknown[]) => unknown
const make = <T>(factory: unknown, ...args: unknown[]): T => (factory as AnyFactory)(...args) as T
const purge = (a: unknown, tid: string, olderThan: Date) => (a as WithRetention).purgeExpiredTenantData(tid, olderThan)
const exp = (a: unknown, tid: string) => (a as WithRetention).exportTenantData(tid)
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

const TA = 'tenant-rev-alpha'
const TB = 'tenant-rev-bravo'
const T0 = Date.parse('2025-01-01T00:00:00.000Z')
const T1 = Date.parse('2026-06-01T00:00:00.000Z')
const CUT_2026 = new Date('2026-01-01T00:00:00.000Z')
const DAY = 86_400_000

type Analytics = PlatformAdapterSuite['analytics']
type Inbox = PlatformAdapterSuite['inbox']
type SiteStats = { kind: 'site_stats'; siteId: string; pageViews: number; uniqueVisitors: number }
const siteStats = async (a: Analytics, tid: string, siteId: string) =>
  ((await exp(a, tid)).records as { kind?: string; siteId?: string }[]).filter((r) => r.kind === 'site_stats' && r.siteId === siteId) as SiteStats[]

describe('C1 umami：清理到期访问明细保留汇总（builtin，非真实 Umami）', () => {
  let clockMs = T0
  let a: Analytics
  const view = (tid: string, siteId: string, hash: string) =>
    a.recordPageView({ tenantId: tid, siteId, pathname: '/', visitorDailyHash: hash, countryCode: 'DE' })

  beforeEach(async () => {
    clockMs = T0
    a = make<Analytics>(createBuiltinSiteAnalyticsAdapter, { now: (() => new Date(clockMs)) as Clock })
    await a.provisionTenant(TA, `prov-${TA}`)
    await a.provisionTenant(TB, `prov-${TB}`)
    for (let i = 0; i < 5; i++) await view(TA, 's1', `h${i}_old`)
    for (let i = 0; i < 3; i++) await view(TA, 's2', `s2h${i}_old`)
    for (let i = 0; i < 2; i++) await view(TB, 's1', `bh${i}_old`)
    clockMs = T1
    await view(TA, 's1', 'h_new')
  })

  it('5 条 2025-01-01 + 1 条 2026-06-01，截止 2026-01-01：summarizeSite 清理前后都是 {6,6}；导出 site_stats 也是 6/6', async () => {
    expect(await a.summarizeSite(TA, 's1')).toEqual({ pageViews: 6, uniqueVisitors: 6 })
    const r = await purge(a, TA, CUT_2026)
    expect(r.purgedCount).toBeGreaterThan(0)
    expect(await a.summarizeSite(TA, 's1')).toEqual({ pageViews: 6, uniqueVisitors: 6 })
    const stats = await siteStats(a, TA, 's1')
    expect(stats).toHaveLength(1)
    expect(stats[0]).toMatchObject({ pageViews: 6, uniqueVisitors: 6 })
  })

  it('被清理的明细不再出现在导出里，未到期的明细保留', async () => {
    await purge(a, TA, CUT_2026)
    const body = json((await exp(a, TA)).records)
    for (let i = 0; i < 5; i++) expect(body).not.toContain(`h${i}_old`)
    for (let i = 0; i < 3; i++) expect(body).not.toContain(`s2h${i}_old`)
    expect(body).toContain('h_new')
  })

  it('明细全部到期的站点仍报告原来的总数（summarizeSite 与导出 site_stats 都是 3/3）', async () => {
    expect(await a.summarizeSite(TA, 's2')).toEqual({ pageViews: 3, uniqueVisitors: 3 })
    await purge(a, TA, CUT_2026)
    expect(await a.summarizeSite(TA, 's2')).toEqual({ pageViews: 3, uniqueVisitors: 3 })
    expect((await siteStats(a, TA, 's2'))[0]).toMatchObject({ pageViews: 3, uniqueVisitors: 3 })
  })

  it('重放清理（同一截止时间清理三次）：汇总不变、第二次起 purgedCount 0；清理后新访问照常累加到汇总上', async () => {
    await purge(a, TA, CUT_2026)
    for (let i = 0; i < 2; i++) expect((await purge(a, TA, CUT_2026)).purgedCount).toBe(0)
    expect(await a.summarizeSite(TA, 's1')).toEqual({ pageViews: 6, uniqueVisitors: 6 })
    expect(await a.summarizeSite(TA, 's2')).toEqual({ pageViews: 3, uniqueVisitors: 3 })
    clockMs = T1 + DAY
    await view(TA, 's1', 'h_later')
    expect(await a.summarizeSite(TA, 's1')).toEqual({ pageViews: 7, uniqueVisitors: 7 })
    expect((await siteStats(a, TA, 's1'))[0]).toMatchObject({ pageViews: 7, uniqueVisitors: 7 })
  })

  it('跨租户：清理 A 不动 B 的明细与汇总', async () => {
    const bBefore = await exp(a, TB)
    await purge(a, TA, CUT_2026)
    expect((await exp(a, TB)).sha256).toBe(bBefore.sha256)
    expect(await a.summarizeSite(TB, 's1')).toEqual({ pageViews: 2, uniqueVisitors: 2 })
    expect(json((await exp(a, TB)).records)).toContain('bh0_old')
  })
})

describe('C2 / C3 chatwoot：按消息执行 90 天保留期；清理后重放幂等键不重建（builtin，非真实 Chatwoot）', () => {
  let clockMs = T0
  let ib: Inbox
  const cutMar = new Date('2026-03-01T00:00:00.000Z')
  const BODY_OLD = 'BODY-OLD-secret-quote-USD-1234'
  const BODY_NEW = 'BODY-NEW-yesterday-msg'

  const listA = () => ib.listConversations(TA)
  const exportA = async () => json((await exp(ib, TA)).records)

  beforeEach(async () => {
    clockMs = T0
    ib = make<Inbox>(createBuiltinInboxSyncAdapter, { now: (() => new Date(clockMs)) as Clock })
    await ib.provisionTenant(TA, `prov-${TA}`)
    await ib.provisionTenant(TB, `prov-${TB}`)
  })

  // A：会话 c1 于 T0 打开，T0 + 1 天追加旧消息 m-old，2026-05-31 追加新消息 m-new
  const seedMixed = async (tid: string) => {
    clockMs = T0
    const { conversationId } = await ib.openConversation({ tenantId: tid, channel: 'WEB', buyerHandle: `buyer-mixed-${tid}`, idempotencyKey: 'c1' })
    clockMs = T0 + DAY
    const old = await ib.appendMessage({ tenantId: tid, conversationId, sender: 'BUYER', body: BODY_OLD, idempotencyKey: 'm-old' })
    clockMs = Date.parse('2026-05-31T00:00:00.000Z')
    const fresh = await ib.appendMessage({ tenantId: tid, conversationId, sender: 'BUYER', body: BODY_NEW, idempotencyKey: 'm-new' })
    return { conversationId, oldId: old.messageId, newId: fresh.messageId }
  }

  it('C2 旧会话里有新消息：截止 2026-03-01 只删旧消息（purgedCount 1），会话外壳与新消息保留', async () => {
    const { conversationId, oldId, newId } = await seedMixed(TA)
    expect(listA()).toEqual([{ conversationId, buyerHandle: `buyer-mixed-${TA}`, messageCount: 2 }])
    const r = await purge(ib, TA, cutMar)
    expect(r.purgedCount).toBe(1)
    expect(listA()).toEqual([{ conversationId, buyerHandle: `buyer-mixed-${TA}`, messageCount: 1 }])
    const body = await exportA()
    expect(body).toContain(conversationId)
    expect(body).toContain(newId)
    expect(body).not.toContain(oldId)
    expect(body).not.toContain(BODY_OLD)
    expect((await purge(ib, TA, cutMar)).purgedCount).toBe(0)
  })

  it('C2 会话与全部消息都早于截止时间才删会话：截止 2026-06-01 删掉会话（列表为空，导出不含会话与消息）', async () => {
    const { conversationId, oldId, newId } = await seedMixed(TA)
    clockMs = T1
    const r = await purge(ib, TA, new Date(T1))
    expect(r.purgedCount).toBeGreaterThan(0)
    expect(listA()).toEqual([])
    const body = await exportA()
    for (const s of [conversationId, oldId, newId, `buyer-mixed-${TA}`, BODY_OLD, BODY_NEW]) expect(body).not.toContain(s)
    expect(await ib.hasAnyTenantData(TA)).toBe(true)
  })

  it('C2 消息时间取追加时注入时钟：会话 T0 打开、消息在 T1 追加；截止 T1 - 1 天保留消息，截止 T1 + 1 天才删', async () => {
    clockMs = T0
    const { conversationId } = await ib.openConversation({ tenantId: TA, channel: 'WEB', buyerHandle: 'buyer-clock', idempotencyKey: 'c-clock' })
    clockMs = T1
    const m = await ib.appendMessage({ tenantId: TA, conversationId, sender: 'AI', body: 'clock msg', idempotencyKey: 'm-clock' })
    // 截止在消息之前：会话本身旧但有未到期消息 → 一条都不删
    expect((await purge(ib, TA, new Date(T1 - DAY))).purgedCount).toBe(0)
    expect(listA()).toEqual([{ conversationId, buyerHandle: 'buyer-clock', messageCount: 1 }])
    expect(await exportA()).toContain(m.messageId)
    // 截止在消息之后（时钟也前进到那之后）：消息是按注入时钟 T1 打的时间戳，应被删，会话随之删除
    clockMs = T1 + 2 * DAY
    expect((await purge(ib, TA, new Date(T1 + DAY))).purgedCount).toBeGreaterThan(0)
    expect(listA()).toEqual([])
  })

  it('C2 跨租户：B 的同构会话（旧消息 + 新消息）在清理 A 后一条不动', async () => {
    await seedMixed(TA)
    const b = await seedMixed(TB)
    const bBefore = await exp(ib, TB)
    await purge(ib, TA, cutMar)
    expect((await exp(ib, TB)).sha256).toBe(bBefore.sha256)
    expect(ib.listConversations(TB)).toEqual([{ conversationId: b.conversationId, buyerHandle: `buyer-mixed-${TB}`, messageCount: 2 }])
  })

  it('C3 整个会话被清理后，重放 openConversation 原幂等键三次：deduplicated true、同一 conversationId、不重建会话', async () => {
    const { conversationId } = await seedMixed(TA)
    clockMs = T1
    await purge(ib, TA, new Date(T1))
    expect(listA()).toEqual([])
    const before = (await exp(ib, TA)).sha256
    for (let i = 0; i < 3; i++) {
      const again = await ib.openConversation({ tenantId: TA, channel: 'WEB', buyerHandle: `buyer-mixed-${TA}`, idempotencyKey: 'c1' })
      expect(again).toEqual({ conversationId, deduplicated: true })
    }
    expect(listA()).toEqual([])
    expect((await exp(ib, TA)).sha256).toBe(before)
    expect((await purge(ib, TA, new Date(T1))).purgedCount).toBe(0)
  })

  it('C3 整个会话被清理后，重放 appendMessage 原幂等键：deduplicated true、同一 messageId、不重建会话或消息', async () => {
    const { conversationId, oldId, newId } = await seedMixed(TA)
    clockMs = T1
    await purge(ib, TA, new Date(T1))
    const before = (await exp(ib, TA)).sha256
    for (let i = 0; i < 2; i++) {
      expect(await ib.appendMessage({ tenantId: TA, conversationId, sender: 'BUYER', body: BODY_OLD, idempotencyKey: 'm-old' })).toEqual({
        messageId: oldId,
        deduplicated: true,
      })
      expect(await ib.appendMessage({ tenantId: TA, conversationId, sender: 'BUYER', body: BODY_NEW, idempotencyKey: 'm-new' })).toEqual({
        messageId: newId,
        deduplicated: true,
      })
    }
    expect(listA()).toEqual([])
    expect((await exp(ib, TA)).sha256).toBe(before)
  })

  it('C3 只清了旧消息（会话保留）时，重放旧消息幂等键：deduplicated true，消息数不变、旧消息与正文不回到导出', async () => {
    const { conversationId, oldId } = await seedMixed(TA)
    await purge(ib, TA, cutMar)
    clockMs = T1
    for (let i = 0; i < 3; i++) {
      expect(await ib.appendMessage({ tenantId: TA, conversationId, sender: 'BUYER', body: BODY_OLD, idempotencyKey: 'm-old' })).toEqual({
        messageId: oldId,
        deduplicated: true,
      })
    }
    expect(listA()).toEqual([{ conversationId, buyerHandle: `buyer-mixed-${TA}`, messageCount: 1 }])
    const body = await exportA()
    expect(body).not.toContain(oldId)
    expect(body).not.toContain(BODY_OLD)
    // 新的幂等键照常写入
    const fresh = await ib.appendMessage({ tenantId: TA, conversationId, sender: 'AGENT', body: 'reply', idempotencyKey: 'm-reply' })
    expect(fresh.deduplicated).toBe(false)
    expect(listA()[0]?.messageCount).toBe(2)
  })

  it('C3 墓碑按租户隔离：A 的会话被清理后，B 用同一幂等键 c1 打开会话是新建（deduplicated false）', async () => {
    await seedMixed(TA)
    clockMs = T1
    await purge(ib, TA, new Date(T1))
    const b = await ib.openConversation({ tenantId: TB, channel: 'WEB', buyerHandle: 'buyer-b', idempotencyKey: 'c1' })
    expect(b.deduplicated).toBe(false)
    expect(ib.listConversations(TB).map((c) => c.buyerHandle)).toEqual(['buyer-b'])
    expect(listA()).toEqual([])
  })
})

describe('P3 纵深防御：olderThan 晚于适配器当前时钟 → invalid_input，什么都不删（9 个系统；builtin/sandbox）', () => {
  let clockMs = T0
  let s: PlatformAdapterSuite
  beforeEach(() => {
    clockMs = T0
    s = make<PlatformAdapterSuite>(createAdapterSuite, { signingSecret: 'fix-m-j5-d-retention-review-secret', now: (() => new Date(clockMs)) as Clock })
  })

  const SYSTEMS: readonly (readonly [string, (x: PlatformAdapterSuite) => TenantSystemLifecycle, (x: PlatformAdapterSuite) => Promise<unknown>])[] = [
    ['logto', (x) => x.auth, (x) => x.auth.createSession({ tenantId: TA, userId: 'user-p3', ttlSec: 3600 })],
    [
      'hyperswitch',
      (x) => x.payment,
      (x) =>
        x.payment.createHostedCheckout({
          tenantId: TA,
          requestId: 'req-p3',
          channel: 'HYPERSWITCH_PAYPAL',
          amountMinor: 5000,
          currency: 'USD',
          idempotencyKey: 'pay-p3',
        }),
    ],
    ['lago', (x) => x.billing, (x) => x.billing.creditTenantWallet({ tenantId: TA, currency: 'USD', amountMicros: 25_000_000n, idempotencyKey: 'credit-p3' })],
    [
      'langfuse',
      (x) => x.observability,
      (x) => x.observability.recordTrace({ tenantId: TA, traceName: 'trace-p3', model: 'deepseek-chat', redactedInput: '[REDACTED]', latencyMs: 10 }),
    ],
    [
      'litellm',
      (x) => x.modelGateway,
      (x) =>
        x.modelGateway.completeChat({
          tenantId: TA,
          taskKey: 'task-p3',
          primaryModel: 'deepseek-chat',
          fallbackModel: 'qwen-plus',
          dataLevel: 'INTERNAL',
          promptText: 'MOQ?',
        }),
    ],
    [
      'novu',
      (x) => x.notification,
      (x) =>
        x.notification.triggerWorkflow({ tenantId: TA, eventKey: 'inquiry.received', recipient: 'ops@example.com', channel: 'IN_APP', idempotencyKey: 'n-p3' }),
    ],
    ['chatwoot', (x) => x.inbox, (x) => x.inbox.openConversation({ tenantId: TA, channel: 'WEB', buyerHandle: 'buyer-p3', idempotencyKey: 'c-p3' })],
    [
      'trigger-dev',
      (x) => x.workflow,
      (x) => x.workflow.triggerTask({ tenantId: TA, workflowKey: 'site.generate', payload: { locale: 'en-US' }, idempotencyKey: 'wf-p3' }),
    ],
    [
      'umami',
      (x) => x.analytics,
      (x) => x.analytics.recordPageView({ tenantId: TA, siteId: 'site-p3', pathname: '/', visitorDailyHash: 'vh_p3', countryCode: 'DE' }),
    ],
  ]

  describe.each(SYSTEMS)('%s', (_k, pick, write) => {
    it('时钟在 T1，记录写于 T0：截止 T1 + 1 毫秒 / T1 + 1 天 / 十年后 都抛 invalid_input，导出不变；截止等于 T1 允许', async () => {
      await pick(s).provisionTenant(TA, `prov-p3-${TA}`)
      await write(s)
      clockMs = T1
      const before = await exp(pick(s), TA)
      for (const cutoff of [T1 + 1, T1 + DAY, T1 + 3650 * DAY]) {
        await expectAppErrorCode(purge(pick(s), TA, new Date(cutoff)), 'invalid_input')
      }
      const after = await exp(pick(s), TA)
      expect(after.sha256).toBe(before.sha256)
      expect(after.exportedCount).toBe(before.exportedCount)
      const ok = await purge(pick(s), TA, new Date(T1))
      expect(Number.isInteger(ok.purgedCount)).toBe(true)
    })
  })

  it('不传 now（默认真实时钟）：截止一小时后抛 invalid_input，会话不被删', async () => {
    const ib = make<Inbox>(createBuiltinInboxSyncAdapter)
    await ib.provisionTenant(TA, `prov-default-${TA}`)
    await ib.openConversation({ tenantId: TA, channel: 'WEB', buyerHandle: 'buyer-default', idempotencyKey: 'c-default' })
    await expectAppErrorCode(purge(ib, TA, new Date(Date.now() + 3_600_000)), 'invalid_input')
    expect(ib.listConversations(TA)).toHaveLength(1)
  })
})
