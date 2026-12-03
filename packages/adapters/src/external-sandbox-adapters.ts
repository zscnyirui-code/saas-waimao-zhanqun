// FRZ-06 / ADR-0003：外部云与付费账号服务的确定性 sandbox 适配器实现
// 覆盖：Cloudflare Turnstile (turnstile)、即时通讯渠道 (messaging_channels)、视频生成模型 (video_model)。

import { AppError } from '@platform/core'
import { assertValidTenantId, buildTenantExport, createTenantOrgTracker, noRetentionPurge, sha256Hex } from './guards.ts'
import type { MessagingChannelAdapter, TurnstileCaptchaAdapter, VideoGenerationAdapter } from './types.ts'

// ---------------------------------------------------------------- 1. TurnstileCaptchaAdapter (sandbox)

export function createSandboxTurnstileAdapter(): TurnstileCaptchaAdapter {
  const orgs = createTenantOrgTracker('turnstile')
  const verificationsByTenant = new Map<string, number>()

  return {
    systemCode: 'turnstile',
    impl: 'sandbox',
    sandbox: true,
    replaceGuide:
      '切换至生产 Cloudflare Turnstile 时：实现 createCloudLiveTurnstileAdapter 调用 challenges.cloudflare.com/turnstile/v0/siteverify 并注入 TURNSTILE_SECRET_KEY。',

    async provisionTenant(tenantId: string, idempotencyKey: string) {
      return { externalOrgId: orgs.provision(tenantId, idempotencyKey) }
    },

    async suspendTenant(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      orgs.suspend(tenantId)
    },

    async purgeTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      let deletedCount = orgs.purge(tenantId)
      const count = verificationsByTenant.get(tenantId) ?? 0
      if (verificationsByTenant.delete(tenantId)) {
        deletedCount += count
      }
      return {
        deletedCount,
        proofId: `proof-turnstile-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
      }
    },

    async purgeExpiredTenantData(rawTenantId: string, olderThan: Date) {
      return noRetentionPurge(this.systemCode, rawTenantId, olderThan)
    },

    async exportTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      const records: unknown[] = []
      const org = orgs.orgRecord(tenantId)
      if (org) records.push({ kind: 'org', tenantId, externalOrgId: org.externalOrgId })
      const n = verificationsByTenant.get(tenantId)
      if (n !== undefined) records.push({ kind: 'verification_counter', tenantId, count: n })
      return buildTenantExport('turnstile', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) return true
      return (verificationsByTenant.get(tenantId) ?? 0) > 0
    },

    async verifyToken(input: { tenantId: string; token: string; remoteAction?: string }) {
      const tid = assertValidTenantId(input.tenantId)
      orgs.assertActive(tid)
      verificationsByTenant.set(tid, (verificationsByTenant.get(tid) ?? 0) + 1)
      const trimmed = input.token.trim()
      const verified = trimmed.length > 0 && trimmed !== 'fail-bot-token'
      const challengeId = `sbx-ts-${sha256Hex(`${tid}:${trimmed}:${input.remoteAction ?? ''}`).slice(0, 14)}`
      return {
        verified,
        sandbox: true,
        challengeId,
      }
    },
  }
}

// ---------------------------------------------------------------- 2. MessagingChannelAdapter (WhatsApp / Telegram / WeChat sandbox)

interface SentChannelRecord {
  readonly deliveryId: string
  readonly tenantId: string
  readonly channel: string
  readonly recipientHandle: string
  readonly sandbox: boolean
}

export function createSandboxMessagingAdapter(): MessagingChannelAdapter {
  const orgs = createTenantOrgTracker('messaging_channels')
  const sentByTenant = new Map<string, SentChannelRecord[]>()
  const idemMap = new Map<string, SentChannelRecord>()

  return {
    systemCode: 'messaging_channels',
    impl: 'sandbox',
    sandbox: true,
    replaceGuide:
      '切换至真实外部消息通道时：分别对接 Meta WhatsApp Cloud API、Telegram Bot API 与微信企业服务通知接口，凭证按 RESTRICTED 密文存储并在 createAdapterSuite 切换为 cloud_live。',

    async provisionTenant(tenantId: string, idempotencyKey: string) {
      return { externalOrgId: orgs.provision(tenantId, idempotencyKey) }
    },

    async suspendTenant(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      orgs.suspend(tenantId)
    },

    async purgeTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      let deletedCount = orgs.purge(tenantId)
      const list = sentByTenant.get(tenantId)
      if (list) {
        deletedCount += list.length
        sentByTenant.delete(tenantId)
      }
      const prefix = `${tenantId}\0`
      for (const k of [...idemMap.keys()]) {
        if (k.startsWith(prefix)) idemMap.delete(k)
      }
      return {
        deletedCount,
        proofId: `proof-messaging-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
      }
    },

    async purgeExpiredTenantData(rawTenantId: string, olderThan: Date) {
      return noRetentionPurge(this.systemCode, rawTenantId, olderThan)
    },

    async exportTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      const records: unknown[] = []
      const org = orgs.orgRecord(tenantId)
      if (org) records.push({ kind: 'org', tenantId, externalOrgId: org.externalOrgId })
      for (const m of sentByTenant.get(tenantId) ?? []) records.push({ kind: 'message', ...m })
      return buildTenantExport('messaging_channels', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) return true
      return (sentByTenant.get(tenantId)?.length ?? 0) > 0
    },

    async sendChannelMessage(input: {
      tenantId: string
      channel: 'WHATSAPP' | 'TELEGRAM' | 'WECHAT'
      recipientHandle: string
      text: string
      within24hWindow?: boolean
      isApprovedTemplate?: boolean
      idempotencyKey: string
    }) {
      const tid = assertValidTenantId(input.tenantId)
      orgs.assertActive(tid)
      if (!input.recipientHandle.trim() || !input.idempotencyKey.trim()) {
        throw new AppError('invalid_input', '消息接收方与幂等键不能为空')
      }
      if (input.channel === 'WHATSAPP' && input.within24hWindow === false && !input.isApprovedTemplate) {
        throw new AppError('precondition_failed', 'WhatsApp 超过 24 小时会话窗口时必须使用已审核模板消息')
      }
      const idemKey = `${tid}\0${input.idempotencyKey}`
      const existing = idemMap.get(idemKey)
      if (existing) {
        return {
          deliveryId: existing.deliveryId,
          deduplicated: true,
          sandbox: true,
        }
      }
      const deliveryId = `sbx-im-${sha256Hex(`${tid}:${input.channel}:${input.idempotencyKey}`).slice(0, 14)}`
      const rec: SentChannelRecord = {
        deliveryId,
        tenantId: tid,
        channel: input.channel,
        recipientHandle: input.recipientHandle.trim(),
        sandbox: true,
      }
      idemMap.set(idemKey, rec)
      let list = sentByTenant.get(tid)
      if (!list) {
        list = []
        sentByTenant.set(tid, list)
      }
      list.push(rec)
      return {
        deliveryId,
        deduplicated: false,
        sandbox: true,
      }
    },

    listSentMessages(tenantId: string) {
      const list = sentByTenant.get(tenantId)
      if (!list) return []
      return list.map(({ deliveryId, channel, recipientHandle, sandbox }) => ({
        deliveryId,
        channel,
        recipientHandle,
        sandbox,
      }))
    },
  }
}

