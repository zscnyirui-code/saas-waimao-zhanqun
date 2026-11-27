import { createHash } from 'node:crypto'
import type { AuditEntry, FactRecord, StaffRole } from '@platform/core'
import { AppError } from '@platform/core'
import type { ContentPillar } from '@platform/industry-packs'
import { describe, expect, it } from 'vitest'
import { createGrowthOpsService, createImmutableAuditLedger } from '../src/index.ts'

const GENESIS_HASH = '0'.repeat(64)

function makeFact(overrides: Partial<FactRecord> & Pick<FactRecord, 'id' | 'status'>): FactRecord {
  return {
    subjectType: 'PRODUCT',
    subjectId: 'prod-1',
    attributeKey: 'wattage',
    value: { t: 'number', n: 24, unit: 'W' },
    riskLevel: 'LOW',
    validUntil: null,
    ...overrides,
  }
}

const SAMPLE_PILLARS: readonly ContentPillar[] = [
  {
    code: 'PRODUCT_SPEC',
    labels: { 'zh-CN': '产品参数', en: 'Product Specifications' },
  },
  {
    code: 'CERTIFICATION',
    labels: { 'zh-CN': '认证与品质', en: 'Certifications & Quality' },
  },
]

function makeAuditEntry(overrides?: Partial<AuditEntry>): AuditEntry {
  return {
    tenantId: 'tenant-a',
    actor: { type: 'USER', id: 'user-1' },
    action: 'fact.confirm',
    targetType: 'FACT',
    targetId: 'fact-101',
    ip: '203.0.113.10',
    metadata: { note: 'ok', count: 1 },
    ...overrides,
  }
}

