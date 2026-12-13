// B1-15 → B2 → D3-01: the wizard takes structured rows, not a live crawl or uploaded bytes.
// The merchant explicitly selects each attribute and passes current fact IDs to the draft RPC.
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
import type { FactConflictGroup, LedgerFactEntry, ProductCatalogItem } from '@platform/catalog-facts'
import type { FactRecord } from '@platform/core'
import { createVisualEditorEngine } from '@platform/editor-engine'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, expect, it, vi } from 'vitest'
import { createAdminRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('商户按属性选用旧站功率和导出表质保，询盘草稿仅引用该款已确认的两项，不算首响', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('This test has no external sources or delivery')
  })
  vi.stubGlobal('fetch', network)
  const confirmedAtIso = '2026-12-13T15:30:00.000Z'
  const now = () => new Date(confirmedAtIso)
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, adapters, growthOps } = runtime
  expect(adapters.mail.sandbox).toBe(true)
  const ip = '192.0.2.66'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@panel.example', ip })
  if (!otp.codeForLocalDevOnly) throw new Error('Expected sandbox registration')
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    userId: randomUUID(),
    tenantName: 'Sample Panel Lighting',
    tenantSlug: 'fixture-mixed-panel',
    idempotencyKey: 'register-sample-panel',
    ip,
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const session = randomUUID()
  const apiServer = createPlatformApiServer({ runtime, resolveAdminSession: (id) => (id === session ? { tenantId, userId } : null) })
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
    getBearerToken: () => session,
    fetchImpl: (request) => apiServer.handleAdminFetch(request),
  })
  await rpc.call('onboarding.startOrResume', { industryCode: 'lighting' })
  await rpc.call('onboarding.advanceStep', { completedStep: 'SELECT_INDUSTRY' })
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'fixture-panel-intake' })
  const product = await rpc.call<ProductCatalogItem>('products.upsert', {
    modelCode: 'Panel-X',
    categoryCode: 'commercial_lighting',
    variants: [{ sku: 'PX-2', attributes: {} }],
  })
  const subject = { subjectType: 'PRODUCT' as const, subjectId: product.id }
  const row = (attributeKey: string, rawValue: string) => ({ ...subject, attributeKey, rawValue })
  const legacy = 'https://legacy.example.test/panel-x'
  const sheet = 'export-panel.csv'
  async function ingest(sourceKind: 'LEGACY_WEBSITE' | 'SPREADSHEET_EXPORT', sourceUrlOrRef: string, rawEntries: ReturnType<typeof row>[]) {
    const result = await runtime.orchestration.importExternalMaterialsInWizard(ctx, {
      tenantId,
      sourceKind,
      sourceUrlOrRef,
      ownershipAttested: true,
      rawEntries,
    })
    expect(result.importedCandidateCount).toBe(2)
  }
  await ingest('LEGACY_WEBSITE', legacy, [row('wattage', '18 W'), row('warranty_months', '12 months')])
  await ingest('SPREADSHEET_EXPORT', sheet, [row('warranty_months', '36 months'), row('wattage', '27 W')])
  const list = () => rpc.call<FactRecord[]>('facts.list', subject)
  const conflicts = () => rpc.call<FactConflictGroup[]>('facts.listConflicts')
  const groups = await conflicts()
  expect(groups).toHaveLength(2)
  expect(await list()).toEqual([])

  function candidate(attributeKey: string, sourceFileId: string, n: number, unit: string) {
    const group = groups.find((g) => g.attributeKey === attributeKey)
    expect(group).toMatchObject(subject)
    expect(group?.candidates).toHaveLength(2)
    const fact = group?.candidates.find((item) => item.sourceFileId === sourceFileId)
    if (!fact) throw new Error('Missing ' + attributeKey + ' from ' + sourceFileId)
    const sourceKind = sourceFileId === legacy ? 'LEGACY_SITE_IMPORTED' : 'FILE_EXTRACTED'
    expect(fact).toMatchObject({ ...subject, attributeKey, sourceKind, value: { t: 'number', n, unit }, status: 'DRAFT', confirmedByUserId: null })
    return fact
  }
  const power = candidate('wattage', legacy, 18, 'W')
  const warranty = candidate('warranty_months', sheet, 36, 'months')
  const otherPower = candidate('wattage', sheet, 27, 'W')
  const otherWarranty = candidate('warranty_months', legacy, 12, 'months')
  expect(new Set([power.id, warranty.id, otherPower.id, otherWarranty.id]).size).toBe(4)
  async function choose({ id, sourceKind, sourceFileId }: LedgerFactEntry) {
    const { confirmed } = await rpc.call<{ confirmed: LedgerFactEntry }>('facts.confirm', { factId: id, confirmedAtIso })
    expect(confirmed).toMatchObject({ id, sourceKind, sourceFileId, status: 'CONFIRMED', confirmedByUserId: userId, confirmedAtIso })
  }
  await choose(power)
  expect(await list()).toMatchObject([{ id: power.id }])
  expect(await conflicts()).toEqual(groups.filter((g) => g.attributeKey === 'warranty_months'))
  await choose(warranty)
  expect(await conflicts()).toEqual([])
  const current = await list()
  expect(current).toHaveLength(2)
  const referencedFactIds = [power, warranty].map(({ id, attributeKey, value }) => {
    const found = current.find((fact) => fact.attributeKey === attributeKey)
    if (!found) throw new Error('No current fact for ' + attributeKey)
    expect(found).toMatchObject({ ...subject, id, value, status: 'CONFIRMED' })
    return found.id
  })

  // Delimiter-free fixture cells. Check the full ledger by ID, independently of row order.
  const { csv } = await rpc.call<{ csv: string }>('facts.exportCsv')
  const [header, ...rows] = csv.trimEnd().split(/\r?\n/)
  if (!header) throw new Error('Missing export header')
  const fields = header.split(',')
  expect(rows).toHaveLength(4)
  const entries = rows.map((line) => {
    const cells = line.split(',')
    expect(cells).toHaveLength(fields.length)
    return Object.fromEntries(fields.map((field, i) => [field, cells[i]]))
  })
  function exported({ id, attributeKey, sourceKind, sourceFileId }: LedgerFactEntry, value: string, status: 'DRAFT' | 'CONFIRMED') {
    expect(entries.find((entry) => entry.id === id)).toMatchObject({
      ...subject,
      tenantId,
      attributeKey,
      sourceKind,
      sourceFileId,
      value,
      status,
      confirmedByUserId: status === 'CONFIRMED' ? userId : '',
      confirmedAtIso: status === 'CONFIRMED' ? confirmedAtIso : '',
    })
  }
  exported(power, '18 W', 'CONFIRMED')
  exported(warranty, '36 months', 'CONFIRMED')
  exported(otherPower, '27 W', 'DRAFT')
  exported(otherWarranty, '12 months', 'DRAFT')

  const { inquiry } = await runtime.crmInquiries.submitInquiry({
    tenantId,
    entryKind: 'PRODUCT_BUTTON',
    idempotencyKey: 'request-panel-x-details',
    buyerName: 'Sample Buyer',
    buyerEmail: 'buyer@sample.example',
    productIds: [product.id],
    message: 'Could you confirm the wattage and warranty period for Panel-X?',
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '192.0.2.55',
    resolvedCountryCode: 'DE',
  })
  const inbox = await rpc.call('inquiries.list')
  expect(inbox).toMatchObject([{ id: inquiry.id, tenantId, productIds: [product.id], status: 'NEW', firstRespondedAtIso: null }])
  // The original inquiry can notify the sandbox. Preparing the response must not send mail.
  const send = vi.spyOn(adapters.mail, 'sendMail')
  const { draftText } = await rpc.call<{ draftText: string }>('inquiries.draftReply', {
    inquiryId: inquiry.id,
    referencedFactIds,
    templateBody: 'Thank you for asking about Panel-X.',
  })
  expect(draftText).toContain('Dear Sample Buyer,')
  expect(draftText.split('\n').filter((line) => line.startsWith('- '))).toEqual(['- wattage: 18 W', '- warranty_months: 36 months'])
  expect(draftText).not.toContain('27 W')
  expect(draftText).not.toContain('12 months')
  expect(await rpc.call('inquiries.list')).toStrictEqual(inbox)
  expect(audit.queryForTenant(tenantId).filter((entry) => entry.action === 'inquiry.reply_drafted')).toMatchObject([
    { actorId: userId, targetId: inquiry.id, targetType: 'inquiry', safeMetadata: { referencedFactIds: [power.id, warranty.id] } },
  ])
  expect(audit.verifyChainIntegrity().intact).toBe(true)
  expect(send).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
