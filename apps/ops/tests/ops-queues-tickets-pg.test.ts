// @vitest-environment happy-dom
// OPS-QUEUES-TICKETS-PG（UI-OP-05 / P0）独立验收测试（J2-03 测试先行）：
// 1. 五队列 Tab 切换与真实计数（企业认证队列 / 举报与风控队列 / 商户支持工单 / 拒付争议队列 / 隐私与合规请求队列；未接真库诚实显示 — / 空队列，绝不造假数）；
// 2. 马来西亚工作时间（Asia/Kuala_Lumpur, UTC+8，周一至周五 09:00–18:00）跨夜、跨周末 SLA 剩余工作分钟数与超时三态（正常 / 即将超时 <=60 工作分钟 / 已超时）；
// 3. 工单并发乐观锁领取（expectedVersion）：并发双人领取仅首人成功，后者严格拒绝覆盖（already_claimed_conflict）并展示“该工单已由 <原处理人> 先行领取，保留原处理人”；
// 4. 完整工单处置流：回复商户、转交同事（必填接收人 + >=4 字原因）、等待商户补充（waiting_merchant）、结案（resolved 必填 >=4 字处理结果摘要，缺失返回 resolution_required；结案后严禁重开或再次回复/转交，返回 ticket_closed_immutable）；
// 5. 通知降级与重试（外部邮件未配置或发送失败时诚实标注“站内通知已写入，外部邮件未发出”并提供仅重试邮件通知动作）；
// 6. OverviewWorkbench 与 TicketDetailWorkbench 无缝集成、Tokens v2 零硬编码 hex 色值、全部交互控件 min-h-11（>=44px）、中英双语零混排且不泄漏内部代号。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { FiveQueuesPanel, TicketDispositionPanel } from '@/components/queues/five-queues-panel'
import {
  addMalaysiaBusinessMinutes,
  calculateElapsedMalaysiaBusinessMinutes,
  claimOpsTicket,
  computeFiveQueueCounts,
  computeMalaysiaSlaStatus,
  createOpsTicketRecord,
  createOpsTicketStore,
  markOpsTicketWaitingMerchant,
  OPS_FIVE_QUEUE_KEYS,
  reopenOpsTicket,
  replyOpsTicket,
  resolveOpsTicket,
  retryOpsTicketEmail,
  transferOpsTicket,
} from '@/components/queues/queues-tickets-model'
import { OverviewWorkbench } from '@/components/workbench/overview-tenants'
import { TicketDetailWorkbench } from '@/components/workbench/ticket-detail'

const here = dirname(fileURLToPath(import.meta.url))
const QUEUES_DIR = join(here, '../src/components/queues')