describe('I3 不可篡改 SHA-256 哈希链审计日志 (ImmutableAuditLedger)', () => {
  it('连续写入保持 prevHash 等于上一条 entryHash（首条为全 0 创世哈希）且链完整性校验通过', async () => {
    let tickMs = Date.parse('2026-11-20T08:00:00.000Z')
    const ledger = createImmutableAuditLedger({
      now: () => {
        const current = new Date(tickMs)
        tickMs += 1000
        return current
      },
    })

    const emptyVerify = ledger.verifyChainIntegrity()
    expect(emptyVerify).toEqual({ intact: true, totalRecords: 0, brokenAtSeq: null })

    await ledger.record(makeAuditEntry({ action: 'fact.confirm', targetId: 'fact-1' }))
    await ledger.record(makeAuditEntry({ action: 'release.publish', targetType: 'RELEASE', targetId: 'rel-1' }))
    await ledger.record(makeAuditEntry({ action: 'domain.add', targetType: 'DOMAIN', targetId: 'dom-1' }))

    const records = ledger.allRecordsReadonly()
    expect(records).toHaveLength(3)

    const [first, second, third] = records
    expect(first?.prevHash).toBe(GENESIS_HASH)
    expect(first?.entryHash).toMatch(/^[0-9a-f]{64}$/)
    expect(second?.prevHash).toBe(first?.entryHash)
    expect(second?.entryHash).toMatch(/^[0-9a-f]{64}$/)
    expect(third?.prevHash).toBe(second?.entryHash)
    expect(third?.entryHash).toMatch(/^[0-9a-f]{64}$/)
    expect(new Set([first?.entryHash, second?.entryHash, third?.entryHash]).size).toBe(3)
    expect(second?.seq).toBeGreaterThan(first?.seq ?? -1)
    expect(third?.seq).toBeGreaterThan(second?.seq ?? -1)

    expect(ledger.verifyChainIntegrity()).toEqual({
      intact: true,
      totalRecords: 3,
      brokenAtSeq: null,
    })
  })

  it('返回的记录与 safeMetadata 深度 Object.freeze，运行时直接修改抛 TypeError', async () => {
    const ledger = createImmutableAuditLedger({
      now: () => new Date('2026-11-20T09:00:00.000Z'),
    })

    await ledger.record(
      makeAuditEntry({
        metadata: {
          stage: 'qa',
          nested: { step: 1, tags: ['ce', 'ul'] },
        },
      }),
    )

    const records = ledger.allRecordsReadonly()
    expect(Object.isFrozen(records)).toBe(true)
    const first = records[0]
    expect(first).toBeDefined()
    if (!first) return

    expect(Object.isFrozen(first)).toBe(true)
    expect(Object.isFrozen(first.safeMetadata)).toBe(true)

    expect(() => {
      ;(first as { action: string }).action = 'tampered.action'
    }).toThrow(TypeError)

    expect(() => {
      ;(first.safeMetadata as Record<string, unknown>).stage = 'tampered'
    }).toThrow(TypeError)

    const nested = first.safeMetadata.nested as Record<string, unknown> | undefined
    if (nested) {
      expect(Object.isFrozen(nested)).toBe(true)
      expect(() => {
        nested.step = 999
      }).toThrow(TypeError)
    }

    expect(() => {
      ;(records as unknown[]).push(first)
    }).toThrow(TypeError)
  })

  it('I3-06 自动剥离或脱敏 metadata 中的邮箱、电话与密钥字段，绝不保存明文 PII 或密钥', async () => {
    const ledger = createImmutableAuditLedger({
      now: () => new Date('2026-11-20T10:00:00.000Z'),
    })

    await ledger.record(
      makeAuditEntry({
        metadata: {
          factId: 'fact-safe-001',
          safeCount: 4,
          apiKey: 'test-secret-api-key-12345',
          secret: 'test-secret-value-999',
          token: 'test-token-value-888',
          password: 'test-password-value-777',
          contactEmail: 'alice.buyer@example.com',
          phone: '+86-13800138000',
          summaryText: 'Contact sales@vendor.test or call +1-415-555-0199 with bearer info',
          nested: {
            accessToken: 'test-nested-token-666',
            email: 'nested.user@example.org',
          },
        },
      }),
    )

    const [record] = ledger.queryForTenant('tenant-a')
    expect(record).toBeDefined()
    if (!record) return

    expect(record.safeMetadata.factId).toBe('fact-safe-001')
    expect(record.safeMetadata.safeCount).toBe(4)

    const serialized = JSON.stringify(record.safeMetadata)
    expect(serialized).not.toContain('test-secret-api-key-12345')
    expect(serialized).not.toContain('test-secret-value-999')
    expect(serialized).not.toContain('test-token-value-888')
    expect(serialized).not.toContain('test-password-value-777')
    expect(serialized).not.toContain('test-nested-token-666')
    expect(serialized).not.toContain('alice.buyer@example.com')
    expect(serialized).not.toContain('sales@vendor.test')
    expect(serialized).not.toContain('nested.user@example.org')
    expect(serialized).not.toContain('13800138000')
    expect(serialized).not.toContain('415-555-0199')
  })

  it('queryForTenant 严格按租户隔离，绝不泄漏其他租户或平台级日志', async () => {
    const ledger = createImmutableAuditLedger({
      now: () => new Date('2026-11-20T11:00:00.000Z'),
    })

    await ledger.record(makeAuditEntry({ tenantId: 'tenant-a', targetId: 't-a-1' }))
    await ledger.record(makeAuditEntry({ tenantId: 'tenant-b', targetId: 't-b-1' }))
    await ledger.record(makeAuditEntry({ tenantId: null, actor: { type: 'STAFF', id: 'staff-1' }, targetId: 'plat-1' }))
    await ledger.record(makeAuditEntry({ tenantId: 'tenant-a', targetId: 't-a-2' }))

    const tenantALogs = ledger.queryForTenant('tenant-a')
    const tenantBLogs = ledger.queryForTenant('tenant-b')

    expect(tenantALogs).toHaveLength(2)
    expect(tenantALogs.every((r) => r.tenantId === 'tenant-a')).toBe(true)
    expect(tenantALogs.map((r) => r.targetId)).toEqual(['t-a-1', 't-a-2'])

    expect(tenantBLogs).toHaveLength(1)
    expect(tenantBLogs[0]?.targetId).toBe('t-b-1')
  })

  it('exportDailyDigest 准确输出指定日期前缀的日志条数与链尾摘要', async () => {
    let currentIso = '2026-11-20T09:00:00.000Z'
    const ledger = createImmutableAuditLedger({
      now: () => new Date(currentIso),
    })

    await ledger.record(makeAuditEntry({ targetId: 'day1-a' }))
    currentIso = '2026-11-20T23:59:00.000Z'
    await ledger.record(makeAuditEntry({ targetId: 'day1-b' }))
    currentIso = '2026-11-21T01:00:00.000Z'
    await ledger.record(makeAuditEntry({ targetId: 'day2-a' }))

    const records = ledger.allRecordsReadonly()
    const digestDay1 = ledger.exportDailyDigest('2026-11-20')
    expect(digestDay1).toEqual({
      date: '2026-11-20',
      count: 2,
      tipHash: records[1]?.entryHash,
    })

    const digestDay2 = ledger.exportDailyDigest('2026-11-21')
    expect(digestDay2).toEqual({
      date: '2026-11-21',
      count: 1,
      tipHash: records[2]?.entryHash,
    })

    const digestEmpty = ledger.exportDailyDigest('2026-11-22')
    expect(digestEmpty.date).toBe('2026-11-22')
    expect(digestEmpty.count).toBe(0)
  })
})

