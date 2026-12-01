// M-I6 验收测试（J2-03 测试先行）：可观测性、备份演练与安全工程真库验收套件。
// 覆盖规格：docs/spec/modules/I6-可观测性-备份与安全工程.md（I6-01..I6-08、I6-10、I6-11）与 0940_i6_drill_record.sql。

import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { flattenMessages, MESSAGES } from '@platform/i18n'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEnvelopeCryptoVault, createSecurityAndObservabilityService } from '../src/index.ts'

const TENANT_A = '16000000-0000-4000-8000-00000000000a'
const TENANT_B = '16000000-0000-4000-8000-00000000000b'
const USER_A = '16000000-1111-4000-8000-00000000000a'
const USER_B = '16000000-1111-4000-8000-00000000000b'
const STAFF_ID = '16000000-2222-4000-8000-000000000009'
const DRILL_BREACH_ID = 'b6000000-0000-4000-8000-000000000001'
const REAL_BREACH_ID = 'b6000000-0000-4000-8000-000000000002'

function expectForbiddenSync(fn: () => unknown): void {
  let caught: unknown
  try {
    fn()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe('forbidden')
}

async function expectForbiddenAsync(fn: () => Promise<unknown>): Promise<void> {
  let caught: unknown
  try {
    await fn()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe('forbidden')
}

describe('M-I6 可观测性、备份演练与安全工程真库验收套件', () => {
  let t: TestDb

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    await t.admin.exec(`
      SET ROLE app_platform;
      SET app.staff_id = '${STAFF_ID}';
      SET app.access_reason = 'M-I6 验收测试预置数据';
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
        ('${TENANT_A}', 'i6-sec-a', 'I6 Lighting A Sdn Bhd', '安全可观测甲', 'MY', 'lighting', '1.0'),
        ('${TENANT_B}', 'i6-sec-b', 'I6 Lighting B Pte Ltd', '安全可观测乙', 'SG', 'lighting', '1.0');
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
        ('${USER_A}', 'owner-a@i6-sec.example', '甲负责人', now()),
        ('${USER_B}', 'owner-b@i6-sec.example', '乙负责人', now()),
        ('${STAFF_ID}', 'sre@platform-i6.example', '平台安全运维', now());
      INSERT INTO membership (tenant_id, user_id, role) VALUES
        ('${TENANT_A}', '${USER_A}', 'OWNER'),
        ('${TENANT_B}', '${USER_B}', 'OWNER');
      INSERT INTO staff_account (user_id, role) VALUES
        ('${STAFF_ID}', 'PLATFORM_ADMIN');
      INSERT INTO breach_incident (id, title, is_drill, discovered_at) VALUES
        ('${DRILL_BREACH_ID}', '2026 下半年数据泄露应急演练', true, now() - interval '4 hours'),
        ('${REAL_BREACH_ID}', '真实泄露事件调查单', false, now() - interval '2 days');
      RESET app.access_reason;
      RESET app.staff_id;
      RESET ROLE;
    `)
  })

  afterAll(async () => {
    await t.close()
  })

  // ---------- 1. I6-01 结构化脱敏日志与监控指标 ----------
  it('I6-01：redactSensitivePayload 自动脱敏邮箱、手机号、疑似银行卡号及敏感凭据键', () => {
    const sec = createSecurityAndObservabilityService({ db: t.db })
    const rawPayload = {
      buyerNote: '请联系 alice@buyer.example 或致电 +60123456789，卡号 4532015112830366',
      headers: {
        authorization: 'test-bearer-tok-xyz-001',
        cookie: 'test-cookie-sid-002',
      },
      credentials: {
        token: 'test-access-tok-003',
        secret: 'test-client-sec-004',
        password: 'test-login-pwd-005',
        apiKey: 'test-vendor-apikey-006',
        privateKey: 'test-rsa-privkey-007',
      },
      safeMeta: { module: 'inquiry-ingest', retryCount: 2 },
    }

    const sanitized = sec.redactSensitivePayload(rawPayload)
    const serialized = JSON.stringify(sanitized)

    expect(serialized).not.toContain('alice@buyer.example')
    expect(serialized).not.toContain('+60123456789')
    expect(serialized).not.toContain('4532015112830366')
    expect(serialized).not.toContain('test-bearer-tok-xyz-001')
    expect(serialized).not.toContain('test-cookie-sid-002')
    expect(serialized).not.toContain('test-access-tok-003')
    expect(serialized).not.toContain('test-client-sec-004')
    expect(serialized).not.toContain('test-login-pwd-005')
    expect(serialized).not.toContain('test-vendor-apikey-006')
    expect(serialized).not.toContain('test-rsa-privkey-007')
    expect(serialized).toContain('inquiry-ingest')
  })

  it('I6-01 / I6-08：emitStructuredLog 清洗敏感上下文，listTenantLogs 严格跨租户隔离并更新指标', () => {
    const sec = createSecurityAndObservabilityService({ db: t.db })

    const entryA = sec.emitStructuredLog({
      level: 'INFO',
      tenantId: TENANT_A,
      requestId: 'req-i6-a-001',
      traceId: 'trace-i6-a-001',
      event: 'inquiry.received',
      context: {
        contactEmail: 'bob@importer.example',
        token: 'test-webhook-tok-a',
        channel: 'WEB_FORM',
      },
    })
    const entryB = sec.emitStructuredLog({
      level: 'ERROR',
      tenantId: TENANT_B,
      requestId: 'req-i6-b-001',
      traceId: 'trace-i6-b-001',
      event: 'publish.failed',
      context: {
        secret: 'test-deploy-sec-b',
        stage: 'r2-upload',
      },
    })
    sec.emitStructuredLog({
      level: 'WARN',
      tenantId: null,
      requestId: 'req-i6-sys-001',
      traceId: 'trace-i6-sys-001',
      event: 'platform.healthcheck',
    })

    expect(entryA.id).toBeTruthy()
    expect(entryA.tenantId).toBe(TENANT_A)
    expect(entryA.requestId).toBe('req-i6-a-001')
    expect(entryA.traceId).toBe('trace-i6-a-001')
    expect(JSON.stringify(entryA.sanitizedContext)).not.toContain('bob@importer.example')
    expect(JSON.stringify(entryA.sanitizedContext)).not.toContain('test-webhook-tok-a')
    expect(entryA.sanitizedContext.channel).toBe('WEB_FORM')

    const logsA = sec.listTenantLogs(TENANT_A)
    const logsB = sec.listTenantLogs(TENANT_B)
    expect(logsA).toHaveLength(1)
    expect(logsA[0]?.id).toBe(entryA.id)
    expect(logsB).toHaveLength(1)
    expect(logsB[0]?.id).toBe(entryB.id)

    const metrics = sec.getObservabilityMetrics()
    expect(metrics.totalLogs).toBe(3)
    expect(metrics.errorLogs).toBe(1)
  })

  // ---------- 2. I6-02 服务等级目标（SLO）核验 ----------
  it('I6-02：evaluateSloObjectives 精确核验四项核心 SLO 门槛（99.9% / 99.95% / 99.0% / P95<=500ms）', () => {
    const sec = createSecurityAndObservabilityService({ db: t.db })

    const healthy = sec.evaluateSloObjectives({
      buyerSiteAvailabilityBps: 9990,
      inquiryIngestSuccessBps: 9995,
      publishSuccessBps: 9900,
      adminApiP95Ms: 500,
    })
    expect(healthy).toEqual({ allMet: true, breaches: [] })

    const allBreached = sec.evaluateSloObjectives({
      buyerSiteAvailabilityBps: 9989,
      inquiryIngestSuccessBps: 9994,
      publishSuccessBps: 9899,
      adminApiP95Ms: 501,
    })
    expect(allBreached.allMet).toBe(false)
    expect([...allBreached.breaches].sort()).toEqual(['ADMIN_API_P95', 'BUYER_AVAILABILITY', 'INQUIRY_INGEST', 'PUBLISH_SUCCESS'].sort())
  })

  // ---------- 3. I6-03 告警分级路由 ----------
  it('I6-03：classifyAlertRouting 仅四类致命故障全天候寻呼，其余告警进入工作时间队列', () => {
    const sec = createSecurityAndObservabilityService({ db: t.db })

    for (const criticalKind of ['BUYER_SITE_MASS_OUTAGE', 'INQUIRY_LOSS', 'PAYMENT_WEBHOOK_BACKLOG', 'SUSPECTED_DATA_BREACH']) {
      expect(sec.classifyAlertRouting(criticalKind)).toEqual({
        paging: 'WAKE_ONCALL_24X7',
        queue: 'CRITICAL_PAGER',
      })
    }

    for (const daytimeKind of ['CERT_EXPIRING_SOON', 'SOCIAL_POST_RETRY', 'SLOW_QUERY_WARN']) {
      expect(sec.classifyAlertRouting(daytimeKind)).toEqual({
        paging: 'WORK_HOURS_ONLY',
        queue: 'DAYTIME_OPS',
      })
    }
  })

  // ---------- 4. I6-04 真库演练账本（drill_record + audit_log + 权限隔离） ----------
  it('I6-04：recordBackupRestoreDrill 写入真库 drill_record 计算耗时（2700s）并登记 audit_log', async () => {
    const sec = createSecurityAndObservabilityService({ db: t.db })
    const now = Date.now()
    const startedAt = new Date(now - 60 * 60_000)
    const finishedAt = new Date(now - 15 * 60_000)
    const recoveryPoint = new Date(now - 24 * 3600_000)

    const recorded = await sec.recordBackupRestoreDrill(
      { staffId: STAFF_ID, reason: '2026Q4 季度 PITR 备份恢复演练' },
      {
        backupType: 'PITR',
        recoveryPoint,
        startedAt,
        finishedAt,
        outcome: 'PASSED',
        dataVerified: true,
        findings: '恢复到 24 小时前时间点，核心租户行数与哈希一致',
      },
    )

    expect(recorded.id).toMatch(/^[0-9a-f-]{36}$/i)
    expect(recorded.durationSeconds).toBe(2700)

    const auditCount = await t.db.asPlatform({ staffId: STAFF_ID, reason: '核验恢复演练审计日志' }, async (tx) => {
      const res = await tx.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM audit_log WHERE action = 'i6.drill.backup_restore'`)
      return res.rows[0]?.cnt ?? 0
    })
    expect(auditCount).toBeGreaterThanOrEqual(1)
  })

  it('I6-04：recordBackupRestoreDrill 拒绝未核对数据的通过记录、无说明的失败记录与未来结束时刻', async () => {
    const sec = createSecurityAndObservabilityService({ db: t.db })
    const now = Date.now()
    const staffCtx = { staffId: STAFF_ID, reason: '演练异常边界校验' }

    await expect(
      sec.recordBackupRestoreDrill(staffCtx, {
        backupType: 'SNAPSHOT',
        recoveryPoint: new Date(now - 12 * 3600_000),
        startedAt: new Date(now - 40 * 60_000),
        finishedAt: new Date(now - 10 * 60_000),
        outcome: 'PASSED',
        dataVerified: false,
      }),
    ).rejects.toThrow()

    await expect(
      sec.recordBackupRestoreDrill(staffCtx, {
        backupType: 'PITR',
        recoveryPoint: new Date(now - 12 * 3600_000),
        startedAt: new Date(now - 40 * 60_000),
        finishedAt: new Date(now - 10 * 60_000),
        outcome: 'FAILED',
        dataVerified: false,
        findings: '   ',
      }),
    ).rejects.toThrow()

    await expect(
      sec.recordBackupRestoreDrill(staffCtx, {
        backupType: 'PITR',
        recoveryPoint: new Date(now - 12 * 3600_000),
        startedAt: new Date(now - 10 * 60_000),
        finishedAt: new Date(now + 60 * 60_000),
        outcome: 'PASSED',
        dataVerified: true,
      }),
    ).rejects.toThrow()
  })

  it('I6-04：recordBreachResponseDrill 关联演练事件成功并写审计，关联真实泄露事件被触发器拒绝', async () => {
    const sec = createSecurityAndObservabilityService({ db: t.db })
    const now = Date.now()
    const staffCtx = { staffId: STAFF_ID, reason: '半年期数据泄露响应演练' }

    const okDrill = await sec.recordBreachResponseDrill(staffCtx, {
      breachIncidentId: DRILL_BREACH_ID,
      startedAt: new Date(now - 90 * 60_000),
      finishedAt: new Date(now - 30 * 60_000),
      outcome: 'PASSED',
      findings: '模拟 72 小时监管通报与租户通知演练达标',
    })
    expect(okDrill.id).toMatch(/^[0-9a-f-]{36}$/i)
    expect(okDrill.durationSeconds).toBe(3600)

    const auditCount = await t.db.asPlatform({ staffId: STAFF_ID, reason: '核验泄露演练审计日志' }, async (tx) => {
      const res = await tx.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM audit_log WHERE action = 'i6.drill.breach_response'`)
      return res.rows[0]?.cnt ?? 0
    })
    expect(auditCount).toBeGreaterThanOrEqual(1)

    await expect(
      sec.recordBreachResponseDrill(staffCtx, {
        breachIncidentId: REAL_BREACH_ID,
        startedAt: new Date(now - 60 * 60_000),
        finishedAt: new Date(now - 10 * 60_000),
        outcome: 'PASSED',
      }),
    ).rejects.toThrow()
  })

  it('I6-04 / I6-08：listDrillRecords 支持按类别筛选，drill_record 只增不改且商户角色越权查询被拒', async () => {
    const sec = createSecurityAndObservabilityService({ db: t.db })
    const staffCtx = { staffId: STAFF_ID, reason: '查阅季度与半年演练台账' }

    const allDrills = await sec.listDrillRecords(staffCtx)
    expect(allDrills.length).toBeGreaterThanOrEqual(2)

    const backupDrills = await sec.listDrillRecords(staffCtx, 'BACKUP_RESTORE')
    expect(backupDrills.length).toBeGreaterThanOrEqual(1)
    expect(backupDrills.every((d) => d.kind === 'BACKUP_RESTORE')).toBe(true)

    const breachDrills = await sec.listDrillRecords(staffCtx, 'BREACH_RESPONSE')
    expect(breachDrills.length).toBeGreaterThanOrEqual(1)
    expect(breachDrills.every((d) => d.kind === 'BREACH_RESPONSE')).toBe(true)

    await expect(
      t.db.asPlatform({ staffId: STAFF_ID, reason: '尝试修改演练凭证' }, (tx) => tx.query(`UPDATE drill_record SET outcome = 'FAILED'`)),
    ).rejects.toThrow()

    await expect(t.db.asPlatform({ staffId: STAFF_ID, reason: '尝试删除演练凭证' }, (tx) => tx.query('DELETE FROM drill_record'))).rejects.toThrow()

    await expect(
      t.db.asTenant({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' }, (tx) => tx.query('SELECT count(*)::int FROM drill_record')),
    ).rejects.toThrow()
  })

  // ---------- 5. I6-05 信封加密与密钥轮换 ----------
  it('I6-05：createEnvelopeCryptoVault 信封加密不泄漏明文与主密钥，同租户同字段精准还原', () => {
    const vault = createEnvelopeCryptoVault({ v1: 'test-kek-material-version-1' }, 'v1')
    const sensitiveIban = 'MY77-BENEFICIARY-IBAN-88990011'

    const ciphertext = vault.encryptField({
      tenantId: TENANT_A,
      fieldName: 'payout_bank_iban',
      plaintext: sensitiveIban,
    })

    const wireJson = JSON.stringify(ciphertext)
    expect(wireJson).not.toContain(sensitiveIban)
    expect(wireJson).not.toContain('test-kek-material-version-1')

    const decrypted = vault.decryptField({
      tenantId: TENANT_A,
      fieldName: 'payout_bank_iban',
      ciphertext,
    })
    expect(decrypted).toBe(sensitiveIban)
  })

  it('I6-05 / I6-08：信封加密绑定 GCM AAD，跨租户或篡改字段名解密抛 AppError(forbidden)', () => {
    const vault = createEnvelopeCryptoVault({ v1: 'test-kek-material-version-1' }, 'v1')
    const ciphertext = vault.encryptField({
      tenantId: TENANT_A,
      fieldName: 'smtp_credential',
      plaintext: 'smtp-app-pass-plain-value',
    })

    expectForbiddenSync(() =>
      vault.decryptField({
        tenantId: TENANT_B,
        fieldName: 'smtp_credential',
        ciphertext,
      }),
    )

    expectForbiddenSync(() =>
      vault.decryptField({
        tenantId: TENANT_A,
        fieldName: 'other_tampered_field',
        ciphertext,
      }),
    )
  })

  it('I6-05：addMasterKeyAndActivate 与 rewrapCiphertext 平滑轮换主密钥至 v2 且解密一致', () => {
    const vault = createEnvelopeCryptoVault({ v1: 'test-kek-material-version-1' }, 'v1')
    const originalPlain = 'tax-registration-number-my-9921'

    const v1Cipher = vault.encryptField({
      tenantId: TENANT_A,
      fieldName: 'tax_id_secret_field',
      plaintext: originalPlain,
    })

    vault.addMasterKeyAndActivate('v2', 'test-kek-material-version-2')
    const v2Cipher = vault.rewrapCiphertext({
      tenantId: TENANT_A,
      fieldName: 'tax_id_secret_field',
      ciphertext: v1Cipher,
    })

    expect(v2Cipher.keyVersion).toBe('v2')
    expect(JSON.stringify(v2Cipher)).not.toContain('test-kek-material-version-2')
    expect(JSON.stringify(v2Cipher)).not.toContain(originalPlain)

    const restored = vault.decryptField({
      tenantId: TENANT_A,
      fieldName: 'tax_id_secret_field',
      ciphertext: v2Cipher,
    })
    expect(restored).toBe(originalPlain)
  })

  // ---------- 6. I6-06 应用安全基线 ----------
  it('I6-06：assertSafePublicWebhookOrFetchUrl 放行公网地址，拦截内网、云元数据、非公网协议与 DNS Rebinding', async () => {
    const sec = createSecurityAndObservabilityService({ db: t.db })
    const beforeBlocked = sec.getObservabilityMetrics().ssrfBlockedCount

    const allowed = await sec.assertSafePublicWebhookOrFetchUrl('https://buyer-erp.example.com/hook', async () => ['93.184.216.34'])
    expect(allowed).toEqual({
      normalizedUrl: 'https://buyer-erp.example.com/hook',
      verifiedIps: ['93.184.216.34'],
    })

    const blockedCases: Array<() => Promise<unknown>> = [
      () => sec.assertSafePublicWebhookOrFetchUrl('file:///etc/passwd', async () => ['93.184.216.34']),
      () => sec.assertSafePublicWebhookOrFetchUrl('http://metadata.google.internal/computeMetadata/v1/', async () => ['93.184.216.34']),
      () => sec.assertSafePublicWebhookOrFetchUrl('https://hook.example.com/a', async () => ['169.254.169.254']),
      () => sec.assertSafePublicWebhookOrFetchUrl('https://hook.example.com/b', async () => ['127.0.0.1']),
      () => sec.assertSafePublicWebhookOrFetchUrl('https://hook.example.com/c', async () => ['10.0.0.8']),
      () => sec.assertSafePublicWebhookOrFetchUrl('https://hook.example.com/d', async () => ['192.168.1.1']),
      () => sec.assertSafePublicWebhookOrFetchUrl('https://hook.example.com/e', async () => ['::1']),
      () => sec.assertSafePublicWebhookOrFetchUrl('https://rebinding.example.com/f', async () => ['93.184.216.34', '169.254.169.254']),
    ]

    for (const runCase of blockedCases) {
      await expectForbiddenAsync(runCase)
    }

    expect(sec.getObservabilityMetrics().ssrfBlockedCount).toBe(beforeBlocked + blockedCases.length)
  })

  it('I6-06：encodeHtmlOutput 转义 HTML 危险字符，verifyCsrfTokenPair 校验跨站防护令牌', () => {
    const sec = createSecurityAndObservabilityService({ db: t.db })

    const encodedScript = sec.encodeHtmlOutput('<script>alert(1)</script>')
    expect(encodedScript).not.toContain('<')
    expect(encodedScript).not.toContain('>')
    expect(encodedScript).toContain('&lt;script&gt;')

    const encodedAllChars = sec.encodeHtmlOutput(`<img src="x" onerror='alert(1)'>&`)
    expect(encodedAllChars).not.toContain('<')
    expect(encodedAllChars).not.toContain('>')
    expect(encodedAllChars).not.toContain('"')
    expect(encodedAllChars).not.toContain("'")
    expect(encodedAllChars).toContain('&amp;')
    expect(encodedAllChars).toContain('&quot;')

    expect(sec.verifyCsrfTokenPair('test-csrf-a', 'test-csrf-a')).toBe(true)
    expect(sec.verifyCsrfTokenPair('test-csrf-a', 'test-csrf-b')).toBe(false)
    expect(sec.verifyCsrfTokenPair('test-csrf-a', 'test-csrf-a-extra')).toBe(false)
    expect(sec.verifyCsrfTokenPair('', '')).toBe(false)
  })

  it('I6-06 / I6-08：consumeTenantRateLimit 按租户隔离限速并在超限时递增 rateLimitedCount', () => {
    const sec = createSecurityAndObservabilityService({ db: t.db })
    const nowMs = 1_760_000_000_000
    const beforeRateLimited = sec.getObservabilityMetrics().rateLimitedCount

    expect(
      sec.consumeTenantRateLimit({
        tenantId: TENANT_A,
        bucket: 'inquiry:submit',
        maxRequests: 2,
        windowMs: 60_000,
        nowMs,
      }),
    ).toEqual({ allowed: true, remaining: 1 })

    expect(
      sec.consumeTenantRateLimit({
        tenantId: TENANT_A,
        bucket: 'inquiry:submit',
        maxRequests: 2,
        windowMs: 60_000,
        nowMs: nowMs + 100,
      }),
    ).toEqual({ allowed: true, remaining: 0 })

    expect(
      sec.consumeTenantRateLimit({
        tenantId: TENANT_A,
        bucket: 'inquiry:submit',
        maxRequests: 2,
        windowMs: 60_000,
        nowMs: nowMs + 200,
      }),
    ).toEqual({ allowed: false, remaining: 0 })

    expect(sec.getObservabilityMetrics().rateLimitedCount).toBe(beforeRateLimited + 1)

    const tenantBAttempt = sec.consumeTenantRateLimit({
      tenantId: TENANT_B,
      bucket: 'inquiry:submit',
      maxRequests: 2,
      windowMs: 60_000,
      nowMs: nowMs + 200,
    })
    expect(tenantBAttempt).toEqual({ allowed: true, remaining: 1 })
  })

  it('I6-06：inspectUntrustedUploadInSandbox 拦截可执行文件、MZ 魔数、含脚本 SVG 与超大文件，放行干净 PNG/PDF', () => {
    const sec = createSecurityAndObservabilityService({ db: t.db })

    const blockedExe = sec.inspectUntrustedUploadInSandbox({
      fileName: 'catalog-installer.exe',
      declaredMime: 'application/octet-stream',
      bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
    })
    expect(blockedExe.safe).toBe(false)
    expect(blockedExe.reason).toBeTruthy()

    const blockedMzHeader = sec.inspectUntrustedUploadInSandbox({
      fileName: 'product-photo.png',
      declaredMime: 'image/png',
      bytes: new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]),
    })
    expect(blockedMzHeader.safe).toBe(false)

    const blockedMaliciousSvg = sec.inspectUntrustedUploadInSandbox({
      fileName: 'brand-badge.svg',
      declaredMime: 'image/svg+xml',
      bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    })
    expect(blockedMaliciousSvg.safe).toBe(false)

    const blockedOversized = sec.inspectUntrustedUploadInSandbox({
      fileName: 'spec-sheet.pdf',
      declaredMime: 'application/pdf',
      bytes: new Uint8Array(4096),
      maxBytes: 1024,
    })
    expect(blockedOversized.safe).toBe(false)

    const cleanPng = sec.inspectUntrustedUploadInSandbox({
      fileName: 'lamp-front.png',
      declaredMime: 'image/png',
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]),
    })
    expect(cleanPng.safe).toBe(true)

    const cleanPdf = sec.inspectUntrustedUploadInSandbox({
      fileName: 'datasheet.pdf',
      declaredMime: 'application/pdf',
      bytes: new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF'),
    })
    expect(cleanPdf.safe).toBe(true)
  })

  // ---------- 7. I6-07 / I6-10 / I6-11 漏洞披露、应急手册与双语 i18n ----------
  it('I6-07 / I6-10 / I6-11：renderSecurityTxt、应急手册与供应链门禁核验及双语 i18n 文案齐全', () => {
    const sec = createSecurityAndObservabilityService({ db: t.db })

    const securityTxt = sec.renderSecurityTxt({
      contactEmail: 'security@platform.example',
      policyUrl: 'https://platform.example/security-policy',
      expiresIso: '2027-12-31T00:00:00Z',
    })
    expect(securityTxt).toContain('Contact: mailto:security@platform.example')
    expect(securityTxt).toContain('Expires: 2027-12-31T00:00:00Z')
    expect(securityTxt).toContain('Preferred-Languages: zh, en')
    expect(securityTxt).toContain('Policy: https://platform.example/security-policy')

    const audit = sec.auditIncidentRunbooksAndSupplyChain()
    expect(audit.compliant).toBe(true)
    expect(audit.runbookCount).toBe(5)
    expect(audit.supplyChainGates).toEqual(['dep-audit', 'license-gate', 'secret-scan'])

    const zhFlat = flattenMessages(MESSAGES['zh-CN'])
    const enFlat = flattenMessages(MESSAGES.en)
    const zhKeys = Object.keys(zhFlat)
      .filter((k) => k.startsWith('observabilitySecurity.'))
      .sort()
    const enKeys = Object.keys(enFlat)
      .filter((k) => k.startsWith('observabilitySecurity.'))
      .sort()

    expect(zhKeys.length).toBeGreaterThanOrEqual(13)
    expect(zhKeys).toEqual(enKeys)
    for (const key of zhKeys) {
      expect(zhFlat[key]?.trim().length).toBeGreaterThan(0)
      expect(enFlat[key]?.trim().length).toBeGreaterThan(0)
    }
  })
})
