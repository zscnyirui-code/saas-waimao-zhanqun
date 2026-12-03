// FRZ-06 / R-106 / ADR-0003：认证（Logto builtin）、对象存储（Cloudflare R2 builtin）、
// 边缘 KV（Cloudflare KV builtin）与自定义域名（sandbox）适配器实现。

import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import {
  type AdapterClock,
  assertSafeStoragePath,
  assertValidTenantId,
  buildTenantExport,
  createTenantOrgTracker,
  hmacSha256Hex,
  noRetentionPurge,
  sha256Hex,
  timingSafeHexEqual,
} from './guards.ts'
import type { AppProfile, AuthAdapter, CustomDomainAdapter, EdgeKvAdapter, EdgeRoutePointer, ObjectStorageAdapter, StoredObjectMeta } from './types.ts'

// ---------------------------------------------------------------- 1. AuthAdapter (Logto builtin)

interface OtpChallenge {
  readonly email: string
  readonly codeHash: string
  readonly expiresAtMs: number
  used: boolean
  failedAttempts: number
}

/** 同一 challenge 答错达到该次数即作废 */
export const MAX_OTP_FAILED_ATTEMPTS = 5
/** 挑战表上限：满了按签发先后淘汰最早的（被淘汰的挑战校验一律失败关闭） */
export const MAX_OTP_CHALLENGES = 10000
const OTP_TTL_MS = 10 * 60 * 1000

interface StoredSession {
  readonly sessionId: string
  readonly tenantId: string
  readonly userId: string
  readonly expiresAtMs: number
}