describe('F1 / F2 / F4 社媒连接、周计划生成与媒体守卫', () => {
  it('generateWeeklyContentPlan 仅使用 status === CONFIRMED 的事实与传入支柱生成 PLANNED 排期', () => {
    const service = createGrowthOpsService({
      now: () => new Date('2026-11-23T08:00:00.000Z'),
    })

    const facts: readonly FactRecord[] = [
      makeFact({ id: 'fact-draft', status: 'DRAFT' }),
      makeFact({ id: 'fact-rejected', status: 'REJECTED' }),
      makeFact({ id: 'fact-expired', status: 'EXPIRED' }),
      makeFact({ id: 'fact-superseded', status: 'SUPERSEDED' }),
      makeFact({ id: 'fact-confirmed-1', status: 'CONFIRMED' }),
      makeFact({ id: 'fact-confirmed-2', status: 'CONFIRMED', attributeKey: 'lumen', value: { t: 'number', n: 3200, unit: 'lm' } }),
    ]

    const slots = service.generateWeeklyContentPlan({
      tenantId: 'tenant-a',
      platforms: ['linkedin', 'instagram'],
      pillars: SAMPLE_PILLARS,
      confirmedFacts: facts,
      weekStartIso: '2026-11-23T00:00:00.000Z',
    })

    expect(slots.length).toBeGreaterThanOrEqual(2)
    const allowedFactIds = new Set(['fact-confirmed-1', 'fact-confirmed-2'])
    const allowedPillarCodes = new Set(SAMPLE_PILLARS.map((p) => p.code))

    for (const slot of slots) {
      expect(slot.tenantId).toBe('tenant-a')
      expect(slot.status).toBe('PLANNED')
      expect(['linkedin', 'instagram']).toContain(slot.platform)
      expect(allowedPillarCodes.has(slot.pillarCode)).toBe(true)
      expect(allowedFactIds.has(slot.sourceFactId)).toBe(true)
      expect(Date.parse(slot.scheduledAtIso)).toBeGreaterThanOrEqual(Date.parse('2026-11-23T00:00:00.000Z'))
    }
  })

  it('generateWeeklyContentPlan 没有任何 CONFIRMED 事实时抛 AppError(precondition_failed)', () => {
    const service = createGrowthOpsService()

    expect(() =>
      service.generateWeeklyContentPlan({
        tenantId: 'tenant-a',
        platforms: ['linkedin'],
        pillars: SAMPLE_PILLARS,
        confirmedFacts: [],
        weekStartIso: '2026-11-23T00:00:00.000Z',
      }),
    ).toThrow(AppError)

    try {
      service.generateWeeklyContentPlan({
        tenantId: 'tenant-a',
        platforms: ['linkedin'],
        pillars: SAMPLE_PILLARS,
        confirmedFacts: [makeFact({ id: 'fact-draft', status: 'DRAFT' }), makeFact({ id: 'fact-expired', status: 'EXPIRED' })],
        weekStartIso: '2026-11-23T00:00:00.000Z',
      })
      expect.unreachable('should throw precondition_failed when no confirmed facts exist')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      if (err instanceof AppError) {
        expect(err.code).toBe('precondition_failed')
      }
    }
  })

  it('disconnectSocialAccount 断开指定平台账号时联动取消该租户该平台全部 PLANNED 排期并返回取消数', () => {
    const service = createGrowthOpsService()

    const liAccountA = service.connectSocialAccount({
      tenantId: 'tenant-a',
      platform: 'linkedin',
      handle: '@led-factory-a',
      tokenExpiresAtIso: '2026-12-31T00:00:00.000Z',
    })
    const igAccountA = service.connectSocialAccount({
      tenantId: 'tenant-a',
      platform: 'instagram',
      handle: '@led_factory_a',
      tokenExpiresAtIso: '2026-12-31T00:00:00.000Z',
    })
    const liAccountB = service.connectSocialAccount({
      tenantId: 'tenant-b',
      platform: 'linkedin',
      handle: '@appliance-b',
      tokenExpiresAtIso: '2026-12-31T00:00:00.000Z',
    })

    expect(liAccountA.status).toBe('CONNECTED')
    expect(liAccountA.platform).toBe('linkedin')

    const facts = [makeFact({ id: 'fact-confirmed-1', status: 'CONFIRMED' })]
    const slotsA = service.generateWeeklyContentPlan({
      tenantId: 'tenant-a',
      platforms: ['linkedin', 'instagram'],
      pillars: SAMPLE_PILLARS,
      confirmedFacts: facts,
      weekStartIso: '2026-11-23T00:00:00.000Z',
    })
    const slotsB = service.generateWeeklyContentPlan({
      tenantId: 'tenant-b',
      platforms: ['linkedin'],
      pillars: SAMPLE_PILLARS,
      confirmedFacts: facts,
      weekStartIso: '2026-11-23T00:00:00.000Z',
    })

    const expectedLiA = slotsA.filter((s) => s.platform === 'linkedin').length
    const expectedIgA = slotsA.filter((s) => s.platform === 'instagram').length
    expect(expectedLiA).toBeGreaterThan(0)
    expect(expectedIgA).toBeGreaterThan(0)

    const disconnectedLiA = service.disconnectSocialAccount('tenant-a', liAccountA.id)
    expect(disconnectedLiA).toEqual({ cancelledPlannedPosts: expectedLiA })

    // 重复断开不再重复取消，且同一租户的其他平台仍保留
    expect(service.disconnectSocialAccount('tenant-a', liAccountA.id)).toEqual({ cancelledPlannedPosts: 0 })
    expect(service.disconnectSocialAccount('tenant-a', igAccountA.id)).toEqual({ cancelledPlannedPosts: expectedIgA })

    // 其他租户同平台排期不受影响
    expect(service.disconnectSocialAccount('tenant-b', liAccountB.id)).toEqual({ cancelledPlannedPosts: slotsB.length })
  })

  it('validateMediaComposition 严禁 AI 生成图作为主商品图（决策 44）', () => {
    const service = createGrowthOpsService()

    try {
      service.validateMediaComposition({
        origin: 'AI',
        isPrimaryProductImage: true,
        hasC2paOrAiMetadata: true,
        hasVisibleOrTextDisclosure: true,
      })
      expect.unreachable('AI image must not be allowed as primary product image')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      if (err instanceof AppError) {
        expect(err.code).toBe('validation_failed')
      }
    }
  })

  it('validateMediaComposition 强制 AI 媒体双标签（元数据与可见/文本披露），并放行合规媒体', () => {
    const service = createGrowthOpsService()

    for (const badCase of [
      { origin: 'AI' as const, isPrimaryProductImage: false, hasC2paOrAiMetadata: false, hasVisibleOrTextDisclosure: true },
      { origin: 'AI' as const, isPrimaryProductImage: false, hasC2paOrAiMetadata: true, hasVisibleOrTextDisclosure: false },
      { origin: 'AI' as const, isPrimaryProductImage: false, hasC2paOrAiMetadata: false, hasVisibleOrTextDisclosure: false },
    ]) {
      try {
        service.validateMediaComposition(badCase)
        expect.unreachable('AI media missing metadata or disclosure must fail validation')
      } catch (err) {
        expect(err).toBeInstanceOf(AppError)
        if (err instanceof AppError) {
          expect(err.code).toBe('validation_failed')
        }
      }
    }

    expect(() =>
      service.validateMediaComposition({
        origin: 'AI',
        isPrimaryProductImage: false,
        hasC2paOrAiMetadata: true,
        hasVisibleOrTextDisclosure: true,
      }),
    ).not.toThrow()

    expect(() =>
      service.validateMediaComposition({
        origin: 'MERCHANT',
        isPrimaryProductImage: true,
        hasC2paOrAiMetadata: false,
        hasVisibleOrTextDisclosure: false,
      }),
    ).not.toThrow()
  })
})