const STAFF_LIN_ID = 'e1000000-0000-4000-8000-000000000011'
const STAFF_CHEN_ID = 'e1000000-0000-4000-8000-000000000012'
const STAFF_WANG_ID = 'e1000000-0000-4000-8000-000000000013'

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('OPS-QUEUES-TICKETS-PG · 马来西亚工作时间（Asia/Kuala_Lumpur, UTC+8）SLA 纯函数计算', () => {
  it('准确跳过夜间非工作时段（18:00–次日 09:00）与周六日，精确计算剩余工作分钟数与正常 / 即将超时（<=60m）/ 已超时三态', () => {
    // 1. 跨夜：周二 2026-12-15 17:30 UTC+8 创建，目标 120 工作分钟 -> 周二耗用 30m，周三 09:00 起再耗 90m -> 截止周三 10:30 UTC+8
    const tue1730Kl = '2026-12-15T17:30:00+08:00'
    const dueOvernightIso = addMalaysiaBusinessMinutes(tue1730Kl, 120)
    expect(dueOvernightIso).toBe(new Date('2026-12-16T10:30:00+08:00').toISOString())

    // 周三凌晨 02:00 UTC+8（非工作时段）：仅消耗周二的 30m，剩余 90 工作分钟 -> normal
    const wed0200Ms = Date.parse('2026-12-16T02:00:00+08:00')
    expect(calculateElapsedMalaysiaBusinessMinutes(tue1730Kl, wed0200Ms)).toBe(30)
    const overnightNormal = computeMalaysiaSlaStatus({
      createdAt: tue1730Kl,
      targetBusinessMinutes: 120,
      nowMs: wed0200Ms,
    })
    expect(overnightNormal.state).toBe('normal')
    expect(overnightNormal.remainingBusinessMinutes).toBe(90)
    expect(overnightNormal.overdueBusinessMinutes).toBe(0)

    // 周三 09:30 UTC+8：刚好剩余 60 工作分钟（<=60 边界）-> expiring_soon
    const wed0930Ms = Date.parse('2026-12-16T09:30:00+08:00')
    const atSixtyBoundary = computeMalaysiaSlaStatus({
      createdAt: tue1730Kl,
      targetBusinessMinutes: 120,
      nowMs: wed0930Ms,
    })
    expect(atSixtyBoundary.state).toBe('expiring_soon')
    expect(atSixtyBoundary.remainingBusinessMinutes).toBe(60)

    // 2. 跨周末：周五 2026-12-18 16:30 UTC+8 创建，目标 240 工作分钟（4 工作小时）
    // 周五 16:30..18:00 消耗 90m；周六、周日全天 0m；下周一 2026-12-21 09:00..11:30 消耗 150m -> 截止周一 11:30 UTC+8
    const fri1630Kl = '2026-12-18T16:30:00+08:00'
    const dueWeekendIso = addMalaysiaBusinessMinutes(fri1630Kl, 240)
    expect(dueWeekendIso).toBe(new Date('2026-12-21T11:30:00+08:00').toISOString())

    // 周六下午 15:00 UTC+8 检查：仍剩余 150 工作分钟 -> normal
    const sat1500Ms = Date.parse('2026-12-19T15:00:00+08:00')
    expect(calculateElapsedMalaysiaBusinessMinutes(fri1630Kl, sat1500Ms)).toBe(90)
    const weekendNormal = computeMalaysiaSlaStatus({
      createdAt: fri1630Kl,
      targetBusinessMinutes: 240,
      nowMs: sat1500Ms,
    })
    expect(weekendNormal.state).toBe('normal')
    expect(weekendNormal.remainingBusinessMinutes).toBe(150)

    // 下周一 10:45 UTC+8 检查：剩余 45 工作分钟 -> expiring_soon
    const mon1045Ms = Date.parse('2026-12-21T10:45:00+08:00')
    const mondaySoon = computeMalaysiaSlaStatus({
      createdAt: fri1630Kl,
      targetBusinessMinutes: 240,
      nowMs: mon1045Ms,
    })
    expect(mondaySoon.state).toBe('expiring_soon')
    expect(mondaySoon.remainingBusinessMinutes).toBe(45)

    // 下周一 13:00 UTC+8 检查：已超时 90 工作分钟 -> overdue
    const mon1300Ms = Date.parse('2026-12-21T13:00:00+08:00')
    const mondayOverdue = computeMalaysiaSlaStatus({
      createdAt: fri1630Kl,
      targetBusinessMinutes: 240,
      nowMs: mon1300Ms,
    })
    expect(mondayOverdue.state).toBe('overdue')
    expect(mondayOverdue.remainingBusinessMinutes).toBe(-90)
    expect(mondayOverdue.overdueBusinessMinutes).toBe(90)
    expect(mondayOverdue.dueAtKlFormatted).toBe('2026-12-21 11:30:00 UTC+8')
  })
})

