import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink, FactReader, FactRecord, Role, TenantContext, WalletGate } from '@platform/core'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { CrmInquiriesDeps, CrmInquiriesService, InquirySubmissionInput } from '../src/index.ts'
import { createCrmInquiriesService } from '../src/index.ts'

const TEST_SIGNING_SECRET = 'test-crm-inquiries-signing-secret'

const FACT_MOQ_UUID = '11111111-1111-4111-8111-111111111101'
const FACT_CERT_UUID = '11111111-1111-4111-8111-111111111102'
const FACT_DRAFT_UUID = '11111111-1111-4111-8111-111111111103'
const FACT_EXPIRED_UUID = '11111111-1111-4111-8111-111111111104'
const FACT_OTHER_TENANT_UUID = '22222222-2222-4222-8222-222222222201'
const FACT_MISSING_UUID = '99999999-9999-4999-8999-999999999999'

function createTestAuditSink(): AuditSink & { readonly entries: AuditEntry[] } {
  const entries: AuditEntry[] = []
  return {
    entries,
    async record(entry: AuditEntry) {
      entries.push(entry)
    },
  }
}

function createTestWalletStore() {
  const balances = new Map<string, number>()

  const setBalance = (tenantId: string, micros: number) => {
    balances.set(tenantId, micros)
  }

  const walletForTenant = (tenantId: string): WalletGate => ({
    async hold({ estimateMicrosUsd }) {
      const avail = balances.get(tenantId) ?? 0
      if (avail < estimateMicrosUsd) {
        throw new AppError('insufficient_balance', 'insufficient balance')
      }
      balances.set(tenantId, avail - estimateMicrosUsd)
      return { holdId: `hold-${tenantId}`, amountMicros: estimateMicrosUsd, currency: 'USD' }
    },
    async settle() {},
    async release() {},
    async charge({ costMicrosUsd }) {
      const avail = balances.get(tenantId) ?? 0
      if (avail < costMicrosUsd) {
        throw new AppError('insufficient_balance', 'insufficient balance')
      }
      balances.set(tenantId, avail - costMicrosUsd)
    },
    async available() {
      return { availableMicros: balances.get(tenantId) ?? 0, currency: 'USD' }
    },
  })

  return { balances, setBalance, walletForTenant }
}

function createTestFactStore() {
  const byTenant = new Map<string, Map<string, FactRecord>>()

  const putFact = (tenantId: string, fact: FactRecord) => {
    let store = byTenant.get(tenantId)
    if (!store) {
      store = new Map<string, FactRecord>()
      byTenant.set(tenantId, store)
    }
    store.set(fact.id, fact)
  }

  const factsForTenant = (tenantId: string): FactReader => ({
    async getMany(ids: readonly string[]) {
      const store = byTenant.get(tenantId) ?? new Map<string, FactRecord>()
      const out = new Map<string, FactRecord>()
      for (const id of ids) {
        const rec = store.get(id)
        if (rec) out.set(id, rec)
      }
      return out
    },
    async confirmedFor(subjectType, subjectId) {
      const store = byTenant.get(tenantId) ?? new Map<string, FactRecord>()
      return [...store.values()].filter((f) => f.status === 'CONFIRMED' && f.subjectType === subjectType && f.subjectId === subjectId)
    },
  })

  return { putFact, factsForTenant }
}

function createTenantContext(overrides?: Partial<TenantContext>): TenantContext {
  return {
    tenantId: 'tenant-alpha',
    userId: 'user-owner-1',
    membershipId: 'mem-1',
    role: 'OWNER',
    grants: [],
    trustLevel: 'T1',
    locale: 'en',
    timeZone: 'UTC',
    requestId: 'req-test-1',
    ip: '198.51.100.1',
    country: 'US',
    ...overrides,
  }
}

function createMemberContext(tenantId: string, userId: string, role: Role): TenantContext {
  return createTenantContext({
    tenantId,
    userId,
    membershipId: `mem-${userId}`,
    role,
    requestId: `req-${userId}`,
  })
}