describe('G1..G4 无 Cookie 隐私统计、爬虫过滤、社媒归因与经营周报', () => {
  it('recordStorefrontVisit 始终返回 setCookieHeader: null 且计入正常访客', () => {
    const service = createGrowthOpsService()

    const first = service.recordStorefrontVisit({
      tenantId: 'tenant-a',
      pathname: '/products/panel-light-24w',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36',
      referrerHost: 'google.com',
    })
    const second = service.recordStorefrontVisit({
      tenantId: 'tenant-a',
      pathname: '/products/panel-light-24w',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:130.0) Gecko/20100101 Firefox/130.0',
      socialPostId: 'post-li-001',
      utmCampaign: 'q4-lighting',
    })

    expect(first).toEqual({ counted: true, setCookieHeader: null })
    expect(second).toEqual({ counted: true, setCookieHeader: null })

    const digest = service.buildWeeklyDigest('tenant-a')
    expect(digest.totalVisits).toBe(2)
    expect(digest.socialAttributedVisits).toBe(1)
    expect(digest.botFilteredCount).toBe(0)
  })

  it('recordStorefrontVisit 自动过滤常见爬虫 UA，不计入有效访问与社媒归因', () => {
    const service = createGrowthOpsService()
    const botAgents = [
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
      'Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/120.0.0.0 Safari/537.36',
    ]

    for (const userAgent of botAgents) {
      const outcome = service.recordStorefrontVisit({
        tenantId: 'tenant-a',
        pathname: '/',
        userAgent,
        socialPostId: 'post-should-not-count-for-bot',
      })
      expect(outcome).toEqual({ counted: false, setCookieHeader: null })
    }

    service.recordStorefrontVisit({
      tenantId: 'tenant-a',
      pathname: '/',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
    })

    const digest = service.buildWeeklyDigest('tenant-a')
    expect(digest.botFilteredCount).toBe(4)
    expect(digest.totalVisits).toBe(1)
    expect(digest.socialAttributedVisits).toBe(0)
  })

  it('recordAttributedInquiry 与 buildWeeklyDigest 准确计算询盘归因与转化率万分比 conversionRateBps', () => {
    const service = createGrowthOpsService()

    for (let i = 0; i < 4; i += 1) {
      service.recordStorefrontVisit({
        tenantId: 'tenant-a',
        pathname: '/products',
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        socialPostId: i < 2 ? `post-${i}` : undefined,
      })
    }
    service.recordStorefrontVisit({
      tenantId: 'tenant-a',
      pathname: '/products',
      userAgent: 'Googlebot/2.1',
    })

    service.recordAttributedInquiry({ tenantId: 'tenant-a', socialPostId: 'post-0' })
    service.recordAttributedInquiry({ tenantId: 'tenant-a' })

    const digest = service.buildWeeklyDigest('tenant-a')
    expect(digest).toEqual({
      tenantId: 'tenant-a',
      totalVisits: 4,
      botFilteredCount: 1,
      totalInquiries: 2,
      socialAttributedVisits: 2,
      socialAttributedInquiries: 1,
      conversionRateBps: 5000,
    })
  })

  it('buildWeeklyDigest 多租户完全隔离且零访问时 conversionRateBps 为 0', () => {
    const service = createGrowthOpsService()

    service.recordStorefrontVisit({
      tenantId: 'tenant-a',
      pathname: '/',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      socialPostId: 'post-1',
    })
    service.recordAttributedInquiry({ tenantId: 'tenant-a', socialPostId: 'post-1' })

    expect(service.buildWeeklyDigest('tenant-b')).toEqual({
      tenantId: 'tenant-b',
      totalVisits: 0,
      botFilteredCount: 0,
      totalInquiries: 0,
      socialAttributedVisits: 0,
      socialAttributedInquiries: 0,
      conversionRateBps: 0,
    })
  })
})

