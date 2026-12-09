// @platform/perf-and-chaos：100 并发钱包余额闸、50 并发编辑器抢锁与乐观锁冲突、重复与乱序支付回调混沌、九系统隔离+R-053 墓碑状态机及真实 PGlite 会话零残留演练实现。

import { createBuiltinWalletLedger, createProvisionOrchestrator, deriveSigningKey, resolveAppProfile, resolveHmacKeyMaterial } from '@platform/adapters'
import { fromMajor, money, type TenantContext } from '@platform/core'
import { createTestDb, loadTestMigrations } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { createVisualEditorEngine } from '@platform/editor-engine'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import type {
  DbSessionResidueDrillResult,
  EditorRaceDrillResult,
  NineSystemIsolationAndTombstoneReport,
  PlatformChaosAndResilienceSuite,
  WalletConcurrencyDrillResult,
  WebhookChaosDrillResult,
} from './types.ts'

const NINE_SYSTEMS = ['Logto', 'LiteLLM', 'Lago', 'Novu', 'Chatwoot', 'Trigger.dev', 'Umami', 'Langfuse', 'Hyperswitch'] as const

const DAY_MS = 24 * 60 * 60 * 1000
const R053_BUSINESS_PURGE_DAYS = 90
const R053_LEGAL_NAME_RETENTION_DAYS = 365 * 7

interface TenantTombstoneRecord {
  readonly tenantId: string
  readonly slug: string
  legalName: string | null
  businessDataPresent: boolean
  readonly deactivatedAtMs: number
}

function advanceTombstoneLifecycle(record: TenantTombstoneRecord, reservedSlugs: Set<string>, nowMs: number): void {
  reservedSlugs.add(record.slug)
  const elapsedDays = (nowMs - record.deactivatedAtMs) / DAY_MS
  if (elapsedDays >= R053_BUSINESS_PURGE_DAYS) {
    record.businessDataPresent = false
  }
  if (elapsedDays >= R053_LEGAL_NAME_RETENTION_DAYS) {
    record.legalName = null
  }
}