function createHarness(initialNowIso = '2026-11-15T10:00:00.000Z') {
  let currentNowMs = Date.parse(initialNowIso)
  const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })
  const audit = createTestAuditSink()
  const wallet = createTestWalletStore()
  const facts = createTestFactStore()

  // 默认给主测试租户配置充足钱包余额
  wallet.setBalance('tenant-alpha', 10_000_000)

  const deps: CrmInquiriesDeps = {
    mail: suite.mail,
    audit,
    walletForTenant: wallet.walletForTenant,
    factsForTenant: facts.factsForTenant,
    now: () => new Date(currentNowMs),
  }

  const service: CrmInquiriesService = createCrmInquiriesService(deps)

  const advanceMinutes = (minutes: number) => {
    currentNowMs += minutes * 60 * 1000
  }

  const advanceDays = (days: number) => {
    currentNowMs += days * 24 * 60 * 60 * 1000
  }

  return {
    service,
    suite,
    audit,
    wallet,
    facts,
    advanceMinutes,
    advanceDays,
    now: () => new Date(currentNowMs),
  }
}

function buildValidInquiry(overrides?: Partial<InquirySubmissionInput>): InquirySubmissionInput {
  return {
    tenantId: 'tenant-alpha',
    idempotencyKey: 'idem-inq-001',
    entryKind: 'QUOTE_FORM',
    buyerName: 'Alice Weber',
    buyerEmail: 'alice@acmerobotics.de',
    buyerPhone: '+491701234567',
    companyName: 'Acme Robotics GmbH',
    message: 'We need 500 pcs of Servo Motor X1 with datasheet and delivery schedule to Munich.',
    productIds: ['prod-servo-x1'],
    requestedQuantity: 500,
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '198.51.100.42',
    resolvedCountryCode: 'DE',
    utmSource: 'linkedin',
    sourceSocialPostId: 'post-linkedin-01',
    landingPath: '/products/servo-x1',
    ...overrides,
  }
}

async function expectAppError(fn: () => unknown | Promise<unknown>, expectedCodes: AppError['code'] | readonly AppError['code'][]): Promise<AppError> {
  const allowed = Array.isArray(expectedCodes) ? expectedCodes : [expectedCodes]
  try {
    await fn()
    expect.fail(`expected AppError(${allowed.join('|')}) to be thrown`)
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError
    expect(allowed).toContain(appErr.code)
    return appErr
  }
}