describe('I1 / I2 运营跨租户访问留痕与恶意租户紧急冻结', () => {
  it('executeStaffCrossTenantAction 缺少 ticketId 或 reason 时抛 AppError(invalid_input) 且不写入审计', async () => {
    const service = createGrowthOpsService()

    for (const invalidInput of [
      {
        staffId: 'staff-1',
        staffRole: 'OPERATIONS' as StaffRole,
        targetTenantId: 'tenant-a',
        ticketId: '',
        reason: 'Customer support ticket verification',
        action: 'inspect_site',
      },
      {
        staffId: 'staff-1',
        staffRole: 'OPERATIONS' as StaffRole,
        targetTenantId: 'tenant-a',
        ticketId: 'INC-1001',
        reason: '   ',
        action: 'inspect_site',
      },
    ]) {
      try {
        await service.executeStaffCrossTenantAction(invalidInput)
        expect.unreachable('should reject with invalid_input when ticketId or reason is missing')
      } catch (err) {
        expect(err).toBeInstanceOf(AppError)
        if (err instanceof AppError) {
          expect(err.code).toBe('invalid_input')
        }
      }
    }

    expect(service.auditLedger.allRecordsReadonly()).toHaveLength(0)
  })

  it('executeStaffCrossTenantAction 合规执行后写入带有工单与理由的审计记录', async () => {
    const service = createGrowthOpsService({
      now: () => new Date('2026-11-24T12:00:00.000Z'),
    })

    await service.executeStaffCrossTenantAction({
      staffId: 'staff-ops-42',
      staffRole: 'OPERATIONS',
      targetTenantId: 'tenant-a',
      ticketId: 'INC-2026-881',
      reason: 'Verify DNS propagation issue reported by merchant',
      action: 'inspect_domain_config',
    })

    const logs = service.auditLedger.queryForTenant('tenant-a')
    expect(logs).toHaveLength(1)
    const [entry] = logs
    expect(entry?.actorKind).toBe('STAFF')
    expect(entry?.actorId).toBe('staff-ops-42')
    expect(JSON.stringify(entry)).toContain('INC-2026-881')
    expect(service.auditLedger.verifyChainIntegrity().intact).toBe(true)
  })

  it('emergencyFreezeTenant 拒绝无权限平台角色与空理由', async () => {
    const service = createGrowthOpsService()

    expect(service.isTenantEmergencyFrozen('tenant-a')).toBe(false)

    try {
      await service.emergencyFreezeTenant({
        staffId: 'staff-support-1',
        staffRole: 'SUPPORT',
        tenantId: 'tenant-a',
        reason: 'Suspected abuse',
      })
      expect.unreachable('SUPPORT role must not be allowed to emergency freeze')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      if (err instanceof AppError) {
        expect(err.code).toBe('forbidden')
      }
    }

    try {
      await service.emergencyFreezeTenant({
        staffId: 'staff-fin-1',
        staffRole: 'FINANCE_OPS',
        tenantId: 'tenant-a',
        reason: 'Suspected abuse',
      })
      expect.unreachable('FINANCE_OPS role must not be allowed to emergency freeze')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      if (err instanceof AppError) {
        expect(err.code).toBe('forbidden')
      }
    }

    try {
      await service.emergencyFreezeTenant({
        staffId: 'staff-admin-1',
        staffRole: 'PLATFORM_ADMIN',
        tenantId: 'tenant-a',
        reason: '   ',
      })
      expect.unreachable('empty reason must be rejected')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      if (err instanceof AppError) {
        expect(err.code).toBe('invalid_input')
      }
    }

    expect(service.isTenantEmergencyFrozen('tenant-a')).toBe(false)
  })

  it('emergencyFreezeTenant 一键冻结租户、暂停自动化、取消全部 PLANNED 社媒槽位并记录审计', async () => {
    const service = createGrowthOpsService({
      now: () => new Date('2026-11-24T15:30:00.000Z'),
    })

    const confirmedFacts = [makeFact({ id: 'fact-confirmed-1', status: 'CONFIRMED' })]
    const slotsA = service.generateWeeklyContentPlan({
      tenantId: 'tenant-a',
      platforms: ['linkedin', 'x'],
      pillars: SAMPLE_PILLARS,
      confirmedFacts,
      weekStartIso: '2026-11-23T00:00:00.000Z',
    })
    const slotsB = service.generateWeeklyContentPlan({
      tenantId: 'tenant-b',
      platforms: ['linkedin'],
      pillars: SAMPLE_PILLARS,
      confirmedFacts,
      weekStartIso: '2026-11-23T00:00:00.000Z',
    })
    expect(slotsA.length).toBeGreaterThan(0)
    expect(slotsB.length).toBeGreaterThan(0)

    const freezeResult = await service.emergencyFreezeTenant({
      staffId: 'staff-reviewer-7',
      staffRole: 'REVIEWER',
      tenantId: 'tenant-a',
      reason: 'Confirmed malicious phishing redirect',
    })

    expect(freezeResult).toEqual({
      siteFrozen: true,
      automationsPaused: true,
      cancelledSlots: slotsA.length,
    })
    expect(service.isTenantEmergencyFrozen('tenant-a')).toBe(true)
    expect(service.isTenantEmergencyFrozen('tenant-b')).toBe(false)

    // 验证审计落盘与跨租户无波及
    const tenantALogs = service.auditLedger.queryForTenant('tenant-a')
    expect(tenantALogs.length).toBeGreaterThanOrEqual(1)
    expect(tenantALogs.some((r) => r.actorId === 'staff-reviewer-7')).toBe(true)

    // tenant-b 的槽位未被取消
    const freezeB = await service.emergencyFreezeTenant({
      staffId: 'staff-admin-1',
      staffRole: 'PLATFORM_ADMIN',
      tenantId: 'tenant-b',
      reason: 'Secondary check',
    })
    expect(freezeB.cancelledSlots).toBe(slotsB.length)
  })
})

