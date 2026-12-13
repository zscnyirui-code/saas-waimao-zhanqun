// B2-09/14. Local metadata fixtures only, never certificates or documents.
// Both the legal name and authorization flag are merchant inputs, not a KYB result.
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
import type { CertificateRecord, LedgerFactEntry } from '@platform/catalog-facts'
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
  vi.unstubAllEnvs()
})

it('自持、代工和单独授权三类声明逐件导出，后来的授权不倒改同厂旧记录', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const outbound = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('Offline metadata fixture')
  })
  const runtime = createPlatformBackendRuntime()
  const { tenancy, growthOps, adapters } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const screening = vi.spyOn(adapters.kyb, 'screenEntity')
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const ip = '192.0.2.66'
  const otp = await tenancy.requestLoginOtp({ email: 'holder-fixture@example.test', ip })
  if (!otp.codeForLocalDevOnly) throw new Error('Local identity fixture required')
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    ip,
    userId: 'fixture-owner',
    tenantName: 'Example Fixture Merchant',
    tenantSlug: 'fixture-holder',
    idempotencyKey: 'register-holder-fixture',
  })
  const session = randomUUID()
  const apiServer = createPlatformApiServer({
    runtime,
    resolveAdminSession: (key) => (key === session ? { tenantId: tenant.id, userId: owner.userId } : null),
  })
  const audit = growthOps.auditLedger
  mountExtendedDomainProcedures({
    runtime,
    apiServer,
    editor: createVisualEditorEngine({ audit }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps }),
    scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => [tenant.id] }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit }),
  })
  const rpc = createAdminRpcClient({
    baseUrl: 'https://admin.example.test',
    getBearerToken: () => session,
    fetchImpl: (request) => apiServer.handleAdminFetch(request),
  })

  const standard = 'SYNTHETIC-ONLY'
  const factory = 'Example Fixture Factory'
  const validUntilDate = '2099-01-01'
  const examples = [
    { key: 'self', holderName: '  eXAMPLE FIXTURE merchant  ', authorized: false, own: true, mode: 'DIRECT_CERTIFIED' },
    { key: 'factory', holderName: factory, authorized: false, own: false, mode: 'PRODUCED_BY_CERTIFIED_FACTORY' },
    { key: 'separate', holderName: factory, authorized: true, own: false, mode: 'DIRECT_CERTIFIED' },
  ] as const

  async function register({ key, holderName, authorized, own, mode }: (typeof examples)[number]) {
    const certNumber = 'fixture-' + key
    const evidenceFileId = 'no-file-' + key
    const { certificate, fact } = await rpc.call<{ certificate: CertificateRecord; fact: LedgerFactEntry }>('certificates.register', {
      standard,
      certNumber,
      issuer: 'Fixture only',
      applicableModels: ['Example-' + key],
      validUntilDate,
      tenantLegalName: tenant.name,
      holderName,
      hasAuthorizationDoc: authorized,
      evidenceFileId,
    })
    const text = standard + ' ' + certNumber + ' (' + mode + ')'
    expect(certificate).toMatchObject({
      status: 'ACTIVE',
      tenantId: tenant.id,
      factId: fact.id,
      certNumber,
      standard,
      isOwnCompanyHolder: own,
      hasAuthorizationDoc: authorized,
      allowedStatementMode: mode,
    })
    const expected = {
      id: fact.id,
      subjectId: certificate.id,
      subjectType: 'CERTIFICATE',
      attributeKey: 'certificate_holding',
      value: { t: 'text', text },
      status: 'CONFIRMED',
      riskLevel: 'HIGH',
      validUntil: validUntilDate,
    }
    expect(fact).toMatchObject({
      ...expected,
      tenantId: tenant.id,
      confirmedByUserId: owner.userId,
      evidence: { evidenceFileId, thirdPartyHolderAuthorized: own || authorized },
    })
    return { expected, certNumber, evidenceFileId, mode, own }
  }

  // These synthetic CSV cells contain neither commas, quotes nor line breaks.
  // Resolve by column and fact ID, not row position.
  async function readBack(items: Awaited<ReturnType<typeof register>>[]) {
    const { csv } = await rpc.call<{ csv: string }>('facts.exportCsv')
    const [header, ...lines] = csv.trimEnd().split(/\r?\n/)
    if (!header) throw new Error('Missing facts export header')
    const columns = header.split(',')
    expect(lines).toHaveLength(items.length)
    const rows = lines.map((line) => {
      const cells = line.split(',')
      expect(cells).toHaveLength(columns.length)
      return Object.fromEntries(columns.map((key, i) => [key, cells[i]]))
    })
    for (const { expected, evidenceFileId } of items) {
      const { id, subjectId, subjectType, attributeKey, status, riskLevel, validUntil, value } = expected
      expect(await rpc.call<FactRecord[]>('facts.list', { subjectType, subjectId })).toMatchObject([expected])
      expect(rows.filter((r) => r.id === id)).toMatchObject([
        {
          id,
          tenantId: tenant.id,
          subjectId,
          subjectType,
          attributeKey,
          status,
          riskLevel,
          validUntil,
          value: value.text,
          confirmedByUserId: owner.userId,
          evidenceFileId,
          supersededByFactId: '',
        },
      ])
    }
    return rows
  }

  const own = await register(examples[0])
  const restricted = await register(examples[1])
  const before = await readBack([own, restricted])
  const separate = await register(examples[2])
  const all = [own, restricted, separate]
  expect(new Set(all.map((item) => item.expected.subjectId)).size).toBe(3)
  expect(new Set(all.map((item) => item.expected.id)).size).toBe(3)
  const after = await readBack(all)
  expect(after).toEqual(expect.arrayContaining(before))

  const registrations = audit.queryForTenant(tenant.id).filter((r) => r.action === 'certificate.register')
  expect(registrations).toMatchObject(
    all.map((item) => ({
      actorKind: 'USER',
      actorId: owner.userId,
      targetType: 'certificate',
      targetId: item.expected.subjectId,
      safeMetadata: { standard, certNumber: item.certNumber, isOwnCompanyHolder: item.own, allowedStatementMode: item.mode, validUntilDate },
    })),
  )
  expect(audit.verifyChainIntegrity()).toMatchObject({ intact: true, brokenAtSeq: null })
  expect(screening).not.toHaveBeenCalled()
  expect(mail).not.toHaveBeenCalled()
  expect(outbound).not.toHaveBeenCalled()
})
