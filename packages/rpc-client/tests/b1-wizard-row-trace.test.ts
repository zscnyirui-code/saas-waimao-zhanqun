// B1-15 / B2-07 (B1-WIZARD-ROW-TRACE): 向导结构化导入在过滤无效条目后保留原文件与过滤前条目引用（entry:N），
// 使同一文件内的材质冲突与同值重复项在冲突列表、确认回执与 CSV 导出中均可按事实追溯。
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
import type { FactConflictGroup, LedgerFactEntry, ProductCatalogItem } from '@platform/catalog-facts'
import type { FactRecord } from '@platform/core'
import { createVisualEditorEngine } from '@platform/editor-engine'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAdminRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function parseCsvById(csv: string): Map<string, Record<string, string>> {
  const [header, ...rows] = csv.trimEnd().split(/\r?\n/)
  if (!header) throw new Error('Expected exported ledger CSV header')
  const columns = header.split(',')
  const byId = new Map<string, Record<string, string>>()
  for (const row of rows) {
    const cells = row.split(',')
    expect(cells).toHaveLength(columns.length)
    const record = Object.fromEntries(columns.map((column, i) => [column, cells[i] ?? '']))
    byId.set(record.id ?? '', record)
  }
  return byId
}

describe('B1-WIZARD-ROW-TRACE 向导导入后保留同文件候选的原始条目位置', () => {
  it('同一导出表过滤空白条目后在冲突、确认回执与导出中保留过滤前 entry:N 出处并区分同值重复项', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    const network = vi.fn(() => {
      throw new Error('Wizard structured import test must not perform live network calls')
    })
    vi.stubGlobal('fetch', network)

    const confirmedAtIso = '2026-12-14T09:00:00.000Z'
    const secondConfirmedAtIso = '2026-12-14T09:15:00.000Z'
    const now = () => new Date(confirmedAtIso)
    const runtime = createPlatformBackendRuntime({ now })
    const { tenancy, adapters, growthOps } = runtime

    const ip = '192.0.2.88'
    const otp = await tenancy.requestLoginOtp({ email: 'owner@row-trace.example', ip })
    if (!otp.codeForLocalDevOnly) throw new Error('Expected local sandbox OTP')
    const { tenant, owner } = await tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly,
      userId: randomUUID(),
      tenantName: 'Row Trace Lighting Co',
      tenantSlug: 'row-trace-lighting',
      idempotencyKey: 'register-row-trace-lighting',
      ip,
    })

    const tenantId = tenant.id
    const userId = owner.userId
    const sessionToken = randomUUID()
    const apiServer = createPlatformApiServer({
      runtime,
      resolveAdminSession: (token) => (token === sessionToken ? { tenantId, userId } : null),
    })
    const audit = growthOps.auditLedger
    mountExtendedDomainProcedures({
      runtime,
      apiServer,
      editor: createVisualEditorEngine({ audit, now }),
      marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps, now }),
      scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => [tenantId], now }),
      webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit, now }),
    })

    const rpc = createAdminRpcClient({
      baseUrl: 'https://admin.platform.local',
      getBearerToken: () => sessionToken,
      fetchImpl: (request) => apiServer.handleAdminFetch(request),
    })

    const lampA = await rpc.call<ProductCatalogItem>('products.upsert', {
      modelCode: 'Lamp-A',
      categoryCode: 'commercial_lighting',
      variants: [{ sku: 'LA-01', attributes: {} }],
    })
    const lampB = await rpc.call<ProductCatalogItem>('products.upsert', {
      modelCode: 'Lamp-B',
      categoryCode: 'commercial_lighting',
      variants: [{ sku: 'LB-01', attributes: {} }],
    })

    const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'req-row-trace' })
    const sheetName = 'materials-export.csv'

    // 单一文件五条结构化向导输入：
    // entry:1 Lamp-A Glass
    // entry:2 Lamp-A 空白（被 B1 出处/值门禁丢弃）
    // entry:3 Lamp-A Steel
    // entry:4 Lamp-A Glass（与 entry:1 同文件同主体同值重复项）
    // entry:5 Lamp-B Aluminum（空白行之后的另一商品主体）
    const importRes = await runtime.orchestration.importExternalMaterialsInWizard(ctx, {
      tenantId,
      sourceKind: 'SPREADSHEET_EXPORT',
      sourceUrlOrRef: sheetName,
      ownershipAttested: true,
      rawEntries: [
        { subjectType: 'PRODUCT', subjectId: lampA.id, attributeKey: 'material', rawValue: 'Glass' },
        { subjectType: 'PRODUCT', subjectId: lampA.id, attributeKey: 'material', rawValue: '   ' },
        { subjectType: 'PRODUCT', subjectId: lampA.id, attributeKey: 'material', rawValue: 'Steel' },
        { subjectType: 'PRODUCT', subjectId: lampA.id, attributeKey: 'material', rawValue: 'Glass' },
        { subjectType: 'PRODUCT', subjectId: lampB.id, attributeKey: 'material', rawValue: 'Aluminum' },
      ],
    })
    expect(importRes.importedCandidateCount).toBe(4)

    // 1. 冲突列表：Lamp-A 的三条候选保留原文件与过滤前 entry:1 / entry:3 / entry:4，不退化为过滤后 1/2/3 或物理行号 row:*
    const conflictGroups = await rpc.call<FactConflictGroup[]>('facts.listConflicts')
    expect(conflictGroups).toHaveLength(1)
    const group = conflictGroups[0]
    expect(group).toMatchObject({
      subjectType: 'PRODUCT',
      subjectId: lampA.id,
      attributeKey: 'material',
    })
    expect(group?.candidates).toHaveLength(3)

    const candidates = group?.candidates ?? []
    expect(
      candidates.map((c) => ({
        subjectId: c.subjectId,
        sourceKind: c.sourceKind,
        sourceFileId: c.sourceFileId,
        sourceRowOrRegion: (c as LedgerFactEntry & { sourceRowOrRegion?: string | null }).sourceRowOrRegion,
        value: c.value,
        status: c.status,
      })),
    ).toEqual([
      {
        subjectId: lampA.id,
        sourceKind: 'FILE_EXTRACTED',
        sourceFileId: sheetName,
        sourceRowOrRegion: 'entry:1',
        value: { t: 'text', text: 'Glass' },
        status: 'DRAFT',
      },
      {
        subjectId: lampA.id,
        sourceKind: 'FILE_EXTRACTED',
        sourceFileId: sheetName,
        sourceRowOrRegion: 'entry:3',
        value: { t: 'text', text: 'Steel' },
        status: 'DRAFT',
      },
      {
        subjectId: lampA.id,
        sourceKind: 'FILE_EXTRACTED',
        sourceFileId: sheetName,
        sourceRowOrRegion: 'entry:4',
        value: { t: 'text', text: 'Glass' },
        status: 'DRAFT',
      },
    ])

    const [glassFirst, steelThird, glassFourth] = candidates
    if (!glassFirst || !steelThird || !glassFourth) {
      throw new Error('Expected three conflict candidates for Lamp-A material')
    }
    expect(glassFirst.id).not.toBe(glassFourth.id)

    // 2. 确认 entry:3 (Steel)：确认回执保留原文件与 entry:3，仅一项 CONFIRMED，两条 Glass 仍保持 DRAFT
    const confirmSteel = await rpc.call<{ confirmed: LedgerFactEntry & { sourceRowOrRegion?: string | null }; supersededFactId: string | null }>(
      'facts.confirm',
      {
        factId: steelThird.id,
        confirmedAtIso,
      },
    )
    expect(confirmSteel.supersededFactId).toBeNull()
    expect(confirmSteel.confirmed).toMatchObject({
      id: steelThird.id,
      subjectType: 'PRODUCT',
      subjectId: lampA.id,
      attributeKey: 'material',
      value: { t: 'text', text: 'Steel' },
      status: 'CONFIRMED',
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: sheetName,
      sourceRowOrRegion: 'entry:3',
      confirmedByUserId: userId,
      confirmedAtIso,
    })

    const activeAfterSteel = await rpc.call<FactRecord[]>('facts.list', { subjectType: 'PRODUCT', subjectId: lampA.id })
    expect(activeAfterSteel).toMatchObject([
      {
        id: steelThird.id,
        subjectType: 'PRODUCT',
        subjectId: lampA.id,
        attributeKey: 'material',
        value: { t: 'text', text: 'Steel' },
        status: 'CONFIRMED',
      },
    ])

    // 两条同值 Glass 候选不再满足 distinctValues >= 2，因此不再虚报值冲突
    expect(await rpc.call<FactConflictGroup[]>('facts.listConflicts')).toEqual([])

    // 3. CSV 导出：四条入账事实均保留各自过滤前 entry:1 / entry:3 / entry:4 / entry:5、主体、文件与确认状态
    const { csv: csvAfterSteel } = await rpc.call<{ csv: string }>('facts.exportCsv')
    const exportedAfterSteel = parseCsvById(csvAfterSteel)
    expect(exportedAfterSteel.size).toBe(4)

    expect(exportedAfterSteel.get(glassFirst.id)).toMatchObject({
      subjectType: 'PRODUCT',
      subjectId: lampA.id,
      attributeKey: 'material',
      value: 'Glass',
      status: 'DRAFT',
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: sheetName,
      sourceRowOrRegion: 'entry:1',
      confirmedByUserId: '',
      confirmedAtIso: '',
    })
    expect(exportedAfterSteel.get(steelThird.id)).toMatchObject({
      subjectType: 'PRODUCT',
      subjectId: lampA.id,
      attributeKey: 'material',
      value: 'Steel',
      status: 'CONFIRMED',
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: sheetName,
      sourceRowOrRegion: 'entry:3',
      confirmedByUserId: userId,
      confirmedAtIso,
    })
    expect(exportedAfterSteel.get(glassFourth.id)).toMatchObject({
      subjectType: 'PRODUCT',
      subjectId: lampA.id,
      attributeKey: 'material',
      value: 'Glass',
      status: 'DRAFT',
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: sheetName,
      sourceRowOrRegion: 'entry:4',
      confirmedByUserId: '',
      confirmedAtIso: '',
    })

    const lampBRow = [...exportedAfterSteel.values()].find((row) => row.subjectId === lampB.id)
    expect(lampBRow).toMatchObject({
      subjectType: 'PRODUCT',
      subjectId: lampB.id,
      attributeKey: 'material',
      value: 'Aluminum',
      status: 'DRAFT',
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: sheetName,
      sourceRowOrRegion: 'entry:5',
    })

    // 4. 改选第二条 Glass（entry:4）：替代 entry:3 为 SUPERSEDED，entry:1 仍为 DRAFT，各自原始条目位置均不混淆
    const confirmSecondGlass = await rpc.call<{
      confirmed: LedgerFactEntry & { sourceRowOrRegion?: string | null }
      supersededFactId: string | null
    }>('facts.confirm', {
      factId: glassFourth.id,
      confirmedAtIso: secondConfirmedAtIso,
    })
    expect(confirmSecondGlass.supersededFactId).toBe(steelThird.id)
    expect(confirmSecondGlass.confirmed).toMatchObject({
      id: glassFourth.id,
      subjectId: lampA.id,
      value: { t: 'text', text: 'Glass' },
      status: 'CONFIRMED',
      sourceFileId: sheetName,
      sourceRowOrRegion: 'entry:4',
    })

    const { csv: csvAfterOverride } = await rpc.call<{ csv: string }>('facts.exportCsv')
    const exportedAfterOverride = parseCsvById(csvAfterOverride)
    expect(exportedAfterOverride.get(glassFirst.id)).toMatchObject({
      status: 'DRAFT',
      sourceFileId: sheetName,
      sourceRowOrRegion: 'entry:1',
    })
    expect(exportedAfterOverride.get(steelThird.id)).toMatchObject({
      status: 'SUPERSEDED',
      supersededByFactId: glassFourth.id,
      sourceFileId: sheetName,
      sourceRowOrRegion: 'entry:3',
    })
    expect(exportedAfterOverride.get(glassFourth.id)).toMatchObject({
      status: 'CONFIRMED',
      sourceFileId: sheetName,
      sourceRowOrRegion: 'entry:4',
      confirmedByUserId: userId,
      confirmedAtIso: secondConfirmedAtIso,
    })
  })

  it('无条目位置的商户手填事实保持 sourceRowOrRegion 为空且与分文件导入互不串扰', async () => {
    const runtime = createPlatformBackendRuntime({ now: () => new Date('2026-12-14T09:30:00.000Z') })
    const { tenancy, catalogFacts } = runtime
    const ip = '192.0.2.89'
    const otp = await tenancy.requestLoginOtp({ email: 'owner@split-control.example', ip })
    const { tenant, owner } = await tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId: randomUUID(),
      tenantName: 'Split Control Co',
      tenantSlug: 'split-control',
      idempotencyKey: 'register-split-control',
      ip,
    })
    const ctx = tenancy.switchTenantContext({ userId: owner.userId, targetTenantId: tenant.id, requestId: 'req-split-control' })

    for (const [file, material] of [
      ['part-1.csv', 'Glass'],
      ['part-2.csv', 'Steel'],
      ['part-3.csv', 'Glass'],
    ] as const) {
      await runtime.orchestration.importExternalMaterialsInWizard(ctx, {
        tenantId: tenant.id,
        sourceKind: 'SPREADSHEET_EXPORT',
        sourceUrlOrRef: file,
        ownershipAttested: true,
        rawEntries: [{ subjectType: 'PRODUCT', subjectId: 'prod-1', attributeKey: 'material', rawValue: material }],
      })
    }

    const manual = await catalogFacts.createCandidateFact({
      tenantId: tenant.id,
      actor: { type: 'USER', id: owner.userId },
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'company_name',
      value: { t: 'text', text: 'Split Control Co' },
      sourceKind: 'MERCHANT_INPUT',
    })
    expect((manual as LedgerFactEntry & { sourceRowOrRegion?: string | null }).sourceRowOrRegion).toBeNull()

    const conflicts = catalogFacts.listConflicts(tenant.id)
    expect(conflicts).toHaveLength(1)
    expect(
      conflicts[0]?.candidates.map((c) => ({
        sourceFileId: c.sourceFileId,
        sourceRowOrRegion: (c as LedgerFactEntry & { sourceRowOrRegion?: string | null }).sourceRowOrRegion,
        value: c.value,
      })),
    ).toEqual([
      { sourceFileId: 'part-1.csv', sourceRowOrRegion: 'entry:1', value: { t: 'text', text: 'Glass' } },
      { sourceFileId: 'part-2.csv', sourceRowOrRegion: 'entry:1', value: { t: 'text', text: 'Steel' } },
      { sourceFileId: 'part-3.csv', sourceRowOrRegion: 'entry:1', value: { t: 'text', text: 'Glass' } },
    ])

    const exported = parseCsvById(catalogFacts.exportFactsCsv(tenant.id))
    expect(exported.get(manual.id)).toMatchObject({
      sourceKind: 'MERCHANT_INPUT',
      sourceFileId: '',
      sourceRowOrRegion: '',
    })
  })
})