describe('I5 GDPR/PDPA 合规工单与 I6 5 分钟合成探针 SLO', () => {
  it('openComplianceTicket 将请求人邮箱转为 SHA-256 哈希存储（不含明文）并设置 30 天履约截止期', () => {
    const service = createGrowthOpsService()
    const email = 'buyer.alice@example.com'
    const expectedHash = createHash('sha256').update(email).digest('hex')

    const ticket = service.openComplianceTicket({
      tenantId: 'tenant-a',
      kind: 'DATA_EXPORT',
      requesterEmail: email,
      nowIso: '2026-11-01T10:00:00.000Z',
    })

    expect(ticket.tenantId).toBe('tenant-a')
    expect(ticket.kind).toBe('DATA_EXPORT')
    expect(ticket.status).toBe('OPEN')
    expect(ticket.requesterEmailHash).toBe(expectedHash)
    expect(ticket.dueAtIso).toBe('2026-12-01T10:00:00.000Z')
    expect(JSON.stringify(ticket)).not.toContain(email)
  })

  it('completeComplianceTicket 校验租户归属并完成合规工单闭环且写审计日志', async () => {
    const service = createGrowthOpsService({
      now: () => new Date('2026-11-05T14:00:00.000Z'),
    })

    const ticket = service.openComplianceTicket({
      tenantId: 'tenant-a',
      kind: 'DATA_ERASURE',
      requesterEmail: 'gdpr.user@example.com',
      nowIso: '2026-11-01T00:00:00.000Z',
    })

    expect(() => service.completeComplianceTicket('tenant-b', ticket.id)).toThrow(AppError)

    const completed = service.completeComplianceTicket('tenant-a', ticket.id)
    expect(completed.id).toBe(ticket.id)
    expect(completed.status).toBe('COMPLETED')
    expect(completed.requesterEmailHash).toBe(ticket.requesterEmailHash)

    // 异步/同步写审计均应已记录
    await Promise.resolve()
    const logs = service.auditLedger.queryForTenant('tenant-a')
    expect(logs.length).toBeGreaterThanOrEqual(1)
    expect(JSON.stringify(logs)).not.toContain('gdpr.user@example.com')
  })

  it('recordSyntheticProbe 与 evaluateTenantSlo 在 5xx/超时错误率超过阈值时返回 healthy: false', () => {
    const service = createGrowthOpsService()

    for (let i = 0; i < 18; i += 1) {
      service.recordSyntheticProbe({
        tenantId: 'tenant-a',
        target: 'HOMEPAGE',
        statusCode: 200,
        latencyMs: 90,
      })
    }
    service.recordSyntheticProbe({
      tenantId: 'tenant-a',
      target: 'INQUIRY_API',
      statusCode: 503,
      latencyMs: 1200,
    })
    service.recordSyntheticProbe({
      tenantId: 'tenant-a',
      target: 'INQUIRY_API',
      statusCode: 504,
      latencyMs: 5000,
    })

    const slo = service.evaluateTenantSlo('tenant-a')
    expect(slo.errorRateBps).toBe(1000)
    expect(slo.healthy).toBe(false)
    expect(slo.p95LatencyMs).toBeGreaterThanOrEqual(1200)
  })

  it('evaluateTenantSlo 正常水位返回 healthy: true、准确 p95LatencyMs 且保持租户隔离与阈值可配', () => {
    const service = createGrowthOpsService()

    // tenant-a: 18 次 80ms + 2 次 450ms -> 任意标准 P95 算法均为 450ms，0 错误
    for (let i = 0; i < 18; i += 1) {
      service.recordSyntheticProbe({
        tenantId: 'tenant-a',
        target: 'HOMEPAGE',
        statusCode: 200,
        latencyMs: 80,
      })
    }
    for (let i = 0; i < 2; i += 1) {
      service.recordSyntheticProbe({
        tenantId: 'tenant-a',
        target: 'INQUIRY_API',
        statusCode: 200,
        latencyMs: 450,
      })
    }

    // tenant-b: 5% 错误率（500 bps）
    for (let i = 0; i < 19; i += 1) {
      service.recordSyntheticProbe({
        tenantId: 'tenant-b',
        target: 'HOMEPAGE',
        statusCode: 200,
        latencyMs: 50,
      })
    }
    service.recordSyntheticProbe({
      tenantId: 'tenant-b',
      target: 'HOMEPAGE',
      statusCode: 502,
      latencyMs: 300,
    })

    const sloA = service.evaluateTenantSlo('tenant-a')
    expect(sloA).toEqual({
      healthy: true,
      errorRateBps: 0,
      p95LatencyMs: 450,
    })

    expect(service.evaluateTenantSlo('tenant-b', 100)).toEqual({
      healthy: false,
      errorRateBps: 500,
      p95LatencyMs: expect.any(Number),
    })
    expect(service.evaluateTenantSlo('tenant-b', 500).healthy).toBe(true)
  })
})