describe('@platform/crm-inquiries (A6/D1/D2/D3/D4/D5)', () => {
  describe('D1 询盘入口、反垃圾隔离、幂等去重、短时合并与隐私保护', () => {
    it('1. 合规企业邮箱与具体数量评为 HIGH_INTENT，推导公司域名、只存国家不存完整 IP，并自动发送买家回执', async () => {
      const { service, suite } = createHarness()

      const res = await service.submitInquiry(buildValidInquiry())

      expect(res.deduplicated).toBe(false)
      expect(res.merchantNotified).toBe(true)
      expect(res.inquiry.status).toBe('NEW')
      expect(res.inquiry.intentTier).toBe('HIGH_INTENT')
      expect(res.inquiry.intentReasons.length).toBeGreaterThan(0)
      expect(res.inquiry.quarantinedAsSpam).toBe(false)
      expect(res.inquiry.inferredCompanyDomain).toBe('acmerobotics.de')
      expect(res.inquiry.buyerCountry).toBe('DE')
      expect(res.inquiry.sourceSocialPostId).toBe('post-linkedin-01')

      // D1-09 隐私铁律：入库记录绝不包含明文 IP
      const serialized = JSON.stringify(res.inquiry)
      expect(serialized).not.toContain('198.51.100.42')
      expect(serialized).not.toContain('sourceIp')

      // D1-08 自动发送买家确认回执
      const sentMails = suite.mail.listInboxForTenant('tenant-alpha')
      expect(sentMails.length).toBe(1)
      expect(sentMails[0]?.to).toBe('alice@acmerobotics.de')
    })

    it('2. 公共邮箱且无具体数量评为 NORMAL，inferredCompanyDomain 为 null', async () => {
      const { service } = createHarness()

      const res = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-normal-1',
          buyerEmail: 'buyer.john@gmail.com',
          companyName: undefined,
          requestedQuantity: undefined,
          productIds: undefined,
          message: 'Hello, please send your general product catalog when convenient.',
        }),
      )

      expect(res.inquiry.quarantinedAsSpam).toBe(false)
      expect(res.inquiry.status).toBe('NEW')
      expect(res.inquiry.intentTier).toBe('NORMAL')
      expect(res.inquiry.inferredCompanyDomain).toBeNull()
    })

    it('3. D1-04 未通过 Turnstile 人机验证立即隔离为 SPAM，不通知商户也不发回执', async () => {
      const { service, suite } = createHarness()

      const res = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-spam-turnstile',
          turnstileVerified: false,
        }),
      )

      expect(res.inquiry.quarantinedAsSpam).toBe(true)
      expect(res.inquiry.status).toBe('SPAM')
      expect(res.inquiry.intentTier).toBe('SUSPICIOUS')
      expect(res.merchantNotified).toBe(false)
      expect(res.notificationChannel).toBe('NONE')
      expect(suite.mail.listInboxForTenant('tenant-alpha')).toHaveLength(0)
    })

    it('4. D1-04 蜜罐字段非空立即隔离为 SPAM 且不打扰商户', async () => {
      const { service, suite } = createHarness()

      const res = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-spam-honeypot',
          honeypotValue: 'http://spam-bot.example',
        }),
      )

      expect(res.inquiry.quarantinedAsSpam).toBe(true)
      expect(res.inquiry.status).toBe('SPAM')
      expect(res.merchantNotified).toBe(false)
      expect(res.notificationChannel).toBe('NONE')
      expect(suite.mail.listInboxForTenant('tenant-alpha')).toHaveLength(0)
    })

    it('5. D1-04 一次性邮箱（mailinator/tempmail）或无效 MX 记录均隔离为 SPAM', async () => {
      const { service } = createHarness()

      const disposable = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-spam-disposable',
          buyerEmail: 'promo@mailinator.com',
        }),
      )
      const disposable2 = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-spam-tempmail',
          buyerEmail: 'burner@tempmail.com',
        }),
      )
      const invalidMx = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-spam-mx',
          buyerEmail: 'ghost@nonexistent-domain.invalid',
          hasValidMxRecord: false,
        }),
      )

      for (const res of [disposable, disposable2, invalidMx]) {
        expect(res.inquiry.quarantinedAsSpam).toBe(true)
        expect(res.inquiry.status).toBe('SPAM')
        expect(res.merchantNotified).toBe(false)
        expect(res.notificationChannel).toBe('NONE')
      }
    })

    it('6. D1-04 海量外链推销话术被拦截隔离为 SPAM', async () => {
      const { service } = createHarness()

      const res = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-spam-links',
          buyerEmail: 'seo@growth-agency.example',
          requestedQuantity: undefined,
          message:
            'Boost your Google SEO backlinks today! Buy cheap traffic now: ' +
            'https://promo1.example https://promo2.example https://promo3.example https://promo4.example https://promo5.example',
        }),
      )

      expect(res.inquiry.quarantinedAsSpam).toBe(true)
      expect(res.inquiry.status).toBe('SPAM')
      expect(res.merchantNotified).toBe(false)
      expect(res.notificationChannel).toBe('NONE')
    })

    it('7. D1-04 同 IP 短时间高频轰炸触发限流隔离为 SPAM', async () => {
      const { service } = createHarness()

      const results = []
      for (let i = 1; i <= 10; i++) {
        results.push(
          await service.submitInquiry(
            buildValidInquiry({
              idempotencyKey: `idem-flood-${i}`,
              buyerEmail: `buyer${i}@company-${i}.de`,
              sourceIpForRateLimit: '203.0.113.99',
            }),
          ),
        )
      }

      expect(results[0]?.inquiry.quarantinedAsSpam).toBe(false)
      const tail = results[results.length - 1]
      expect(tail?.inquiry.quarantinedAsSpam).toBe(true)
      expect(tail?.inquiry.status).toBe('SPAM')
      expect(tail?.merchantNotified).toBe(false)
    })

    it('8. D1-06 相同 (tenantId, idempotencyKey) 重放幂等去重，跨租户同键互不干扰', async () => {
      const { service, suite, wallet } = createHarness()
      wallet.setBalance('tenant-beta', 10_000_000)

      const first = await service.submitInquiry(buildValidInquiry({ idempotencyKey: 'idem-shared-1' }))
      const replay = await service.submitInquiry(buildValidInquiry({ idempotencyKey: 'idem-shared-1' }))
      const otherTenant = await service.submitInquiry(
        buildValidInquiry({
          tenantId: 'tenant-beta',
          idempotencyKey: 'idem-shared-1',
        }),
      )

      expect(first.deduplicated).toBe(false)
      expect(replay.deduplicated).toBe(true)
      expect(replay.inquiry.id).toBe(first.inquiry.id)
      expect(replay.inquiry.mergedSubmissionCount).toBe(1)
      expect(suite.mail.listInboxForTenant('tenant-alpha')).toHaveLength(1)

      expect(otherTenant.deduplicated).toBe(false)
      expect(otherTenant.inquiry.id).not.toBe(first.inquiry.id)
      expect(otherTenant.inquiry.tenantId).toBe('tenant-beta')
    })

    it('9. D2-07 / D4-01 同一买家短时间换不同幂等键自动合并会话，且仅建 1 条联系人记录', async () => {
      const { service, advanceMinutes } = createHarness()

      const first = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-merge-1',
          message: 'Initial request for 500 pcs of Servo Motor X1.',
        }),
      )

      advanceMinutes(5)

      const merged = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-merge-2',
          message: 'Follow-up note: please include IP65 test report.',
        }),
      )

      expect(merged.deduplicated).toBe(false)
      expect(merged.inquiry.id).toBe(first.inquiry.id)
      expect(merged.inquiry.mergedSubmissionCount).toBe(2)

      // 超出短时窗口后再提交，创建新会话但联系人仍去重为 1 条
      advanceMinutes(120)
      const separate = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-merge-3',
          message: 'New RFQ for next quarter batch.',
        }),
      )
      expect(separate.inquiry.id).not.toBe(first.inquiry.id)

      const contacts = service.listContacts('tenant-alpha')
      expect(contacts).toHaveLength(1)
      expect(contacts[0]?.email).toBe('alice@acmerobotics.de')
      expect(contacts[0]?.inquiryCount).toBeGreaterThanOrEqual(2)
    })

    it('10. D1-07 每日合成探针入库返回成功，但商户收件箱列表（含 includeSpam）绝不展示', async () => {
      const { service } = createHarness()
      const ownerCtx = createTenantContext()

      const probe = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-probe-1',
          buyerEmail: 'probe@platform-monitor.internal',
          syntheticProbe: true,
        }),
      )

      expect(probe.inquiry.syntheticProbe).toBe(true)
      expect(probe.inquiry.status).toBe('NEW')
      expect(service.listMerchantInquiries(ownerCtx)).toHaveLength(0)
      expect(service.listMerchantInquiries(ownerCtx, { includeSpam: true })).toHaveLength(0)
    })
  })

  describe('A6 / A5-14 通知渠道随钱包余额自动降级', () => {
    it('11. 余额 > 0 走 PAID_PUSH；余额为 0 仍可靠送达并降级为 EMAIL_FREE', async () => {
      const { service, wallet } = createHarness()
      wallet.setBalance('tenant-paid', 5_000_000)
      wallet.setBalance('tenant-zero', 0)

      const paidRes = await service.submitInquiry(
        buildValidInquiry({
          tenantId: 'tenant-paid',
          idempotencyKey: 'idem-paid-1',
        }),
      )
      const freeRes = await service.submitInquiry(
        buildValidInquiry({
          tenantId: 'tenant-zero',
          idempotencyKey: 'idem-zero-1',
        }),
      )

      expect(paidRes.merchantNotified).toBe(true)
      expect(paidRes.notificationChannel).toBe('PAID_PUSH')

      expect(freeRes.inquiry.status).toBe('NEW')
      expect(freeRes.merchantNotified).toBe(true)
      expect(freeRes.notificationChannel).toBe('EMAIL_FREE')

      const zeroCtx = createTenantContext({ tenantId: 'tenant-zero' })
      expect(service.listMerchantInquiries(zeroCtx)).toHaveLength(1)
    })
  })

  describe('D2 收件箱分配、角色脱敏隔离、SLA 超时、保留期清理与二次验证导出', () => {
    it('12. D2-04 支持 ROUND_ROBIN 轮流自动分配给业务员', async () => {
      const { service } = createHarness()
      service.setAssignmentPolicy('tenant-alpha', {
        mode: 'ROUND_ROBIN',
        salesMemberIds: ['sales-1', 'sales-2', 'sales-3'],
      })

      const assigned: Array<string | null> = []
      for (let i = 1; i <= 4; i++) {
        const res = await service.submitInquiry(
          buildValidInquiry({
            idempotencyKey: `idem-rr-${i}`,
            buyerEmail: `buyer-${i}@corp-${i}.de`,
            sourceIpForRateLimit: `198.51.100.${10 + i}`,
          }),
        )
        assigned.push(res.inquiry.assignedToUserId)
      }

      expect(assigned).toEqual(['sales-1', 'sales-2', 'sales-3', 'sales-1'])
    })

    it('13. D2-04 支持 BY_COUNTRY_OR_PRODUCT 按国家映射分配及默认兜底', async () => {
      const { service } = createHarness()
      service.setAssignmentPolicy('tenant-alpha', {
        mode: 'BY_COUNTRY_OR_PRODUCT',
        salesMemberIds: ['sales-default', 'sales-de', 'sales-us'],
        countryMap: { DE: 'sales-de', US: 'sales-us' },
      })

      const de = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-map-de',
          buyerEmail: 'hans@berlin-tech.de',
          resolvedCountryCode: 'DE',
          sourceIpForRateLimit: '198.51.100.21',
        }),
      )
      const us = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-map-us',
          buyerEmail: 'mike@austin-mfg.us',
          resolvedCountryCode: 'US',
          sourceIpForRateLimit: '198.51.100.22',
        }),
      )
      const jp = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-map-jp',
          buyerEmail: 'ken@tokyo-optics.jp',
          resolvedCountryCode: 'JP',
          sourceIpForRateLimit: '198.51.100.23',
        }),
      )

      expect(de.inquiry.assignedToUserId).toBe('sales-de')
      expect(us.inquiry.assignedToUserId).toBe('sales-us')
      expect(['sales-default', 'sales-de', 'sales-us']).toContain(jp.inquiry.assignedToUserId)
    })

    it('14. D2-08 / A2-06 SALES 仅看本人开关、VIEWER 联系方式脱敏、无权角色拦截与跨租户隔离', async () => {
      const { service, wallet } = createHarness()
      wallet.setBalance('tenant-beta', 10_000_000)

      service.setAssignmentPolicy('tenant-alpha', {
        mode: 'ROUND_ROBIN',
        salesMemberIds: ['sales-a', 'sales-b'],
      })

      await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-rbac-1',
          buyerEmail: 'lead1@alpha-buyer.de',
          buyerPhone: '+491701112222',
          sourceIpForRateLimit: '198.51.100.31',
        }),
      )
      await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-rbac-2',
          buyerEmail: 'lead2@alpha-buyer.de',
          buyerPhone: '+491703334444',
          sourceIpForRateLimit: '198.51.100.32',
        }),
      )
      await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-rbac-spam',
          buyerEmail: 'bot@mailinator.com',
          sourceIpForRateLimit: '198.51.100.33',
        }),
      )
      const betaInq = await service.submitInquiry(
        buildValidInquiry({
          tenantId: 'tenant-beta',
          idempotencyKey: 'idem-rbac-beta',
          buyerEmail: 'beta@other-corp.us',
          sourceIpForRateLimit: '198.51.100.34',
        }),
      )

      const salesACtx = createMemberContext('tenant-alpha', 'sales-a', 'SALES')
      const ownOnlyList = service.listMerchantInquiries(salesACtx, { salesOwnOnly: true })
      expect(ownOnlyList).toHaveLength(1)
      expect(ownOnlyList[0]?.assignedToUserId).toBe('sales-a')

      const salesAllList = service.listMerchantInquiries(salesACtx, { salesOwnOnly: false })
      expect(salesAllList).toHaveLength(2)

      // VIEWER 角色联系方式必须脱敏隐藏
      const viewerCtx = createMemberContext('tenant-alpha', 'viewer-1', 'VIEWER')
      const viewerList = service.listMerchantInquiries(viewerCtx)
      expect(viewerList).toHaveLength(2)
      for (const row of viewerList) {
        expect(row.buyerEmail).not.toContain('alpha-buyer.de')
        if (row.buyerPhone !== null) {
          expect(row.buyerPhone).not.toContain('1112222')
          expect(row.buyerPhone).not.toContain('3334444')
        }
      }

      // EDITOR 无 inquiry.view 权限
      const editorCtx = createMemberContext('tenant-alpha', 'editor-1', 'EDITOR')
      await expectAppError(() => service.listMerchantInquiries(editorCtx), 'forbidden')

      // 默认不包含 SPAM，传 includeSpam: true 时包含
      const ownerAlpha = createTenantContext({ tenantId: 'tenant-alpha' })
      expect(service.listMerchantInquiries(ownerAlpha)).toHaveLength(2)
      expect(service.listMerchantInquiries(ownerAlpha, { includeSpam: true })).toHaveLength(3)

      // 跨租户绝对看不到彼此询盘或修改他人状态
      const ownerBeta = createTenantContext({ tenantId: 'tenant-beta' })
      const betaList = service.listMerchantInquiries(ownerBeta)
      expect(betaList).toHaveLength(1)
      expect(betaList[0]?.id).toBe(betaInq.inquiry.id)
      await expectAppError(() => service.transitionInquiryStatus(ownerAlpha, betaInq.inquiry.id, 'IN_PROGRESS'), ['not_found', 'forbidden'])
    })

    it('15. D2-03 / D2-05 状态流转记录首次响应时间，findOverdueUnrespondedInquiries 精准找出超时未响应询盘', async () => {
      const { service, advanceMinutes } = createHarness()
      const ownerCtx = createTenantContext()

      const inqOverdue = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-sla-1',
          buyerEmail: 'overdue@buyer-one.de',
          sourceIpForRateLimit: '198.51.100.51',
        }),
      )
      const inqResponded = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-sla-2',
          buyerEmail: 'responded@buyer-two.de',
          sourceIpForRateLimit: '198.51.100.52',
        }),
      )

      advanceMinutes(30)
      const updated = await service.transitionInquiryStatus(ownerCtx, inqResponded.inquiry.id, 'IN_PROGRESS')
      expect(updated.status).toBe('IN_PROGRESS')
      expect(updated.firstRespondedAtIso).not.toBeNull()

      const won = await service.transitionInquiryStatus(ownerCtx, inqResponded.inquiry.id, 'QUOTED')
      expect(won.status).toBe('QUOTED')
      const finalWon = await service.transitionInquiryStatus(ownerCtx, inqResponded.inquiry.id, 'WON')
      expect(finalWon.status).toBe('WON')

      // 非法回退状态抛 invalid_transition
      await expectAppError(() => service.transitionInquiryStatus(ownerCtx, inqResponded.inquiry.id, 'NEW'), 'invalid_transition')

      advanceMinutes(70) // T = 100m
      const inqFresh = await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-sla-3',
          buyerEmail: 'fresh@buyer-three.de',
          sourceIpForRateLimit: '198.51.100.53',
        }),
      )

      advanceMinutes(25) // T = 125m: inqOverdue 已超 120m，inqFresh 仅 25m
      const overdue = service.findOverdueUnrespondedInquiries('tenant-alpha', 120)
      expect(overdue.map((i) => i.id)).toEqual([inqOverdue.inquiry.id])
      expect(overdue.map((i) => i.id)).not.toContain(inqFresh.inquiry.id)
    })

    it('16. D2-11 保留期清理：垃圾询盘满 30 天删除，正常询盘满 12 个月删除', async () => {
      const { service, advanceDays } = createHarness()
      const ownerCtx = createTenantContext()

      await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-purge-normal',
          buyerEmail: 'keep@buyer-corp.de',
          sourceIpForRateLimit: '198.51.100.61',
        }),
      )
      await service.submitInquiry(
        buildValidInquiry({
          idempotencyKey: 'idem-purge-spam',
          buyerEmail: 'spam@mailinator.com',
          sourceIpForRateLimit: '198.51.100.62',
        }),
      )

      advanceDays(31)
      const after31Days = service.purgeExpiredInquiries('tenant-alpha')
      expect(after31Days.deletedSpam).toBe(1)
      expect(after31Days.deletedExpiredNormal).toBe(0)
      expect(service.listMerchantInquiries(ownerCtx, { includeSpam: true })).toHaveLength(1)

      advanceDays(340) // 总计 371 天（超过 12 个月）
      const afterYear = service.purgeExpiredInquiries('tenant-alpha')
      expect(afterYear.deletedSpam).toBe(0)
      expect(afterYear.deletedExpiredNormal).toBe(1)
      expect(service.listMerchantInquiries(ownerCtx, { includeSpam: true })).toHaveLength(0)
    })

    it('17. D2-10 二次验证 CSV 导出：未二次验证抛 unauthenticated，无权角色抛 forbidden，成功写入审计日志并返回 CSV', async () => {
      const { service, audit } = createHarness()
      const ownerCtx = createTenantContext()
      const salesCtx = createMemberContext('tenant-alpha', 'sales-1', 'SALES')

      await service.submitInquiry(buildValidInquiry({ idempotencyKey: 'idem-csv-1' }))

      await expectAppError(() => service.exportInquiriesCsv(ownerCtx, { stepUpVerified: false }), 'unauthenticated')
      await expectAppError(() => service.exportInquiriesCsv(salesCtx, { stepUpVerified: true }), 'forbidden')

      const auditCountBefore = audit.entries.length
      const csv = await service.exportInquiriesCsv(ownerCtx, { stepUpVerified: true })

      expect(csv).toContain('alice@acmerobotics.de')
      expect(csv.split('\n').length).toBeGreaterThanOrEqual(2)
      expect(audit.entries.length).toBeGreaterThan(auditCountBefore)
      const exportAudit = audit.entries.find((e) => e.tenantId === 'tenant-alpha' && e.action.includes('export'))
      expect(exportAudit).toBeDefined()
    })
  })

  describe('D3 事实绑定回复助手', () => {
    it('18. 引用的全部事实为 CONFIRMED 且未过期时成功生成回复草稿', async () => {
      const { service, facts } = createHarness('2026-11-15T10:00:00.000Z')
      const salesCtx = createMemberContext('tenant-alpha', 'sales-1', 'SALES')

      facts.putFact('tenant-alpha', {
        id: FACT_MOQ_UUID,
        subjectType: 'PRODUCT',
        subjectId: 'prod-servo-x1',
        attributeKey: 'moq',
        value: { t: 'number', n: 500, unit: 'pcs' },
        status: 'CONFIRMED',
        riskLevel: 'MEDIUM',
        validUntil: null,
      })
      facts.putFact('tenant-alpha', {
        id: FACT_CERT_UUID,
        subjectType: 'CERTIFICATE',
        subjectId: null,
        attributeKey: 'iso_cert',
        value: { t: 'text', text: 'ISO 9001:2015' },
        status: 'CONFIRMED',
        riskLevel: 'HIGH',
        validUntil: '2027-12-31',
      })

      const inq = await service.submitInquiry(buildValidInquiry({ idempotencyKey: 'idem-reply-ok' }))
      const reply = await service.draftFactBoundReply(salesCtx, {
        inquiryId: inq.inquiry.id,
        referencedFactIds: [FACT_MOQ_UUID, FACT_CERT_UUID],
        templateBody: 'Thank you for your inquiry. Our verified specs and certifications apply.',
      })

      expect(reply.draftText.length).toBeGreaterThan(0)

      // VIEWER 无 inquiry.reply 权限
      const viewerCtx = createMemberContext('tenant-alpha', 'viewer-1', 'VIEWER')
      await expectAppError(
        () =>
          service.draftFactBoundReply(viewerCtx, {
            inquiryId: inq.inquiry.id,
            referencedFactIds: [FACT_MOQ_UUID],
            templateBody: 'Reply',
          }),
        'forbidden',
      )
    })

    it('19. 引用不存在、未确认（DRAFT）、已过期或跨租户的事实一律抛 fact_unconfirmed', async () => {
      const { service, facts } = createHarness('2026-11-15T10:00:00.000Z')
      const salesCtx = createMemberContext('tenant-alpha', 'sales-1', 'SALES')

      facts.putFact('tenant-alpha', {
        id: FACT_DRAFT_UUID,
        subjectType: 'PRODUCT',
        subjectId: 'prod-servo-x1',
        attributeKey: 'lead_time_days',
        value: { t: 'number', n: 15, unit: 'days' },
        status: 'DRAFT',
        riskLevel: 'MEDIUM',
        validUntil: null,
      })
      facts.putFact('tenant-alpha', {
        id: FACT_EXPIRED_UUID,
        subjectType: 'CERTIFICATE',
        subjectId: null,
        attributeKey: 'ce_cert',
        value: { t: 'text', text: 'CE-2025' },
        status: 'CONFIRMED',
        riskLevel: 'HIGH',
        validUntil: '2026-11-15', // 到期当天起不可用（B2-10）
      })
      facts.putFact('tenant-beta', {
        id: FACT_OTHER_TENANT_UUID,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'warranty',
        value: { t: 'text', text: '2 years' },
        status: 'CONFIRMED',
        riskLevel: 'LOW',
        validUntil: null,
      })

      const inq = await service.submitInquiry(buildValidInquiry({ idempotencyKey: 'idem-reply-fail' }))

      for (const badFactId of [FACT_MISSING_UUID, FACT_DRAFT_UUID, FACT_EXPIRED_UUID, FACT_OTHER_TENANT_UUID]) {
        await expectAppError(
          () =>
            service.draftFactBoundReply(salesCtx, {
              inquiryId: inq.inquiry.id,
              referencedFactIds: [badFactId],
              templateBody: 'Claimed spec in reply.',
            }),
          'fact_unconfirmed',
        )
      }
    })
  })

  describe('D5 站点 AI 客服（欧盟 AI 法披露、禁报价承诺、留资引导、预算降级与日志零 PII）', () => {
    const publishedFacts = ['Servo Motor X1 supports 24V DC input and IP65 dust/water protection.', 'Our manufacturing facility is ISO 9001:2015 certified.']

    it('20. D5-01 已发布事实问答返回 AI_ANSWER 且包含欧盟 AI 法强制披露', async () => {
      const { service } = createHarness()

      const reply = await service.handleStorefrontChatTurn({
        tenantId: 'tenant-alpha',
        sessionId: 'chat-sess-1',
        visitorMessage: 'Does Servo Motor X1 support 24V DC and IP65 protection?',
        publishedFactsSummary: publishedFacts,
      })

      expect(reply.mode).toBe('AI_ANSWER')
      expect(reply.aiDisclosureIncluded).toBe(true)
      expect(reply.replyText.length).toBeGreaterThan(0)
    })

    it('21. D5-02 询问价格、交期、MOQ 或定制时返回 LEAD_CAPTURE_PROMPT 引导留资', async () => {
      const { service } = createHarness()

      const priceTurn = await service.handleStorefrontChatTurn({
        tenantId: 'tenant-alpha',
        sessionId: 'chat-sess-2',
        visitorMessage: 'What is your FOB price and lead time for 1000 pcs?',
        publishedFactsSummary: publishedFacts,
      })
      const customTurn = await service.handleStorefrontChatTurn({
        tenantId: 'tenant-alpha',
        sessionId: 'chat-sess-3',
        visitorMessage: 'Can you support OEM customization and MOQ details?',
        publishedFactsSummary: publishedFacts,
      })

      expect(priceTurn.mode).toBe('LEAD_CAPTURE_PROMPT')
      expect(priceTurn.aiDisclosureIncluded).toBe(true)
      expect(customTurn.mode).toBe('LEAD_CAPTURE_PROMPT')
      expect(customTurn.aiDisclosureIncluded).toBe(true)
    })

    it('22. D5-03 超出已发布事实范围的认证/承诺问题返回 HANDOFF_TO_COLLEAGUE', async () => {
      const { service } = createHarness()

      const reply = await service.handleStorefrontChatTurn({
        tenantId: 'tenant-alpha',
        sessionId: 'chat-sess-4',
        visitorMessage: 'Can you guarantee FDA Class III medical certification and sign a 5-year liability warranty?',
        publishedFactsSummary: publishedFacts,
      })

      expect(reply.mode).toBe('HANDOFF_TO_COLLEAGUE')
      expect(reply.aiDisclosureIncluded).toBe(true)
    })

    it('23. D5-05 / A5-22 日预算耗尽时立即降级为 BUDGET_DEGRADED_LEAVE_MESSAGE', async () => {
      const { service } = createHarness()

      const reply = await service.handleStorefrontChatTurn({
        tenantId: 'tenant-alpha',
        sessionId: 'chat-sess-5',
        visitorMessage: 'Does Servo Motor X1 support 24V DC?',
        publishedFactsSummary: publishedFacts,
        dailyChatBudgetExhausted: true,
      })

      expect(reply.mode).toBe('BUDGET_DEGRADED_LEAVE_MESSAGE')
    })

    it('24. D2 / D5-04 日志摘要 redactedLogSafePreview 绝不包含访客明文邮箱与电话', async () => {
      const { service } = createHarness()

      const reply = await service.handleStorefrontChatTurn({
        tenantId: 'tenant-alpha',
        sessionId: 'chat-sess-6',
        visitorMessage: 'Please send Servo Motor X1 24V DC datasheet to buyer.private@corp-de.com or call +49-170-9876543.',
        publishedFactsSummary: publishedFacts,
      })

      expect(reply.redactedLogSafePreview).not.toContain('buyer.private@corp-de.com')
      expect(reply.redactedLogSafePreview).not.toContain('+49-170-9876543')
      expect(reply.redactedLogSafePreview).not.toContain('9876543')
    })
  })
})