export function createBuiltinAuthAdapter(profile: AppProfile, opts?: { now?: AdapterClock }): AuthAdapter & { readonly replaceGuide: string } {
  const orgs = createTenantOrgTracker('logto')
  // Map 保持插入顺序：队首永远是最早签发的；有效期固定，所以过期也按队首顺序出现
  const otpChallenges = new Map<string, OtpChallenge>()
  /** 邮箱 → 该邮箱当前未作废的挑战，签发时只作废这一条，不再扫全表 */
  const otpByEmail = new Map<string, string>()
  const dropChallenge = (id: string) => {
    const rec = otpChallenges.get(id)
    if (!rec) return
    otpChallenges.delete(id)
    if (otpByEmail.get(rec.email) === id) otpByEmail.delete(rec.email)
  }
  const sessions = new Map<string, StoredSession>()

  return {
    systemCode: 'logto',
    impl: 'builtin',
    replaceGuide:
      '切换至自托管 Logto 时：在 createRemoteLogtoAdapter 中对接 LOGTO_ENDPOINT (/oidc 与 Management API Organizations)，保持 AuthAdapter 接口与本地 session 镜像同步。',

    async provisionTenant(tenantId: string, idempotencyKey: string) {
      return { externalOrgId: orgs.provision(tenantId, idempotencyKey) }
    },

    async suspendTenant(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      orgs.suspend(tenantId)
      await this.revokeTenantSessions(tenantId)
    },

    async purgeTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      const revoked = await this.revokeTenantSessions(tenantId)
      const orgRemoved = orgs.purge(tenantId)
      return {
        deletedCount: revoked + orgRemoved,
        proofId: `proof-logto-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
      }
    },

    async purgeExpiredTenantData(rawTenantId: string, olderThan: Date) {
      return noRetentionPurge(this.systemCode, rawTenantId, olderThan, opts?.now)
    },

    async exportTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      const records: unknown[] = []
      const org = orgs.orgRecord(tenantId)
      if (org) records.push({ kind: 'org', tenantId, externalOrgId: org.externalOrgId })
      for (const sess of sessions.values()) {
        if (sess.tenantId === tenantId)
          records.push({ kind: 'session', sessionId: sess.sessionId, tenantId, userId: sess.userId, expiresAtMs: sess.expiresAtMs })
      }
      return buildTenantExport('logto', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) {
        return true
      }
      for (const s of sessions.values()) {
        if (s.tenantId === tenantId) {
          return true
        }
      }
      return false
    },

    async issueEmailOtp(email: string) {
      const normalized = email.trim().toLowerCase()
      if (!normalized.includes('@')) {
        throw new AppError('invalid_input', '邮箱格式无效')
      }
      // 回收：队首已过期的挑战删掉（均摊 O(1)）；已用的在用掉时就已删除
      const now = Date.now()
      for (const [id, rec] of otpChallenges) {
        if (!rec.used && now <= rec.expiresAtMs) break
        dropChallenge(id)
      }
      // 同一邮箱签发新验证码时，此前未用的 challenge 作废（次数不能靠换 challenge 重置）
      const prior = otpByEmail.get(normalized)
      if (prior !== undefined) dropChallenge(prior)
      // 超过上限：淘汰最早签发的
      while (otpChallenges.size >= MAX_OTP_CHALLENGES) {
        const oldest = otpChallenges.keys().next().value
        if (oldest === undefined) break
        dropChallenge(oldest)
      }
      const challengeId = randomUUID()
      const code = String(randomInt(100000, 1000000))
      otpChallenges.set(challengeId, {
        email: normalized,
        codeHash: sha256Hex(code),
        expiresAtMs: now + OTP_TTL_MS,
        used: false,
        failedAttempts: 0,
      })
      otpByEmail.set(normalized, challengeId)
      return profile === 'local' ? { challengeId, codeForLocalDevOnly: code } : { challengeId }
    },

    async verifyEmailOtp(challengeId: string, code: string) {
      const record = otpChallenges.get(challengeId)
      if (!record || record.used || Date.now() > record.expiresAtMs) {
        if (record) dropChallenge(challengeId)
        return { verified: false }
      }
      const matched = timingSafeHexEqual(record.codeHash, sha256Hex(code.trim()))
      if (!matched) {
        record.failedAttempts += 1
        if (record.failedAttempts >= MAX_OTP_FAILED_ATTEMPTS) {
          record.used = true
          dropChallenge(challengeId)
        }
        return { verified: false }
      }
      record.used = true
      dropChallenge(challengeId)
      return { verified: true, email: record.email }
    },

    async createSession(input: { tenantId: string; userId: string; ttlSec: number }) {
      const tid = assertValidTenantId(input.tenantId)
      orgs.assertActive(tid)
      const uid = input.userId.trim()
      if (!uid || !Number.isFinite(input.ttlSec) || input.ttlSec <= 0) {
        throw new AppError('invalid_input', '会话创建参数非法')
      }
      const sessionId = randomUUID()
      // 会话仅持久化令牌摘要（SHA-256），不保存明文会话凭据
      const rawToken = randomBytes(32).toString('hex')
      const tokenHash = sha256Hex(rawToken)
      sessions.set(tokenHash, {
        sessionId,
        tenantId: tid,
        userId: uid,
        expiresAtMs: Date.now() + Math.floor(input.ttlSec * 1000),
      })
      return { sessionId, tokenHash }
    },

    async verifySession(tokenHash: string) {
      const session = sessions.get(tokenHash)
      if (!session) {
        return null
      }
      if (Date.now() > session.expiresAtMs) {
        sessions.delete(tokenHash)
        return null
      }
      return { tenantId: session.tenantId, userId: session.userId }
    },

    async revokeTenantSessions(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      let count = 0
      for (const [hash, session] of sessions.entries()) {
        if (session.tenantId === tenantId) {
          sessions.delete(hash)
          count += 1
        }
      }
      return count
    },
  }
}

// ---------------------------------------------------------------- 2. ObjectStorageAdapter (Cloudflare R2 builtin)

interface StoredObjectEntry {
  readonly meta: StoredObjectMeta
  readonly body: Uint8Array
}

export function createBuiltinStorageAdapter(hmacKeyMaterial: string): ObjectStorageAdapter & { readonly replaceGuide: string } {
  const orgs = createTenantOrgTracker('cloudflare-r2')
  const objects = new Map<string, StoredObjectEntry>()

  return {
    systemCode: 'cloudflare-r2',
    impl: 'builtin',
    replaceGuide:
      '切换至生产 Cloudflare R2 时：实现 S3 兼容客户端对接 R2_ENDPOINT / R2_BUCKET 并注入 R2_ACCESS_KEY_ID 与 R2_SECRET_ACCESS_KEY，保留租户前缀隔离与防穿越校验。',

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
      for (const [key, entry] of objects.entries()) {
        if (entry.meta.tenantId === tenantId) {
          objects.delete(key)
          deletedCount += 1
        }
      }
      return {
        deletedCount,
        proofId: `proof-r2-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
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
      for (const [key, entry] of objects.entries()) {
        if (entry.meta.tenantId === tenantId) records.push({ kind: 'object', storageKey: key, ...entry.meta, body: entry.body })
      }
      return buildTenantExport('cloudflare-r2', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) {
        return true
      }
      for (const entry of objects.values()) {
        if (entry.meta.tenantId === tenantId) {
          return true
        }
      }
      return false
    },

    async putObject(input: {
      tenantId: string
      path: string
      body: Uint8Array | string
      contentType: string
      contentDisposition?: string
    }): Promise<StoredObjectMeta> {
      const tid = assertValidTenantId(input.tenantId)
      orgs.assertActive(tid)
      const safePath = assertSafeStoragePath(input.path)
      const bytes = typeof input.body === 'string' ? new TextEncoder().encode(input.body) : new Uint8Array(input.body)
      const key = `${tid}/${safePath}`
      const meta: StoredObjectMeta = {
        key,
        tenantId: tid,
        sizeBytes: bytes.byteLength,
        sha256: sha256Hex(bytes),
        contentType: input.contentType,
        ...(input.contentDisposition === undefined ? {} : { contentDisposition: input.contentDisposition }),
      }
      objects.set(key, { meta, body: bytes })
      return meta
    },

    async getObject(input: { tenantId: string; path: string }) {
      const tid = assertValidTenantId(input.tenantId)
      const safePath = assertSafeStoragePath(input.path)
      const key = `${tid}/${safePath}`
      const entry = objects.get(key)
      if (!entry || entry.meta.tenantId !== tid) {
        return null
      }
      return {
        body: new Uint8Array(entry.body),
        meta: entry.meta,
      }
    },

    createSignedReadUrl(input: { tenantId: string; path: string; expiresInSec: number; nowMs?: number }): string {
      const tid = assertValidTenantId(input.tenantId)
      const safePath = assertSafeStoragePath(input.path)
      if (!Number.isFinite(input.expiresInSec) || input.expiresInSec <= 0) {
        throw new AppError('invalid_input', '签名链接有效期必须大于 0')
      }
      const baseMs = input.nowMs ?? Date.now()
      const expMs = baseMs + Math.floor(input.expiresInSec * 1000)
      const sig = hmacSha256Hex(hmacKeyMaterial, `${tid}\n${safePath}\n${expMs}`)
      const url = new URL('https://storage.local/read')
      url.searchParams.set('tenantId', tid)
      url.searchParams.set('path', safePath)
      url.searchParams.set('exp', String(expMs))
      url.searchParams.set('sig', sig)
      return url.toString()
    },

    verifySignedReadUrl(urlStr: string, nowMs?: number) {
      try {
        const url = new URL(urlStr)
        const tenantId = url.searchParams.get('tenantId')
        const path = url.searchParams.get('path')
        const expRaw = url.searchParams.get('exp')
        const sig = url.searchParams.get('sig')
        if (!tenantId || !path || !expRaw || !sig) {
          return { valid: false }
        }
        assertValidTenantId(tenantId)
        assertSafeStoragePath(path)
        const expMs = Number(expRaw)
        if (!Number.isFinite(expMs) || String(expMs) !== expRaw) {
          return { valid: false }
        }
        const currentMs = nowMs ?? Date.now()
        if (currentMs > expMs) {
          return { valid: false }
        }
        const expectedSig = hmacSha256Hex(hmacKeyMaterial, `${tenantId}\n${path}\n${expMs}`)
        if (!timingSafeHexEqual(expectedSig, sig)) {
          return { valid: false }
        }
        return { valid: true, tenantId, path }
      } catch {
        return { valid: false }
      }
    },
  }
}