describe('OPS-QUEUES-TICKETS-PG · 五队列计数、并发乐观锁领取、结案终态不可变与邮件降级重试纯模型', () => {
  const baseNowMs = Date.parse('2026-12-15T10:00:00+08:00')

  it('未接真库时五队列全部诚实返回 —（null），已接真库时仅统计未结案（status !== resolved）真实条目数', () => {
    expect(OPS_FIVE_QUEUE_KEYS).toEqual(['kyb_verification', 'abuse_risk', 'merchant_support', 'chargeback_dispute', 'privacy_compliance'])

    const disconnected = computeFiveQueueCounts({ connected: false })
    for (const key of OPS_FIVE_QUEUE_KEYS) {
      expect(disconnected[key]).toEqual({ connected: false, count: null, badgeText: '—' })
    }

    const items = [
      createOpsTicketRecord({
        ticketId: 'kyb-101',
        tenantId: 'tnt-01',
        queue: 'kyb_verification',
        subject: '马来西亚灯饰制造主体核验例外',
        createdAt: '2026-12-15T09:15:00+08:00',
      }),
      createOpsTicketRecord({
        ticketId: 'sup-201',
        tenantId: 'tnt-01',
        queue: 'merchant_support',
        subject: '自定义域名 DNS 解析排障咨询',
        createdAt: '2026-12-15T09:30:00+08:00',
      }),
      createOpsTicketRecord({
        ticketId: 'sup-202-closed',
        tenantId: 'tnt-02',
        queue: 'merchant_support',
        subject: '历史已结案工单不计入待办计数',
        createdAt: '2026-12-14T10:00:00+08:00',
        status: 'resolved',
      }),
      createOpsTicketRecord({
        ticketId: 'cb-301',
        tenantId: 'tnt-02',
        queue: 'chargeback_dispute',
        subject: '跨境订单物流签收凭证核验',
        createdAt: '2026-12-15T09:40:00+08:00',
      }),
    ]

    const liveCounts = computeFiveQueueCounts({ connected: true, items })
    expect(liveCounts.kyb_verification).toEqual({ connected: true, count: 1, badgeText: '1' })
    expect(liveCounts.abuse_risk).toEqual({ connected: true, count: 0, badgeText: '0' })
    expect(liveCounts.merchant_support).toEqual({ connected: true, count: 1, badgeText: '1' })
    expect(liveCounts.chargeback_dispute).toEqual({ connected: true, count: 1, badgeText: '1' })
    expect(liveCounts.privacy_compliance).toEqual({ connected: true, count: 0, badgeText: '0' })
  })

  it('并发乐观锁领取：两人同时携带 expectedVersion=1 领取同一工单时，仅首人成功，后者返回 already_claimed_conflict 且保留原处理人', () => {
    const initial = createOpsTicketRecord({
      ticketId: 'tkt-race-01',
      tenantId: 'tnt-alpha',
      queue: 'merchant_support',
      subject: '商户域名证书签发超时咨询',
      createdAt: '2026-12-15T09:30:00+08:00',
    })
    expect(initial.version).toBe(1)
    expect(initial.assigneeStaffId).toBeNull()

    const store = createOpsTicketStore(initial)
    // 两位坐席在同一时刻读取到 version = 1
    const readByLin = store.getSnapshot()
    const readByChen = store.getSnapshot()
    expect(readByLin.version).toBe(1)
    expect(readByChen.version).toBe(1)

    const firstClaim = store.claim({
      staffId: STAFF_LIN_ID,
      staffDisplayName: '林客服',
      expectedVersion: readByLin.version,
      nowMs: baseNowMs + 5_000,
    })
    expect(firstClaim.ok).toBe(true)
    if (!firstClaim.ok) throw new Error('expected first claim ok')
    expect(firstClaim.ticket.version).toBe(2)
    expect(firstClaim.ticket.status).toBe('in_progress')
    expect(firstClaim.ticket.assigneeStaffId).toBe(STAFF_LIN_ID)
    expect(firstClaim.ticket.assigneeDisplayName).toBe('林客服')

    // 第二位坐席携带过期的 expectedVersion=1 提交，甚至尝试携带最新 version=2 抢单，均被严格拦截并保留林客服
    const secondStaleClaim = store.claim({
      staffId: STAFF_CHEN_ID,
      staffDisplayName: '陈专员',
      expectedVersion: readByChen.version,
      nowMs: baseNowMs + 6_000,
    })
    expect(secondStaleClaim.ok).toBe(false)
    if (secondStaleClaim.ok) throw new Error('expected conflict')
    expect(secondStaleClaim.errorCode).toBe('already_claimed_conflict')
    expect(secondStaleClaim.holderStaffId).toBe(STAFF_LIN_ID)
    expect(secondStaleClaim.holderDisplayName).toBe('林客服')
    expect(secondStaleClaim.currentTicket.assigneeStaffId).toBe(STAFF_LIN_ID)

    const secondFreshVersionAttempt = claimOpsTicket(store.getSnapshot(), {
      staffId: STAFF_CHEN_ID,
      staffDisplayName: '陈专员',
      expectedVersion: 2,
      nowMs: baseNowMs + 7_000,
    })
    expect(secondFreshVersionAttempt.ok).toBe(false)
    if (secondFreshVersionAttempt.ok) throw new Error('expected conflict on existing assignee')
    expect(secondFreshVersionAttempt.errorCode).toBe('already_claimed_conflict')
    expect(store.getSnapshot().assigneeStaffId).toBe(STAFF_LIN_ID)
    expect(store.getSnapshot().assigneeDisplayName).toBe('林客服')
  })

  it('完整处置流：回复降级与邮件单通道重试、转交必填接收人与>=4字原因、等待商户补充、结案缺摘要返回 resolution_required、结案后严格禁止重开与修改（ticket_closed_immutable）', () => {
    let ticket = createOpsTicketRecord({
      ticketId: 'tkt-flow-01',
      tenantId: 'tnt-beta',
      queue: 'merchant_support',
      subject: '询盘通知邮箱未收到提醒排查',
      createdAt: '2026-12-15T09:10:00+08:00',
    })

    // 1. 领取工单
    const claimed = claimOpsTicket(ticket, {
      staffId: STAFF_LIN_ID,
      staffDisplayName: '林客服',
      expectedVersion: ticket.version,
      nowMs: baseNowMs,
    })
    if (!claimed.ok) throw new Error('claim failed')
    ticket = claimed.ticket

    // 2. 回复商户（外部邮件未配置 -> 站内已写入 + 外部邮件降级态）
    expect(
      replyOpsTicket(ticket, {
        actorStaffId: STAFF_LIN_ID,
        replyBody: '   ',
        nowMs: baseNowMs + 10_000,
      }),
    ).toMatchObject({ ok: false, errorCode: 'reply_body_required' })

    const replied = replyOpsTicket(ticket, {
      actorStaffId: STAFF_LIN_ID,
      actorDisplayName: '林客服',
      replyBody: '已核查站点域名退信日志，请补充当前收件邮箱域名以协助白名单验证。',
      emailChannelMode: 'unconfigured',
      nowMs: baseNowMs + 20_000,
    })
    if (!replied.ok) throw new Error('reply failed')
    ticket = replied.ticket
    expect(ticket.status).toBe('replied')
    expect(ticket.inAppNotificationWritten).toBe(true)
    expect(ticket.emailNotificationState).toBe('degraded_unconfigured')

    // 仅重试邮件通知：首次通道故障仍保持降级，恢复配置后重试转为 sent，不改变工单回复与状态
    const retryFailed = retryOpsTicketEmail(ticket, {
      actorStaffId: STAFF_LIN_ID,
      emailChannelMode: 'send_failed',
      nowMs: baseNowMs + 30_000,
    })
    if (!retryFailed.ok) throw new Error('retry failed')
    ticket = retryFailed.ticket
    expect(ticket.emailNotificationState).toBe('degraded_send_failed')
    expect(ticket.emailRetryCount).toBe(1)

    const retrySucceeded = retryOpsTicketEmail(ticket, {
      actorStaffId: STAFF_LIN_ID,
      emailChannelMode: 'configured_ok',
      nowMs: baseNowMs + 40_000,
    })
    if (!retrySucceeded.ok) throw new Error('retry ok failed')
    ticket = retrySucceeded.ticket
    expect(ticket.emailNotificationState).toBe('sent')
    expect(ticket.emailRetryCount).toBe(2)
    expect(ticket.status).toBe('replied')

    // 3. 转交同事：校验接收人必填与 >=4 字原因
    expect(
      transferOpsTicket(ticket, {
        actorStaffId: STAFF_LIN_ID,
        targetStaffId: '  ',
        reason: '需邮件网关工程组进一步核查',
        nowMs: baseNowMs + 50_000,
      }),
    ).toMatchObject({ ok: false, errorCode: 'transfer_target_required' })

    expect(
      transferOpsTicket(ticket, {
        actorStaffId: STAFF_LIN_ID,
        targetStaffId: STAFF_WANG_ID,
        targetDisplayName: '王工程师',
        reason: '转交',
        nowMs: baseNowMs + 50_000,
      }),
    ).toMatchObject({ ok: false, errorCode: 'transfer_reason_too_short' })

    const transferred = transferOpsTicket(ticket, {
      actorStaffId: STAFF_LIN_ID,
      actorDisplayName: '林客服',
      targetStaffId: STAFF_WANG_ID,
      targetDisplayName: '王工程师',
      reason: '涉及外部邮件通道退信，转交基础设施组核查',
      nowMs: baseNowMs + 60_000,
    })
    if (!transferred.ok) throw new Error('transfer failed')
    ticket = transferred.ticket
    expect(ticket.assigneeStaffId).toBe(STAFF_WANG_ID)
    expect(ticket.assigneeDisplayName).toBe('王工程师')
    expect(ticket.status).toBe('in_progress')

    // 4. 等待商户补充（waiting_merchant）
    const waiting = markOpsTicketWaitingMerchant(ticket, {
      actorStaffId: STAFF_WANG_ID,
      actorDisplayName: '王工程师',
      note: '请商户确认已在企业邮局放行平台发件域名。',
      nowMs: baseNowMs + 70_000,
    })
    if (!waiting.ok) throw new Error('waiting failed')
    ticket = waiting.ticket
    expect(ticket.status).toBe('waiting_merchant')

    // 5. 结案：缺少或短于 4 字处理结果摘要必须严格拒绝并返回 resolution_required
    for (const badSummary of ['', '   ', '已处理', 'ok']) {
      const rejected = resolveOpsTicket(ticket, {
        actorStaffId: STAFF_WANG_ID,
        resolutionSummary: badSummary,
        nowMs: baseNowMs + 80_000,
      })
      expect(rejected).toMatchObject({ ok: false, errorCode: 'resolution_required' })
    }

    const resolved = resolveOpsTicket(ticket, {
      actorStaffId: STAFF_WANG_ID,
      actorDisplayName: '王工程师',
      resolutionSummary: '商户企业邮箱已完成发件域白名单放行，实测询盘提醒投递恢复正常，予以结案。',
      emailChannelMode: 'configured_ok',
      nowMs: baseNowMs + 90_000,
    })
    if (!resolved.ok) throw new Error('resolve failed')
    ticket = resolved.ticket
    expect(ticket.status).toBe('resolved')
    expect(ticket.resolvedByStaffId).toBe(STAFF_WANG_ID)
    expect(ticket.resolvedAt).toBeTruthy()

    // 6. 结案终态（resolved）不可重开、不可再次回复、不可再次转交、不可切回等待商户、不可再次领取 -> 一律返回 ticket_closed_immutable
    expect(reopenOpsTicket(ticket, { actorStaffId: STAFF_WANG_ID, reason: '尝试重开已结案工单' })).toMatchObject({
      ok: false,
      errorCode: 'ticket_closed_immutable',
    })
    expect(
      replyOpsTicket(ticket, {
        actorStaffId: STAFF_WANG_ID,
        replyBody: '结案后尝试追加回复',
      }),
    ).toMatchObject({ ok: false, errorCode: 'ticket_closed_immutable' })
    expect(
      transferOpsTicket(ticket, {
        actorStaffId: STAFF_WANG_ID,
        targetStaffId: STAFF_LIN_ID,
        reason: '结案后尝试重新转交其他同事',
      }),
    ).toMatchObject({ ok: false, errorCode: 'ticket_closed_immutable' })
    expect(
      markOpsTicketWaitingMerchant(ticket, {
        actorStaffId: STAFF_WANG_ID,
        note: '结案后尝试改回待补充',
      }),
    ).toMatchObject({ ok: false, errorCode: 'ticket_closed_immutable' })
    expect(
      claimOpsTicket(ticket, {
        staffId: STAFF_CHEN_ID,
        staffDisplayName: '陈专员',
        expectedVersion: ticket.version,
      }),
    ).toMatchObject({ ok: false, errorCode: 'ticket_closed_immutable' })
    expect(
      resolveOpsTicket(ticket, {
        actorStaffId: STAFF_WANG_ID,
        resolutionSummary: '尝试覆盖已写入的结案摘要文本',
      }),
    ).toMatchObject({ ok: false, errorCode: 'ticket_closed_immutable' })
  })
})