// ---------------------------------------------------------------- 3. VideoGenerationAdapter (sandbox)

interface StoredVideoJob {
  readonly jobId: string
  readonly tenantId: string
  readonly status: 'SUCCEEDED'
  readonly durationSec: number
  readonly previewAssetKey: string
  readonly sandbox: boolean
}

export function createSandboxVideoModelAdapter(): VideoGenerationAdapter {
  const orgs = createTenantOrgTracker('video_model')
  const jobsById = new Map<string, StoredVideoJob>()
  const jobIdem = new Map<string, StoredVideoJob>()

  return {
    systemCode: 'video_model',
    impl: 'sandbox',
    sandbox: true,
    replaceGuide:
      '切换至真实视频生成模型服务时：在 createCloudLiveVideoModelAdapter 中对接供应商异步渲染任务 API 与对象存储转存回调，配置 VIDEO_MODEL_API_KEY。',

    async provisionTenant(tenantId: string, idempotencyKey: string) {
      return { externalOrgId: orgs.provision(tenantId, idempotencyKey) }
    },

    async suspendTenant(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      orgs.suspend(tenantId)
    },

    async purgeTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      let deletedCount = orgs.purge(tenantId)
      for (const [jid, job] of [...jobsById.entries()]) {
        if (job.tenantId === tenantId) {
          jobsById.delete(jid)
          deletedCount += 1
        }
      }
      const prefix = `${tenantId}\0`
      for (const k of [...jobIdem.keys()]) {
        if (k.startsWith(prefix)) jobIdem.delete(k)
      }
      return {
        deletedCount,
        proofId: `proof-video-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
      }
    },

    async purgeExpiredTenantData(rawTenantId: string, olderThan: Date) {
      return noRetentionPurge(this.systemCode, rawTenantId, olderThan)
    },

    async exportTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      const records: unknown[] = []
      const org = orgs.orgRecord(tenantId)
      if (org) records.push({ kind: 'org', tenantId, externalOrgId: org.externalOrgId })
      for (const job of jobsById.values()) {
        if (job.tenantId === tenantId) records.push({ kind: 'video_job', ...job })
      }
      return buildTenantExport('video_model', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) return true
      for (const job of jobsById.values()) {
        if (job.tenantId === tenantId) return true
      }
      return false
    },

    async submitVideoJob(input: { tenantId: string; storyboardId: string; durationSec: number; aspectRatio: '9:16' | '16:9' | '1:1'; idempotencyKey: string }) {
      const tid = assertValidTenantId(input.tenantId)
      orgs.assertActive(tid)
      if (!Number.isFinite(input.durationSec) || input.durationSec < 5 || input.durationSec > 60) {
        throw new AppError('validation_failed', '短视频生成时长必须介于 5s 至 60s 之间')
      }
      if (!input.storyboardId.trim() || !input.idempotencyKey.trim()) {
        throw new AppError('invalid_input', 'storyboardId 与 idempotencyKey 不能为空')
      }
      const idemKey = `${tid}\0${input.idempotencyKey}`
      const existing = jobIdem.get(idemKey)
      if (existing) {
        return {
          jobId: existing.jobId,
          status: existing.status,
          durationSec: existing.durationSec,
          previewAssetKey: existing.previewAssetKey,
          deduplicated: true,
          sandbox: true,
        }
      }
      const jobId = `sbx-vid-${sha256Hex(`${tid}:${input.storyboardId}:${input.idempotencyKey}`).slice(0, 14)}`
      const job: StoredVideoJob = {
        jobId,
        tenantId: tid,
        status: 'SUCCEEDED',
        durationSec: input.durationSec,
        previewAssetKey: `${tid}/sandbox-videos/${jobId}.mp4`,
        sandbox: true,
      }
      jobsById.set(jobId, job)
      jobIdem.set(idemKey, job)
      return {
        jobId: job.jobId,
        status: job.status,
        durationSec: job.durationSec,
        previewAssetKey: job.previewAssetKey,
        deduplicated: false,
        sandbox: true,
      }
    },

    getVideoJob(tenantId: string, jobId: string) {
      const tid = assertValidTenantId(tenantId)
      const job = jobsById.get(jobId)
      if (!job || job.tenantId !== tid) {
        return null
      }
      return {
        jobId: job.jobId,
        status: job.status,
        sandbox: job.sandbox,
      }
    },
  }
}