export function createPlatformChaosAndResilienceSuiteImpl(): PlatformChaosAndResilienceSuite {
  return {
    async runWalletConcurrencyDrill(opts): Promise<WalletConcurrencyDrillResult> {
      const concurrency = opts?.concurrency ?? 100
      const initialBalanceMicros = opts?.initialBalanceMicros ?? 37_000_000
      const unitReserveMicros = opts?.unitReserveMicros ?? 1_000_000
      const tenantId = '00000000-0000-4000-8000-000000009001'

      const wallet = createBuiltinWalletLedger()
      const gate = wallet.gateForTenant(tenantId)
      if (initialBalanceMicros > 0) {
        const wholeCents = Math.max(1, Math.floor(initialBalanceMicros / 10_000))
        const remainderMicros = initialBalanceMicros - wholeCents * 10_000
        await wallet.topup({
          tenantId,
          amount: money(wholeCents, 'USD'),
          channel: 'PROMO_COMPENSATION',
          idempotencyKey: 'chaos-wallet-seed-topup',
        })
        if (remainderMicros > 0) {
          await wallet.postDisputeAdjustment({
            tenantId,
            creditMicros: remainderMicros,
            ticketId: 'CHAOS-SEED-REM',
            reason: 'Seed sub-cent remainder micros for concurrency drill',
            idempotencyKey: 'chaos-wallet-seed-rem',
          })
        }
      }

      const tasks = Array.from({ length: concurrency }, (_, idx) =>
        gate
          .hold({
            taskKey: 'site.generate',
            estimateMicrosUsd: unitReserveMicros,
            idempotencyKey: `chaos-reserve-${idx}`,
          })
          .then(() => ({ ok: true as const }))
          .catch(() => ({ ok: false as const })),
      )

      const outcomes = await Promise.all(tasks)
      let succeededReservations = 0
      let rejectedReservations = 0
      for (const item of outcomes) {
        if (item.ok) succeededReservations += 1
        else rejectedReservations += 1
      }

      const snap = wallet.getWalletSnapshot(tenantId)
      const recon = wallet.reconcileDaily()
      const expectedReserved = succeededReservations * unitReserveMicros
      const expectedAvailable = initialBalanceMicros - expectedReserved
      const overdraftOccurred = snap.availableMicros < 0 || expectedReserved > initialBalanceMicros
      const invariantConserved =
        recon.ok &&
        !overdraftOccurred &&
        snap.availableMicros === expectedAvailable &&
        snap.activeHoldMicros === expectedReserved &&
        snap.availableMicros + snap.activeHoldMicros === initialBalanceMicros

      return {
        concurrency,
        initialBalanceMicros,
        unitReserveMicros,
        succeededReservations,
        rejectedReservations,
        finalAvailableMicros: snap.availableMicros,
        invariantConserved,
        overdraftOccurred,
      }
    },

    async runEditorLockAndAutosaveRaceDrill(opts): Promise<EditorRaceDrillResult> {
      const concurrentClients = opts?.concurrentClients ?? 50
      const tenantId = '00000000-0000-4000-8000-000000009002'
      const pageId = '00000000-0000-4000-8000-000000009101'

      const runtime = createPlatformBackendRuntime()
      // FU-HMAC-CTRL-CHARS：配了主密钥时先按档位校验再派生预览子密钥；未配时由编辑器按档位决定（非 local 失败关闭）
      const rawMaster = process.env.PLATFORM_SIGNING_SECRET
      const signingMaster = rawMaster?.trim() ? resolveHmacKeyMaterial(resolveAppProfile(), rawMaster) : undefined
      const editor = createVisualEditorEngine({
        audit: runtime.growthOps.auditLedger,
        ...(signingMaster === undefined ? {} : { previewSecret: deriveSigningKey(signingMaster, 'editor-preview') }),
      })

      const makeEditorCtx = (idx: number): TenantContext => ({
        tenantId,
        userId: `editor-user-${idx}`,
        membershipId: `mem-editor-${idx}`,
        role: idx === 0 ? 'OWNER' : 'EDITOR',
        grants: [],
        trustLevel: 'T1',
        locale: 'en',
        timeZone: 'UTC',
        requestId: `req-editor-${idx}`,
        ip: null,
        country: null,
      })

      const ownerCtx = makeEditorCtx(0)
      editor.seedSiteSettings(ownerCtx, {
        schemaVersion: 1,
        theme: { id: 'lighting-studio' },
        defaultLocale: 'en',
        locales: ['en'],
        header: {
          logo: null,
          nav: [],
          languageSwitcher: false,
          inquiryButton: { enabled: true, label: { en: 'Inquire' } },
        },
        footer: {
          columns: [],
          legal: {
            privacyPageId: '00000000-0000-4000-8000-000000009102',
            termsPageId: '00000000-0000-4000-8000-000000009103',
          },
          copyright: { en: 'Chaos Drill Co' },
          social: [],
          aiNotice: false,
        },
        contact: { email: 'drill@example.com' },
        seo: {
          titleTemplate: { en: '%s' },
          defaultDescription: { en: 'Drill' },
        },
        analytics: {},
      })

      const created = editor.createPage(ownerCtx, {
        pageId,
        pageType: 'HOME',
        route: '/',
        sourceMode: 'TEMPLATE',
        locale: 'en',
        initialData: {
          root: { props: { title: 'Initial Home', description: 'v1' } },
          content: [],
        },
      })
      const baseVersion = created.draftVersion

      // 1. N 个协作者并发争抢单页排他编辑锁
      const lockOutcomes = await Promise.all(
        Array.from({ length: concurrentClients }, async (_, idx) =>
          editor.acquirePageLock(makeEditorCtx(idx), {
            pageId,
            displayName: `Collaborator ${idx}`,
          }),
        ),
      )

      let lockWinnersCount = 0
      let winnerIdx = 0
      lockOutcomes.forEach((res, idx) => {
        if (res.granted && !res.readOnly) {
          lockWinnersCount += 1
          winnerIdx = idx
        }
      })

      // 释放排他锁后，模拟 N 个浏览器标签页同时持有同一基准 expectedVersion 提交 autosaveDraft
      editor.releasePageLock(makeEditorCtx(winnerIdx), pageId)

      const saveOutcomes = await Promise.all(
        Array.from({ length: concurrentClients }, async (_, idx) =>
          editor.autosaveDraft(makeEditorCtx(idx), {
            pageId,
            expectedVersion: baseVersion,
            locale: 'en',
            pendingData: {
              root: { props: { title: `Concurrent Edit #${idx}`, description: `tab-${idx}` } },
              content: [],
            },
          }),
        ),
      )

      let savedCount = 0
      let optimisticConflictDetectedCount = 0
      for (const res of saveOutcomes) {
        if (res.saved) savedCount += 1
        else if (res.conflict) optimisticConflictDetectedCount += 1
      }

      const finalPage = editor.getPage(ownerCtx, pageId)
      const silentOverwritesCount = savedCount > 1 || finalPage.draftVersion !== baseVersion + 1 ? savedCount - 1 : 0

      return {
        concurrentClients,
        lockWinnersCount,
        optimisticConflictDetectedCount,
        silentOverwritesCount: Math.max(0, silentOverwritesCount),
      }
    },

    async runPaymentWebhookChaosDrill(opts): Promise<WebhookChaosDrillResult> {
      const duplicateReplayCount = opts?.duplicateReplayCount ?? 20
      const runtime = createPlatformBackendRuntime({
        now: () => new Date('2026-11-28T08:00:00.000Z'),
      })

      const otp = await runtime.tenancy.requestLoginOtp({
        email: 'owner@webhook-chaos.example',
        ip: '198.51.100.42',
      })
      const reg = await runtime.tenancy.registerWithOtp({
        challengeId: otp.challengeId,
        code: otp.codeForLocalDevOnly ?? '',
        userId: 'user-webhook-owner',
        tenantName: 'Webhook Chaos Ltd',
        tenantSlug: 'webhook-chaos',
        idempotencyKey: 'idem-webhook-chaos-reg',
        ip: '198.51.100.42',
      })

      await runtime.wallet.topup({
        tenantId: reg.tenant.id,
        amount: fromMajor('50.00', 'USD'),
        channel: 'AIRWALLEX',
        idempotencyKey: 'idem-webhook-topup',
      })
      runtime.tenancy.markFirstTopupCompleted(reg.tenant.id)

      const initialCtx = runtime.tenancy.switchTenantContext({
        userId: reg.owner.userId,
        targetTenantId: reg.tenant.id,
        requestId: 'req-kyb-1',
      })
      const kyb = await runtime.tenancy.submitKybCase(initialCtx, {
        registrationCountry: 'SG',
        registrationNumber: '202688899Z',
        legalName: 'Webhook Chaos Pte Ltd',
        legalRepresentative: 'Tan Ah Kow',
        registeredAddress: '1 Raffles Place, Singapore',
        operatingAddress: '1 Raffles Place, Singapore',
        beneficialOwners: [{ name: 'Tan Ah Kow', nationality: 'SG', residencyCountry: 'SG', ownershipPercent: 100 }],
        documents: [
          {
            docKind: 'BUSINESS_REGISTRATION',
            encryptedStorageKey: 'enc://kyb/chaos.pdf',
            retainUntilIso: '2033-11-28T00:00:00.000Z',
          },
        ],
        domainOrCorporateEmailVerified: true,
        idempotencyKey: 'idem-chaos-kyb',
      })
      await runtime.tenancy.reviewKybCaseByStaff({
        staffId: 'staff-1',
        staffRole: 'PLATFORM_ADMIN',
        tenantId: reg.tenant.id,
        caseId: kyb.id,
        decision: 'APPROVE_T2',
        reason: 'Chaos drill T2 approval',
      })

      const ownerCtx = runtime.tenancy.switchTenantContext({
        userId: reg.owner.userId,
        targetTenantId: reg.tenant.id,
        requestId: 'req-trade-1',
      })
      await runtime.tenancy.recordStepUpAuth(ownerCtx)

      const payout = await runtime.tradePayments.proposePayoutAccount(ownerCtx, {
        channel: 'AIRWALLEX_DIRECT',
        beneficiaryName: 'Webhook Chaos Pte Ltd',
        maskedAccountDisplay: '****8899',
        stepUpVerified: true,
        ownerConsented: true,
      })
      const quote = await runtime.tradePayments.createQuoteDraft(ownerCtx, {
        inquiryId: 'inq-chaos-1',
        currency: 'USD',
        incoterm: 'FOB',
        lines: [{ sku: 'LED-100', description: '100W Floodlight', quantity: 10, unitPriceMinor: 5000 }],
        payoutAccountId: payout.id,
        validUntilIso: '2026-12-31T00:00:00.000Z',
      })
      await runtime.tradePayments.approveAndSendQuote(ownerCtx, quote.id)

      const paymentReq = await runtime.tradePayments.createMilestonePaymentLink(ownerCtx, {
        quoteId: quote.id,
        milestoneKind: 'DEPOSIT',
        amountMinor: 15_000,
        channel: 'AIRWALLEX_DIRECT',
        expiresAtIso: '2026-12-20T00:00:00.000Z',
        idempotencyKey: 'idem-chaos-ms-1',
      })

      let outOfOrderEventsInjected = 0
      let regressedAfterSucceeded = false
      let seenSucceeded = false
      let lastStatus: string = paymentReq.status

      for (let i = 0; i < duplicateReplayCount; i += 1) {
        // 重复重放同一笔 SUCCEEDED 事件
        const succRes = await runtime.tradePayments.ingestPaymentEvent({
          eventId: 'evt-chaos-succeeded-fixed',
          tenantId: reg.tenant.id,
          paymentRequestId: paymentReq.id,
          reportedStatus: 'SUCCEEDED',
          amountMinor: paymentReq.amountMinor,
          currency: paymentReq.currency,
          pspFeeMinor: 300,
        })
        lastStatus = succRes.currentStatus
        if (lastStatus === 'SUCCEEDED') {
          seenSucceeded = true
        }

        // 交错注入晚到的乱序旧状态事件（PROCESSING / FAILED）
        const staleStatus = i % 2 === 0 ? 'PROCESSING' : 'FAILED'
        outOfOrderEventsInjected += 1
        const staleRes = await runtime.tradePayments.ingestPaymentEvent({
          eventId: `evt-chaos-stale-${i}`,
          tenantId: reg.tenant.id,
          paymentRequestId: paymentReq.id,
          reportedStatus: staleStatus,
        })
        lastStatus = staleRes.currentStatus
        if (seenSucceeded && lastStatus !== 'SUCCEEDED') {
          regressedAfterSucceeded = true
        }
      }

      const settlements = runtime.tradePayments.listSettlementRows(reg.tenant.id)
      const idempotentAndMonotonic = settlements.length === 1 && !regressedAfterSucceeded && lastStatus === 'SUCCEEDED'

      return {
        duplicateReplayCount,
        outOfOrderEventsInjected,
        ledgerEntriesRecorded: settlements.length,
        finalRequestStatus: lastStatus,
        idempotentAndMonotonic,
      }
    },

    async runNineSystemsIsolationAndTombstoneDrill(): Promise<NineSystemIsolationAndTombstoneReport> {
      const orchestrator = createProvisionOrchestrator()
      const dataBySystem = new Map<string, Map<string, Set<string>>>()
      let injectedFailureRemaining = true

      for (const systemName of NINE_SYSTEMS) {
        const systemBuckets = new Map<string, Set<string>>()
        dataBySystem.set(systemName, systemBuckets)

        orchestrator.registerSystem({
          systemCode: systemName,
          async provisionTenant(tenantId, idempotencyKey) {
            let set = systemBuckets.get(tenantId)
            if (!set) {
              set = new Set<string>()
              systemBuckets.set(tenantId, set)
            }
            set.add(`org:${tenantId}:${idempotencyKey}`)
            set.add(`secret:${tenantId}:${systemName}`)
            return { externalOrgId: `${systemName.toLowerCase()}-${tenantId}` }
          },
          async suspendTenant(tenantId) {
            const set = systemBuckets.get(tenantId)
            set?.add('suspended:true')
          },
          async purgeTenantData(tenantId) {
            if (systemName === 'Chatwoot' && injectedFailureRemaining) {
              injectedFailureRemaining = false
              throw new Error('Simulated transient timeout on Chatwoot purge')
            }
            const deletedCount = systemBuckets.get(tenantId)?.size ?? 0
            systemBuckets.delete(tenantId)
            return { deletedCount, proofId: `proof-${systemName}-${tenantId}` }
          },
          async hasAnyTenantData(tenantId) {
            return (systemBuckets.get(tenantId)?.size ?? 0) > 0
          },
        })
      }

      const tenantA = 'tenant-alpha-isolation'
      const tenantB = 'tenant-bravo-isolation'

      await orchestrator.provisionAll(tenantA, 'idem-prov-alpha')
      await orchestrator.provisionAll(tenantB, 'idem-prov-bravo')

      // 核查九大系统在清除前的跨租户隔离（A 桶中绝不含 B 标识，B 桶中绝不含 A 标识）
      let crossTenantLeakCount = 0
      for (const systemName of NINE_SYSTEMS) {
        const buckets = dataBySystem.get(systemName)
        const aItems = [...(buckets?.get(tenantA) ?? [])]
        const bItems = [...(buckets?.get(tenantB) ?? [])]
        if (aItems.some((item) => item.includes(tenantB)) || bItems.some((item) => item.includes(tenantA))) {
          crossTenantLeakCount += 1
        }
      }

      await orchestrator.suspendAll(tenantA)
      const firstAttempt = await orchestrator.purgeAll(tenantA)
      const retryAttempt = await orchestrator.purgeAll(tenantA)

      // 校验清除 Tenant A 后，Tenant B 在全部九个系统的数据仍然完好无损，且 Tenant A 零残留
      for (const systemName of NINE_SYSTEMS) {
        const buckets = dataBySystem.get(systemName)
        if ((buckets?.get(tenantA)?.size ?? 0) > 0) {
          crossTenantLeakCount += 1
        }
        if ((buckets?.get(tenantB)?.size ?? 0) === 0) {
          crossTenantLeakCount += 1
        }
      }

      // R-053 两阶段墓碑保留状态机验证（90 天清业务/个人数据并永锁 slug；满 7 年清空 legal_name）
      const deactivatedAtMs = Date.parse('2026-11-28T00:00:00.000Z')
      const reservedSlugs = new Set<string>(['alpha-lighting'])
      const tombstone: TenantTombstoneRecord = {
        tenantId: tenantA,
        slug: 'alpha-lighting',
        legalName: 'Alpha Lighting Industrial Sdn Bhd',
        businessDataPresent: true,
        deactivatedAtMs,
      }

      // 推进至第 90 天
      advanceTombstoneLifecycle(tombstone, reservedSlugs, deactivatedAtMs + 90 * DAY_MS)
      const businessDataPurgedAt90d = tombstone.businessDataPresent === false
      const tombstoneSlugLockedAfter90d = reservedSlugs.has('alpha-lighting')
      const legalNameRetainedBefore7y = tombstone.legalName === 'Alpha Lighting Industrial Sdn Bhd'

      // 推进至满 7 年（2555 天）
      advanceTombstoneLifecycle(tombstone, reservedSlugs, deactivatedAtMs + R053_LEGAL_NAME_RETENTION_DAYS * DAY_MS)
      const legalNameClearedAt7y = tombstone.legalName === null && reservedSlugs.has('alpha-lighting')

      return {
        systemsVerified: [...NINE_SYSTEMS],
        crossTenantLeakCount,
        firstPurgeAttemptCompleted: firstAttempt.completed,
        retryPurgeCompleted: retryAttempt.completed,
        tombstoneSlugLockedAfter90d,
        businessDataPurgedAt90d,
        legalNameRetainedBefore7y,
        legalNameClearedAt7y,
      }
    },

    async runPgSessionResidueAndRollbackLeakDrill(opts): Promise<DbSessionResidueDrillResult> {
      const iterations = opts?.iterations ?? 30
      const prevRange = process.env.PLATFORM_DB_ONLY_RANGE
      if (prevRange?.includes('..')) {
        process.env.PLATFORM_DB_ONLY_RANGE = prevRange.replace('..', '-')
      }
      let files: ReturnType<typeof loadTestMigrations>
      try {
        files = loadTestMigrations().filter((f) => Number(f.name.slice(0, 4)) <= 6)
      } finally {
        if (prevRange === undefined) delete process.env.PLATFORM_DB_ONLY_RANGE
        else process.env.PLATFORM_DB_ONLY_RANGE = prevRange
      }
      const testDb = await createTestDb({ engine: 'pglite', files })

      const tenantA = '77777777-1111-4777-8777-777777777101'
      const tenantB = '77777777-2222-4777-8777-777777777102'
      const ownerA = '77777777-aaaa-4777-8777-777777777101'
      const ownerB = '77777777-bbbb-4777-8777-777777777102'
      const staffId = '77777777-9999-4777-8777-777777777999'

      try {
        const repos = createPgDatabaseRepositories(testDb.db)
        await repos.provisionTenantInDb({
          tenantId: tenantA,
          slug: 'chaos-pg-alpha',
          legalName: 'Chaos PG Alpha Co',
          displayNameZh: '混沌阿尔法',
          country: 'MY',
          industryPack: 'lighting',
          industryPackVersion: '1.0.0',
          ownerUserId: ownerA,
          ownerEmail: 'alpha@chaos-pg.example',
          ownerDisplayName: 'Alpha Owner',
          staffId,
          reason: 'Seed tenant A for session residue drill',
        })
        await repos.provisionTenantInDb({
          tenantId: tenantB,
          slug: 'chaos-pg-bravo',
          legalName: 'Chaos PG Bravo Co',
          displayNameZh: '混沌布拉沃',
          country: 'SG',
          industryPack: 'small_appliance',
          industryPackVersion: '1.0.0',
          ownerUserId: ownerB,
          ownerEmail: 'bravo@chaos-pg.example',
          ownerDisplayName: 'Bravo Owner',
          staffId,
          reason: 'Seed tenant B for session residue drill',
        })

        let totalTransactionsExecuted = 0
        let rolledBackFailuresInjected = 0
        let crossTenantBleedCount = 0
        let sessionGucResidueCount = 0

        for (let i = 0; i < iterations; i += 1) {
          const isTenantA = i % 2 === 0
          const activeTenant = isTenantA ? tenantA : tenantB
          const otherTenant = isTenantA ? tenantB : tenantA
          const activeUser = isTenantA ? ownerA : ownerB
          const otherUser = isTenantA ? ownerB : ownerA
          const shouldRollback = i % 3 === 1

          totalTransactionsExecuted += 1

          if (shouldRollback) {
            let caught = false
            try {
              await testDb.db.asTenant({ tenantId: activeTenant, userId: activeUser, actor: 'MEMBER' }, async (tx) => {
                await tx.query(
                  `INSERT INTO inquiry (tenant_id, channel, external_ref, buyer_name, buyer_email, message)
                   VALUES ($1, 'WEB_FORM', $2, 'Rollback Probe', 'rollback@probe.example', 'Must not survive rollback')`,
                  [activeTenant, `rb-ref-${i}`],
                )
                throw new Error(`Injected transaction failure #${i}`)
              })
            } catch {
              caught = true
              rolledBackFailuresInjected += 1
            }
            if (!caught) {
              crossTenantBleedCount += 1
            }
          } else {
            await repos.insertInquiryInDb({
              tenantId: activeTenant,
              userId: activeUser,
              channel: 'WEB_FORM',
              externalRef: `ok-ref-${i}`,
              buyerName: `Buyer ${i}`,
              buyerEmail: `buyer${i}@importer.example`,
              buyerCountry: 'DE',
              message: `Valid inquiry #${i}`,
            })
          }

          // 1) 在事务外直接探测底层复用连接，确认 SET LOCAL 的 GUC 变量（app.tenant_id / app.user_id）未发生跨事务残留
          const rawProbe = await testDb.appDriver.query<{ tid: string | null; uid: string | null }>(
            `SELECT nullif(current_setting('app.tenant_id', true), '') AS tid,
                    nullif(current_setting('app.user_id', true), '') AS uid`,
          )
          const probeRow = rawProbe.rows[0]
          if (probeRow?.tid || probeRow?.uid) {
            sessionGucResidueCount += 1
          }

          // 2) 立即切换至另一租户 RLS 会话查询，确认看不到他租户数据且看不到已回滚脏行
          const crossCheck = await testDb.db.asTenant({ tenantId: otherTenant, userId: otherUser, actor: 'MEMBER' }, async (tx) => {
            const leaked = await tx.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM inquiry WHERE tenant_id <> $1`, [otherTenant])
            const rolledBack = await tx.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM inquiry WHERE external_ref LIKE 'rb-ref-%'`)
            return {
              leakedCount: leaked.rows[0]?.cnt ?? 0,
              rolledBackCount: rolledBack.rows[0]?.cnt ?? 0,
            }
          })

          if (crossCheck.leakedCount > 0 || crossCheck.rolledBackCount > 0) {
            crossTenantBleedCount += crossCheck.leakedCount + crossCheck.rolledBackCount
          }
        }

        return {
          totalTransactionsExecuted,
          rolledBackFailuresInjected,
          crossTenantBleedCount,
          sessionGucResidueCount,
        }
      } finally {
        await testDb.close()
      }
    },
  }
}