// ---------------------------------------------------------------- 3. EdgeKvAdapter (Cloudflare KV builtin)

function normalizeHostname(hostname: string): string {
  const normalized = hostname.trim().toLowerCase()
  if (!normalized || normalized.includes('/') || normalized.includes('..')) {
    throw new AppError('invalid_input', `非法主机名: ${hostname}`)
  }
  return normalized
}

export function createBuiltinEdgeKvAdapter(): EdgeKvAdapter & { readonly replaceGuide: string } {
  const orgs = createTenantOrgTracker('cloudflare-kv')
  const routes = new Map<string, EdgeRoutePointer>()

  return {
    systemCode: 'cloudflare-kv',
    impl: 'builtin',
    replaceGuide:
      '切换至生产 Cloudflare Workers KV 时：对接 CLOUDFLARE_KV_NAMESPACE_ID REST/Binding 接口，继续由 edge_route 真相表定期调用 reconcileWithTruth 对账。',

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
      for (const [host, pointer] of routes.entries()) {
        if (pointer.tenantId === tenantId) {
          routes.delete(host)
          deletedCount += 1
        }
      }
      return {
        deletedCount,
        proofId: `proof-kv-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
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
      for (const [host, pointer] of routes.entries()) {
        if (pointer.tenantId === tenantId) records.push({ kind: 'route', host, ...pointer })
      }
      return buildTenantExport('cloudflare-kv', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) {
        return true
      }
      for (const pointer of routes.values()) {
        if (pointer.tenantId === tenantId) {
          return true
        }
      }
      return false
    },

    async putRoute(pointer: EdgeRoutePointer) {
      const tid = assertValidTenantId(pointer.tenantId)
      orgs.assertActive(tid)
      const hostname = normalizeHostname(pointer.hostname)
      const existing = routes.get(hostname)
      if (existing && existing.tenantId !== tid) {
        throw new AppError('forbidden', '主机名已归属其他租户，禁止跨租户覆盖边缘路由指针')
      }
      routes.set(hostname, {
        hostname,
        tenantId: tid,
        releaseId: pointer.releaseId,
        storagePrefix: pointer.storagePrefix,
      })
    },

    async resolveHost(hostname: string) {
      const normalized = normalizeHostname(hostname)
      return routes.get(normalized) ?? null
    },

    async deleteRoute(hostname: string, tenantId: string) {
      const tid = assertValidTenantId(tenantId)
      const normalized = normalizeHostname(hostname)
      const existing = routes.get(normalized)
      if (!existing) {
        return
      }
      if (existing.tenantId !== tid) {
        throw new AppError('forbidden', '禁止跨租户删除边缘路由指针')
      }
      routes.delete(normalized)
    },

    /** R-106：以数据库 edge_route 真相表为准增量对账修复边缘 KV */
    async reconcileWithTruth(truthRoutes: readonly EdgeRoutePointer[]) {
      const truthMap = new Map<string, EdgeRoutePointer>()
      for (const item of truthRoutes) {
        const hostname = normalizeHostname(item.hostname)
        truthMap.set(hostname, {
          hostname,
          tenantId: assertValidTenantId(item.tenantId),
          releaseId: item.releaseId,
          storagePrefix: item.storagePrefix,
        })
      }

      let added = 0
      let updated = 0
      let removed = 0

      for (const [hostname, truth] of truthMap.entries()) {
        const current = routes.get(hostname)
        if (!current) {
          routes.set(hostname, truth)
          added += 1
        } else if (current.tenantId !== truth.tenantId || current.releaseId !== truth.releaseId || current.storagePrefix !== truth.storagePrefix) {
          routes.set(hostname, truth)
          updated += 1
        }
      }

      for (const hostname of [...routes.keys()]) {
        if (!truthMap.has(hostname)) {
          routes.delete(hostname)
          removed += 1
        }
      }

      return { added, updated, removed }
    },
  }
}

// ---------------------------------------------------------------- 4. CustomDomainAdapter (sandbox)

interface DomainSslRequest {
  readonly tenantId: string
  readonly hostname: string
  readonly txtRecordName: string
  readonly txtRecordValue: string
  readonly status: 'PENDING_DNS' | 'ACTIVE'
}

export function createSandboxCustomDomainAdapter(): CustomDomainAdapter & { readonly replaceGuide: string } {
  const orgs = createTenantOrgTracker('cloudflare-domains')
  const requests = new Map<string, DomainSslRequest>()

  return {
    systemCode: 'cloudflare-domains',
    impl: 'sandbox',
    sandbox: true,
    replaceGuide:
      '切换至生产 Cloudflare for SaaS 时：对接 zones/:zone_id/custom_hostnames 接口申请 TXT DCV 与自动 SSL 证书，并在 createAdapterSuite 切换为 cloud_live。',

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
      for (const [key, req] of requests.entries()) {
        if (req.tenantId === tenantId) {
          requests.delete(key)
          deletedCount += 1
        }
      }
      return {
        deletedCount,
        proofId: `proof-domains-${tenantId}-${sha256Hex(tenantId).slice(0, 8)}`,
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
      for (const [key, req] of requests.entries()) {
        if (req.tenantId === tenantId) records.push({ kind: 'hostname_request', requestKey: key, ...req })
      }
      return buildTenantExport('cloudflare-domains', records)
    },

    async hasAnyTenantData(rawTenantId: string) {
      const tenantId = assertValidTenantId(rawTenantId)
      if (orgs.hasOrg(tenantId)) {
        return true
      }
      for (const req of requests.values()) {
        if (req.tenantId === tenantId) {
          return true
        }
      }
      return false
    },

    async requestHostnameSsl(input: { tenantId: string; hostname: string }) {
      const tid = assertValidTenantId(input.tenantId)
      orgs.assertActive(tid)
      const hostname = normalizeHostname(input.hostname)
      const txtRecordName = `_cf-custom-hostname.${hostname}`
      const txtRecordValue = `sandbox-verify-${sha256Hex(`${tid}:${hostname}`).slice(0, 24)}`
      const record: DomainSslRequest = {
        tenantId: tid,
        hostname,
        txtRecordName,
        txtRecordValue,
        status: 'PENDING_DNS',
      }
      requests.set(`${tid}\0${hostname}`, record)
      return {
        sandbox: true,
        txtRecordName,
        txtRecordValue,
        status: record.status,
      }
    },
  }
}