describe('OPS-QUEUES-TICKETS-PG · UI 组件交互、OverviewWorkbench / TicketDetailWorkbench 集成与无障碍校验', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('OverviewWorkbench 集成五队列面板：未连接真库时五队列徽标均为 —，连接后展示真实计数与马来西亚工作时 SLA 状态并支持 Tab 切换', async () => {
    // 1. 未连接真库：全部 5 个 Tab 计数均为 —，无假数字
    await act(async () => root.render(h(StrictMode, null, h(OverviewWorkbench, { wb: zhCN.workbench, locale: 'zh-CN' }))))
    expect(host.querySelector('[data-five-queues-panel]')).not.toBeNull()
    for (const key of OPS_FIVE_QUEUE_KEYS) {
      const countBadge = host.querySelector(`[data-five-queue-count="${key}"]`)
      expect(countBadge, `缺少五队列计数徽标 ${key}`).not.toBeNull()
      expect(countBadge?.textContent?.trim()).toBe('—')
    }

    // 2. 传入真实队列快照：验证五队列计数、跨周末 SLA 状态徽标与 Tab 切换
    const nowMs = Date.parse('2026-12-21T10:50:00+08:00') // 周一 10:50 UTC+8
    const liveQueueItems = [
      createOpsTicketRecord({
        ticketId: 'kyb-live-01',
        tenantId: 'tnt-my-01',
        queue: 'kyb_verification',
        subject: '吉隆坡灯具出口商主体复核',
        createdAt: '2026-12-18T16:30:00+08:00', // 周五 16:30 + 240m -> 周一 11:30 截止（剩 40m -> expiring_soon）
        slaTargetBusinessMinutes: 240,
      }),
      createOpsTicketRecord({
        ticketId: 'sup-live-01',
        tenantId: 'tnt-my-02',
        queue: 'merchant_support',
        subject: '产品图册多语种编译排障',
        createdAt: '2026-12-18T10:00:00+08:00', // 周五 10:00 + 240m -> 周五 14:00 截止（已超时 -> overdue）
        slaTargetBusinessMinutes: 240,
      }),
      createOpsTicketRecord({
        ticketId: 'sup-live-02',
        tenantId: 'tnt-my-03',
        queue: 'merchant_support',
        subject: '询盘表单自定义字段咨询',
        createdAt: '2026-12-21T09:30:00+08:00', // 周一 09:30 + 540m -> 正常（normal）
        slaTargetBusinessMinutes: 540,
      }),
    ]

    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(OverviewWorkbench, {
            wb: zhCN.workbench,
            locale: 'zh-CN',
            queueItems: liveQueueItems,
            nowMs,
          }),
        ),
      ),
    )

    expect(host.querySelector('[data-five-queue-count="kyb_verification"]')?.textContent?.trim()).toBe('1')
    expect(host.querySelector('[data-five-queue-count="abuse_risk"]')?.textContent?.trim()).toBe('0')
    expect(host.querySelector('[data-five-queue-count="merchant_support"]')?.textContent?.trim()).toBe('2')
    expect(host.querySelector('[data-five-queue-count="chargeback_dispute"]')?.textContent?.trim()).toBe('0')
    expect(host.querySelector('[data-five-queue-count="privacy_compliance"]')?.textContent?.trim()).toBe('0')
    expect(host.querySelector('[data-queue-item-sla-state="expiring_soon"]')).not.toBeNull()

    const supportTab = host.querySelector<HTMLButtonElement>('button[data-five-queue-tab="merchant_support"]')
    expect(supportTab?.getAttribute('aria-pressed')).toBe('false')
    await act(async () => supportTab?.click())
    expect(supportTab?.getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelector('[data-five-queue-active="merchant_support"]')).not.toBeNull()
    expect(host.querySelector('[data-queue-item-sla-state="overdue"]')).not.toBeNull()
    expect(host.querySelector('[data-queue-item-sla-state="normal"]')).not.toBeNull()
  })

  it('TicketDetailWorkbench 并发乐观锁冲突界面提示、结案缺摘要拦截聚焦、结案终态锁定与邮件未发出降级重试闭环', async () => {
    const initialTicket = createOpsTicketRecord({
      ticketId: 'tkt-ui-43',
      tenantId: 'tnt-alpha-01',
      queue: 'merchant_support',
      subject: '商户邮箱通知未送达核查',
      createdAt: '2026-12-15T09:15:00+08:00',
      slaTargetBusinessMinutes: 540,
    })
    const sharedStore = createOpsTicketStore(initialTicket)

    // 陈专员打开工单详情时读取到 version=1
    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(TicketDetailWorkbench, {
            ticketId: 'tkt-ui-43',
            locale: 'zh-CN',
            tenantId: 'tnt-alpha-01',
            ticketStore: sharedStore,
            currentStaffId: STAFF_CHEN_ID,
            currentStaffDisplayName: '陈专员',
            emailChannelMode: 'send_failed',
            nowMs: Date.parse('2026-12-15T10:30:00+08:00'),
          }),
        ),
      ),
    )

    expect(host.querySelector('[data-ticket-disposition-panel="tkt-ui-43"]')).not.toBeNull()
    expect(host.querySelector('[data-ticket-sla-state="normal"]')).not.toBeNull()

    // 林客服在另一终端先行以 expectedVersion=1 领取成功
    const linClaim = sharedStore.claim({
      staffId: STAFF_LIN_ID,
      staffDisplayName: '林客服',
      expectedVersion: 1,
      nowMs: Date.parse('2026-12-15T10:31:00+08:00'),
    })
    expect(linClaim.ok).toBe(true)

    // 陈专员随后点击领取 -> 乐观锁版本冲突，界面必须清晰呈现“该工单已由 林客服 先行领取，保留原处理人”
    const claimBtn = host.querySelector<HTMLButtonElement>('button[data-ticket-disposition-action="claim"]')
    expect(claimBtn).not.toBeNull()
    await act(async () => claimBtn?.click())

    const conflictAlert = host.querySelector<HTMLElement>('[data-ticket-claim-conflict]')
    expect(conflictAlert).not.toBeNull()
    expect(conflictAlert?.getAttribute('role')).toBe('alert')
    expect(conflictAlert?.textContent).toContain('该工单已由 林客服 先行领取，保留原处理人')

    // 回复商户（当前邮件通道为 send_failed）-> 写入站内通知并展示“站内通知已写入，外部邮件未发出”降级告警
    const replyTextarea = host.querySelector<HTMLTextAreaElement>('textarea[name="dispositionReplyBody"]')
    const replySubmit = host.querySelector<HTMLButtonElement>('button[data-ticket-disposition-action="submit-reply"]')
    expect(replyTextarea).not.toBeNull()
    expect(replySubmit).not.toBeNull()

    await act(async () => {
      if (replyTextarea) setControlValue(replyTextarea, '已为您在站内同步排查指引，请核对邮件网关退信设置。')
    })
    await act(async () => replySubmit?.click())

    expect(host.querySelector('[data-ticket-lifecycle-status="replied"]')).not.toBeNull()
    const degradedAlert = host.querySelector<HTMLElement>('[data-ticket-email-degraded]')
    expect(degradedAlert).not.toBeNull()
    expect(degradedAlert?.textContent).toContain('站内通知已写入，外部邮件未发出')

    // 外部邮件通道恢复后点击“仅重试邮件通知” -> 邮件补发成功，降级告警消除且不产生重复工单回复
    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(TicketDetailWorkbench, {
            ticketId: 'tkt-ui-43',
            locale: 'zh-CN',
            tenantId: 'tnt-alpha-01',
            ticketStore: sharedStore,
            currentStaffId: STAFF_LIN_ID,
            currentStaffDisplayName: '林客服',
            emailChannelMode: 'configured_ok',
            nowMs: Date.parse('2026-12-15T10:35:00+08:00'),
          }),
        ),
      ),
    )
    const retryOnlyBtn = host.querySelector<HTMLButtonElement>('button[data-ticket-disposition-action="retry-email-only"]')
    expect(retryOnlyBtn).not.toBeNull()
    await act(async () => retryOnlyBtn?.click())
    expect(host.querySelector('[data-ticket-email-degraded]')).toBeNull()
    expect(sharedStore.getSnapshot().emailNotificationState).toBe('sent')

    // 切换到结案模式：未填处理结果摘要直接提交 -> 严格拦截（aria-invalid="true"）并将焦点移至结案摘要输入框
    const resolveModeBtn = host.querySelector<HTMLButtonElement>('button[data-disposition-mode="resolve"]')
    expect(resolveModeBtn).not.toBeNull()
    await act(async () => resolveModeBtn?.click())

    const resolutionInput = host.querySelector<HTMLTextAreaElement>('textarea[name="resolutionSummary"]')
    const resolveSubmit = host.querySelector<HTMLButtonElement>('button[data-ticket-disposition-action="submit-resolve"]')
    expect(resolutionInput).not.toBeNull()
    expect(resolveSubmit).not.toBeNull()

    await act(async () => {
      resolveSubmit?.focus()
      resolveSubmit?.click()
    })
    expect(sharedStore.getSnapshot().status).toBe('replied')
    expect(resolutionInput?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(resolutionInput)

    // 填写 >=4 字处理结果摘要并提交结案 -> 进入 resolved 终态
    await act(async () => {
      if (resolutionInput) setControlValue(resolutionInput, '已协助商户完成企业邮箱域名白名单配置，确认通知恢复正常，准予结案。')
    })
    await act(async () => resolveSubmit?.click())
    expect(sharedStore.getSnapshot().status).toBe('resolved')
    expect(host.querySelector('[data-ticket-lifecycle-status="resolved"]')).not.toBeNull()

    // 结案终态尝试点击重开按钮 -> 保持 aria-disabled="true"、状态仍为 resolved 且展示不可重开告警
    const reopenBtn = host.querySelector<HTMLButtonElement>('button[data-ticket-disposition-action="reopen"]')
    expect(reopenBtn).not.toBeNull()
    expect(reopenBtn?.getAttribute('aria-disabled')).toBe('true')
    await act(async () => reopenBtn?.click())
    expect(sharedStore.getSnapshot().status).toBe('resolved')
    expect(host.querySelector('[data-ticket-immutable-alert]')?.getAttribute('role')).toBe('alert')
  })

  it('Tokens v2 零硬编码 hex 色值、全交互控件 min-h-11（>=44px）、中英双语键集对称零混排且不泄漏内部代号', () => {
    expect(existsSync(QUEUES_DIR)).toBe(true)
    const files = readdirSync(QUEUES_DIR)
    expect(files).toEqual(expect.arrayContaining(['queues-tickets-model.ts', 'five-queues-panel.tsx', 'messages.zh-CN.json', 'messages.en.json']))

    // 1. 模块全部源码与文案文件零硬编码 hex 色值
    for (const file of files) {
      const content = readFileSync(join(QUEUES_DIR, file), 'utf8')
      expect(content, `${file} 严禁硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }

    // 2. 双语文案键集完全对称、英文零中文、且中英文均不泄漏 UI-OP-05 / O11 / O43 / O43.CLAIM / B-008 等内部编号
    const zh = JSON.parse(readFileSync(join(QUEUES_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const enCopy = JSON.parse(readFileSync(join(QUEUES_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
    const flatten = (obj: Record<string, unknown>, prefix = ''): Record<string, string> => {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(obj)) {
        const key = prefix ? `${prefix}.${k}` : k
        if (typeof v === 'string') out[key] = v
        else if (v && typeof v === 'object') Object.assign(out, flatten(v as Record<string, unknown>, key))
      }
      return out
    }
    const fz = flatten(zh)
    const fe = flatten(enCopy)
    expect(Object.keys(fz).sort()).toEqual(Object.keys(fe).sort())

    const internalLeakRe = /\b(?:UI-OP-\d+[a-z]?|O11(?:\.\d+)?|O43(?:\.[A-Z0-9]+)?|B-\d{3}|R-\d{3}|OPS-QUEUES-TICKETS-PG)\b|模拟|联调原型|prototype|mocked/i

    for (const [k, v] of Object.entries(fz)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `中文文案禁止泄漏内部代号：${k}`).not.toMatch(internalLeakRe)
    }
    for (const [k, v] of Object.entries(fe)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案禁止包含中文字符：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `英文文案禁止泄漏内部代号：${k}`).not.toMatch(internalLeakRe)
    }

    // 3. 渲染 FiveQueuesPanel 与 TicketDispositionPanel（zh-CN + en）检查全部交互控件 min-h-11（>=44px）与英文零中文混排
    const sampleTicket = createOpsTicketRecord({
      ticketId: 'tkt-a11y-01',
      tenantId: 'tnt-01',
      queue: 'merchant_support',
      subject: 'DNS verification timeout check',
      createdAt: '2026-12-15T09:30:00+08:00',
      emailNotificationState: 'degraded_unconfigured',
    })

    for (const locale of ['zh-CN', 'en'] as const) {
      const container = document.createElement('div')
      container.innerHTML =
        renderToStaticMarkup(
          h(FiveQueuesPanel, {
            locale,
            isLiveConnected: true,
            items: [sampleTicket],
            nowMs: Date.parse('2026-12-15T10:00:00+08:00'),
          }),
        ) +
        renderToStaticMarkup(
          h(TicketDispositionPanel, {
            locale,
            ticketId: sampleTicket.ticketId,
            initialTicket: { ...sampleTicket, inAppNotificationWritten: true },
            currentStaffId: STAFF_LIN_ID,
            currentStaffDisplayName: locale === 'en' ? 'Agent Lin' : '林客服',
            nowMs: Date.parse('2026-12-15T10:00:00+08:00'),
          }),
        )

      expect(container.textContent ?? '').not.toMatch(internalLeakRe)
      if (locale === 'en') {
        expect(container.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
        const enOverview = renderToStaticMarkup(h(OverviewWorkbench, { wb: en.workbench, locale: 'en' }))
        expect(enOverview).not.toMatch(/[\u4e00-\u9fff]/)
      }

      const controls = Array.from(container.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="radio"]):not([type="checkbox"])'))
      expect(controls.length).toBeGreaterThanOrEqual(8)
      for (const ctrl of controls) {
        expect(ctrl.className, `${locale} 控件 <${ctrl.tagName.toLowerCase()}> 必须具备 min-h-11`).toContain('min-h-11')
      }
    }
  })
})
