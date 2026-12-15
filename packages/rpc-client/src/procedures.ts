// 全域 30+ 商户后台与平台运营台扩展过程挂载器（严格声明 RBAC 权限、读写模式、步进验证与幂等重放）。

import { createHash } from 'node:crypto'
import type { AdminProcedureSpec, OpsProcedureSpec } from '@platform/api-server'
import type { FactEvidenceBinding, FactSourceKind, ProductVariantInput } from '@platform/catalog-facts'
import {
  AppError,
  type FactRecord,
  type FactRiskLevel,
  type FactSubjectType,
  type FactValue,
  isFactUsable,
  isSiteLocale,
  type Role,
  type SiteLocale,
} from '@platform/core'
import type { EditorBlockFieldBinding, EditorCommand, EditorViewportMode, VisualEditorEngine } from '@platform/editor-engine'
import type { ComplianceDsrTicket } from '@platform/growth-ops'
import type { MilestonePaymentRequest } from '@platform/trade-payments'
import type { DomainProceduresMountDeps } from './types.ts'

type SeedSettingsArg = Parameters<VisualEditorEngine['seedSiteSettings']>[1]
type CreatePageArg = Parameters<VisualEditorEngine['createPage']>[1]
type PageTypeArg = CreatePageArg['pageType']
type PageSourceModeArg = CreatePageArg['sourceMode']
type InitialPageDataArg = CreatePageArg['initialData']
type KybSubmitArg = Parameters<DomainProceduresMountDeps['runtime']['tenancy']['submitKybCase']>[1]
type SocialConnectArg = Parameters<DomainProceduresMountDeps['runtime']['growthOps']['connectSocialAccount']>[0]
type SocialPlanArg = Parameters<DomainProceduresMountDeps['runtime']['growthOps']['generateWeeklyContentPlan']>[0]
type PatchSiteArg = Parameters<DomainProceduresMountDeps['runtime']['siteEngine']['applySafeConversationPatch']>[0]

function reqStr(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError('invalid_input', `${field} must be a non-empty string`)
  }
  return value.trim()
}

function optStr(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function reqInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new AppError('invalid_input', `${field} must be a safe integer`)
  }
  return value
}

export function mountExtendedDomainProcedures(deps: DomainProceduresMountDeps): {
  readonly mountedAdminProcedures: readonly string[]
  readonly mountedOpsProcedures: readonly string[]
} {
  const { apiServer, runtime, editor, marketingFunnel, scheduler, webhooksHub } = deps
  const existingAdmin = new Set(apiServer.listAdminProcedures().map((p) => p.name))
  const existingOps = new Set(apiServer.listOpsProcedures().map((p) => p.name))

  const mountedAdmin: string[] = []
  const mountedOps: string[] = []
  const knownFactIdsByTenant = new Map<string, Set<string>>()

  function trackFactId(tenantId: string, factId: string): void {
    let bucket = knownFactIdsByTenant.get(tenantId)
    if (!bucket) {
      bucket = new Set<string>()
      knownFactIdsByTenant.set(tenantId, bucket)
    }
    bucket.add(factId)
  }

  function addAdmin<TInput extends Record<string, unknown>, TOutput>(spec: AdminProcedureSpec<TInput, TOutput>): void {
    if (existingAdmin.has(spec.name)) return
    apiServer.registerAdminProcedure(spec)
    existingAdmin.add(spec.name)
    mountedAdmin.push(spec.name)
  }

  function addOps<TInput extends Record<string, unknown>, TOutput>(spec: OpsProcedureSpec<TInput, TOutput>): void {
    if (existingOps.has(spec.name)) return
    apiServer.registerOpsProcedure(spec)
    existingOps.add(spec.name)
    mountedOps.push(spec.name)
  }

  // ---------------- A2 / A4 组织成员与企业验证 ----------------
  addAdmin({
    name: 'members.invite',
    permission: 'member.manage',
    mode: 'write',
    handler: (ctx, input) =>
      runtime.tenancy.inviteMember(ctx, {
        email: reqStr(input.email, 'email'),
        role: reqStr(input.role, 'role') as Exclude<Role, 'OWNER'>,
      }),
  })

  addAdmin({
    name: 'members.listWorkspaces',
    permission: 'member.manage',
    mode: 'read',
    handler: (ctx) => runtime.tenancy.listUserTenants(ctx.userId),
  })

  addAdmin({
    name: 'kyb.submitCase',
    permission: 'kyb.manage',
    mode: 'write',
    idempotentWrite: true,
    handler: (ctx, input) => runtime.tenancy.submitKybCase(ctx, input as unknown as KybSubmitArg),
  })

  addAdmin({
    name: 'kyb.appealCase',
    permission: 'kyb.manage',
    mode: 'write',
    handler: (ctx, input) =>
      runtime.tenancy.appealKybCase(ctx, {
        caseId: reqStr(input.caseId, 'caseId'),
        supplementNote: reqStr(input.supplementNote, 'supplementNote'),
      }),
  })

  // ---------------- B2 / B4 / B5 / B7 事实账本、证书、目录与术语 ----------------
  addAdmin({
    name: 'facts.createDraft',
    permission: 'fact.manage',
    mode: 'write',
    handler: async (ctx, input) => {
      const created = await runtime.catalogFacts.createCandidateFact({
        tenantId: ctx.tenantId,
        actor: { type: 'USER', id: ctx.userId },
        subjectType: reqStr(input.subjectType, 'subjectType') as FactSubjectType,
        subjectId: input.subjectId === null || input.subjectId === undefined ? null : reqStr(input.subjectId, 'subjectId'),
        attributeKey: reqStr(input.attributeKey, 'attributeKey'),
        value: input.value as FactValue,
        riskLevel: optStr(input.riskLevel) as FactRiskLevel | undefined,
        sourceKind: (optStr(input.sourceKind) ?? 'MERCHANT_INPUT') as FactSourceKind,
        sourceFileId: optStr(input.sourceFileId) ?? null,
        sourceRowOrRegion: optStr(input.sourceRowOrRegion) ?? null,
        validUntil: optStr(input.validUntil) ?? null,
        evidence: (input.evidence as FactEvidenceBinding | null | undefined) ?? null,
      })
      trackFactId(ctx.tenantId, created.id)
      return created
    },
  })

  addAdmin({
    name: 'facts.list',
    permission: 'fact.manage',
    mode: 'read',
    handler: (ctx, input) =>
      runtime.catalogFacts
        .readerForTenant(ctx.tenantId)
        .confirmedFor(
          reqStr(input.subjectType, 'subjectType') as FactSubjectType,
          input.subjectId === null || input.subjectId === undefined ? null : String(input.subjectId),
        ),
  })

  addAdmin({
    name: 'facts.listConflicts',
    permission: 'fact.manage',
    mode: 'read',
    handler: (ctx) => runtime.catalogFacts.listConflicts(ctx.tenantId),
  })

  addAdmin({
    name: 'facts.exportCsv',
    permission: 'fact.manage',
    mode: 'read',
    handler: (ctx) => ({ csv: runtime.catalogFacts.exportFactsCsv(ctx.tenantId) }),
  })

  addAdmin({
    name: 'certificates.register',
    permission: 'fact.manage',
    mode: 'write',
    handler: async (ctx, input) => {
      const res = await runtime.catalogFacts.registerCertificate({
        tenantId: ctx.tenantId,
        actor: { type: 'USER', id: ctx.userId },
        certNumber: reqStr(input.certNumber, 'certNumber'),
        standard: reqStr(input.standard, 'standard'),
        issuer: reqStr(input.issuer, 'issuer'),
        applicableModels: Array.isArray(input.applicableModels) ? input.applicableModels.map(String) : [],
        holderName: reqStr(input.holderName, 'holderName'),
        tenantLegalName: reqStr(input.tenantLegalName, 'tenantLegalName'),
        hasAuthorizationDoc: input.hasAuthorizationDoc === true,
        validUntilDate: reqStr(input.validUntilDate, 'validUntilDate'),
        evidenceFileId: reqStr(input.evidenceFileId, 'evidenceFileId'),
      })
      trackFactId(ctx.tenantId, res.fact.id)
      return res
    },
  })

  addAdmin({
    name: 'products.upsert',
    permission: 'product.manage',
    mode: 'write',
    handler: (ctx, input) => {
      if (input.variants !== undefined && !Array.isArray(input.variants)) {
        throw new AppError('invalid_input', 'variants must be an array')
      }
      return runtime.catalogFacts.upsertProduct({
        tenantId: ctx.tenantId,
        ...(optStr(input.productId) ? { productId: optStr(input.productId) } : {}),
        modelCode: reqStr(input.modelCode, 'modelCode'),
        categoryCode: reqStr(input.categoryCode, 'categoryCode'),
        variants: input.variants === undefined ? [] : (input.variants as readonly ProductVariantInput[]),
        ...(input.primaryAssetId !== undefined ? { primaryAssetId: input.primaryAssetId as string | null } : {}),
      })
    },
  })

  addAdmin({
    name: 'glossary.upsertTerm',
    permission: 'fact.manage',
    mode: 'write',
    handler: async (ctx, input) => {
      const termKey = reqStr(input.termKey, 'termKey')
      if (input.lockedDoNotTranslate !== undefined && typeof input.lockedDoNotTranslate !== 'boolean') {
        throw new AppError('invalid_input', 'lockedDoNotTranslate must be boolean')
      }
      const lockedDoNotTranslate = input.lockedDoNotTranslate === true
      const raw = input.translations === undefined && lockedDoNotTranslate ? {} : input.translations
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new AppError('invalid_input', 'translations must be an object keyed by supported site locales')
      }
      const translations: Record<string, string> = {}
      for (const [locale, target] of Object.entries(raw)) {
        if (!isSiteLocale(locale) || typeof target !== 'string' || !target.trim() || (lockedDoNotTranslate && target !== termKey)) {
          throw new AppError('invalid_input', 'glossary translation must be non-empty, use a supported site locale and respect the term lock')
        }
        translations[locale] = target
      }
      if (!lockedDoNotTranslate && Object.keys(translations).length === 0) {
        throw new AppError('invalid_input', 'an unlocked term needs at least one translation')
      }
      // Manual terms have no source. A cited ledger fact must still be usable when the merchant saves the term.
      const sourceFactId = input.sourceFactId == null ? null : reqStr(input.sourceFactId, 'sourceFactId')
      if (sourceFactId !== null) {
        const reader = runtime.catalogFacts.readerForTenant(ctx.tenantId)
        const fact = (await reader.getMany([sourceFactId])).get(sourceFactId)
        const today = new Date().toISOString().slice(0, 10)
        if (!fact || !isFactUsable({ status: fact.status, valid_until: fact.validUntil }, today)) {
          throw new AppError('fact_unconfirmed', 'glossary source fact is unavailable')
        }
      }
      const entry = {
        termKey,
        tenantId: ctx.tenantId,
        lockedDoNotTranslate,
        translations,
        sourceFactId,
      }
      runtime.catalogFacts.upsertGlossaryTerm(entry)
      return entry
    },
  })

  // ---------------- C4 / C8 域名管理与受限对话补丁改站 ----------------
  addAdmin({
    name: 'domains.claimSubdomain',
    permission: 'domain.manage',
    mode: 'write',
    handler: (ctx, input) => ({
      fqdn: runtime.siteEngine.allocatePlatformSubdomain(ctx.tenantId, reqStr(input.label, 'label')),
    }),
  })

  addAdmin({
    name: 'domains.requestCustomDomain',
    permission: 'domain.manage',
    mode: 'write',
    handler: (ctx, input) =>
      runtime.siteEngine.requestCustomDomain({
        tenantId: ctx.tenantId,
        trustLevel: ctx.trustLevel,
        hostname: reqStr(input.hostname, 'hostname'),
        ...(typeof input.safeBrowsingFlagged === 'boolean' ? { safeBrowsingFlagged: input.safeBrowsingFlagged } : {}),
      }),
  })

  addAdmin({
    name: 'site.patchByChat',
    permission: 'page.edit',
    mode: 'write',
    handler: (_ctx, input) => {
      const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      const reverseIdMap = new Map<string, string>()
      const toSafeUuid = (rawId: string): string => {
        if (uuidRe.test(rawId)) return rawId
        const hex = createHash('sha256').update(rawId, 'utf8').digest('hex')
        const mapped = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
        reverseIdMap.set(mapped, rawId)
        return mapped
      }

      const rawSite = input.site as {
        settings: {
          locales?: readonly string[]
          footer?: { legal?: { privacyPageId?: string; termsPageId?: string } }
        }
        pages: readonly Record<string, unknown>[]
      }
      const requestedPageId = reqStr(input.pageId, 'pageId')
      const safeTargetPageId = toSafeUuid(requestedPageId)

      const normalizedPages: Record<string, unknown>[] = Array.isArray(rawSite?.pages)
        ? rawSite.pages.map((p) => ({
            ...p,
            id: typeof p.id === 'string' ? toSafeUuid(p.id) : p.id,
            type: typeof p.type === 'string' ? p.type.toUpperCase() : p.type,
          }))
        : []

      const existingTypes = new Set(normalizedPages.map((p) => String(p.type)))
      const siteLocales = Array.isArray(rawSite?.settings?.locales) && rawSite.settings.locales.length > 0 ? rawSite.settings.locales : ['en']
      const makeMinimalLocales = (title: string) => {
        const localesMap: Record<string, unknown> = {}
        for (const loc of siteLocales) {
          localesMap[loc] = {
            root: { props: { title } },
            content: [],
          }
        }
        return { schemaVersion: 1, locales: localesMap }
      }

      const privacyId = rawSite?.settings?.footer?.legal?.privacyPageId ?? '00000000-0000-4000-8000-000000000093'
      const termsId = rawSite?.settings?.footer?.legal?.termsPageId ?? '00000000-0000-4000-8000-000000000094'
      const requiredDefaults: readonly { id: string; type: string; route: string; title: string }[] = [
        { id: '00000000-0000-4000-8000-000000000091', type: 'HOME', route: '/', title: 'Home' },
        { id: '00000000-0000-4000-8000-000000000092', type: 'CONTACT', route: '/contact', title: 'Contact' },
        { id: toSafeUuid(privacyId), type: 'PRIVACY', route: '/privacy', title: 'Privacy Policy' },
        { id: toSafeUuid(termsId), type: 'TERMS', route: '/terms', title: 'Terms of Service' },
        { id: '00000000-0000-4000-8000-000000000095', type: 'NOT_FOUND', route: '/not-found', title: 'Not Found' },
      ]
      const syntheticIds = new Set<string>()
      for (const reqPage of requiredDefaults) {
        if (!existingTypes.has(reqPage.type)) {
          syntheticIds.add(reqPage.id)
          normalizedPages.push({
            id: reqPage.id,
            type: reqPage.type,
            route: reqPage.route,
            document: makeMinimalLocales(reqPage.title),
          })
        }
      }

      const patched = runtime.siteEngine.applySafeConversationPatch({
        site: {
          settings: rawSite?.settings,
          pages: normalizedPages,
        },
        pageId: safeTargetPageId,
        locale: reqStr(input.locale, 'locale'),
        operations: input.operations as PatchSiteArg['operations'],
      })

      return {
        ...patched,
        updatedSite: {
          ...patched.updatedSite,
          pages: patched.updatedSite.pages
            .filter((p) => !syntheticIds.has(String(p.id)))
            .map((p) => ({
              ...p,
              id: reverseIdMap.get(String(p.id)) ?? p.id,
            })),
        },
      }
    },
  })

  // ---------------- C3 可视化编辑器全套状态过程 ----------------
  addAdmin({
    name: 'editor.seedSettings',
    permission: 'page.edit',
    mode: 'write',
    handler: (ctx, input) => {
      const settings = input.settings as SeedSettingsArg
      editor.seedSiteSettings(ctx, settings)
      return settings
    },
  })

  addAdmin({
    name: 'editor.createPage',
    permission: 'page.edit',
    mode: 'write',
    handler: (ctx, input) =>
      editor.createPage(ctx, {
        ...(optStr(input.pageId) ? { pageId: optStr(input.pageId) } : {}),
        pageType: reqStr(input.pageType, 'pageType').toUpperCase() as PageTypeArg,
        route: reqStr(input.route, 'route'),
        sourceMode: (optStr(input.sourceMode) ?? 'TEMPLATE') as PageSourceModeArg,
        initialData: input.initialData as InitialPageDataArg,
        ...(optStr(input.locale) ? { locale: optStr(input.locale) as SiteLocale } : {}),
        ...(Array.isArray(input.factBindings) ? { factBindings: input.factBindings as readonly EditorBlockFieldBinding[] } : {}),
        ...(Array.isArray(input.requiredBlockIds) ? { requiredBlockIds: input.requiredBlockIds.map(String) } : {}),
      }),
  })

  addAdmin({
    name: 'editor.acquireLock',
    permission: 'page.edit',
    mode: 'write',
    handler: (ctx, input) =>
      editor.acquirePageLock(ctx, {
        pageId: reqStr(input.pageId, 'pageId'),
        displayName: optStr(input.displayName) ?? ctx.userId,
      }),
  })

  addAdmin({
    name: 'editor.releaseLock',
    permission: 'page.edit',
    mode: 'write',
    handler: (ctx, input) => {
      editor.releasePageLock(ctx, reqStr(input.pageId, 'pageId'))
      return { released: true }
    },
  })

  addAdmin({
    name: 'editor.applyCommand',
    permission: 'page.edit',
    mode: 'write',
    handler: (ctx, input) =>
      editor.applyCommand(ctx, {
        pageId: reqStr(input.pageId, 'pageId'),
        viewportMode: (optStr(input.viewportMode) ?? 'DESKTOP') as EditorViewportMode,
        command: input.command as EditorCommand,
      }),
  })

  addAdmin({
    name: 'editor.autosave',
    permission: 'page.edit',
    mode: 'write',
    handler: (ctx, input) =>
      editor.autosaveDraft(ctx, {
        pageId: reqStr(input.pageId, 'pageId'),
        expectedVersion: reqInt(input.expectedVersion, 'expectedVersion'),
        locale: reqStr(input.locale, 'locale') as SiteLocale,
        pendingData: input.pendingData as InitialPageDataArg,
        ...(typeof input.offlineElapsedMs === 'number' ? { offlineElapsedMs: input.offlineElapsedMs } : {}),
      }),
  })

  addAdmin({
    name: 'editor.undo',
    permission: 'page.edit',
    mode: 'write',
    handler: (ctx, input) => editor.undo(ctx, reqStr(input.pageId, 'pageId')),
  })

  addAdmin({
    name: 'editor.redo',
    permission: 'page.edit',
    mode: 'write',
    handler: (ctx, input) => editor.redo(ctx, reqStr(input.pageId, 'pageId')),
  })

  addAdmin({
    name: 'editor.createPreviewLink',
    permission: 'page.edit',
    mode: 'write',
    handler: (ctx, input) => editor.createPreviewLink(ctx, typeof input.ttlDays === 'number' ? input.ttlDays : 7),
  })

  addAdmin({
    name: 'editor.revokePreviewLinks',
    permission: 'page.edit',
    mode: 'write',
    handler: (ctx) => editor.revokeAllPreviewLinks(ctx),
  })

  // ---------------- E3 / E4 里程碑收款与原路退款 ----------------
  addAdmin({
    name: 'payments.createMilestone',
    permission: 'payment_request.create',
    mode: 'write',
    idempotentWrite: true,
    handler: (ctx, input) =>
      runtime.tradePayments.createMilestonePaymentLink(ctx, {
        quoteId: reqStr(input.quoteId, 'quoteId'),
        milestoneKind: reqStr(input.milestoneKind, 'milestoneKind') as MilestonePaymentRequest['milestoneKind'],
        amountMinor: reqInt(input.amountMinor, 'amountMinor'),
        channel: reqStr(input.channel, 'channel') as MilestonePaymentRequest['channel'],
        expiresAtIso: reqStr(input.expiresAtIso, 'expiresAtIso'),
        idempotencyKey: optStr(input.idempotencyKey) ?? `rpc-ms-${ctx.requestId}`,
      }),
  })

  addAdmin({
    name: 'payments.requestRefund',
    permission: 'refund.create',
    mode: 'write',
    requiresStepUp: true,
    idempotentWrite: true,
    handler: (ctx, input) =>
      runtime.tradePayments.refundMilestonePayment(ctx, {
        paymentRequestId: reqStr(input.paymentRequestId, 'paymentRequestId'),
        amountMinor: reqInt(input.amountMinor, 'amountMinor'),
        idempotencyKey: optStr(input.idempotencyKey) ?? `rpc-ref-${ctx.requestId}`,
        stepUpVerified: true,
      }),
  })

  // ---------------- F1 / F2 / I5 / D3 社媒计划、合规工单与退订压制 ----------------
  addAdmin({
    name: 'social.connectAccount',
    permission: 'social.connect',
    mode: 'write',
    handler: (ctx, input) =>
      runtime.growthOps.connectSocialAccount({
        tenantId: ctx.tenantId,
        platform: reqStr(input.platform, 'platform') as SocialConnectArg['platform'],
        handle: reqStr(input.handle, 'handle'),
        tokenExpiresAtIso: reqStr(input.tokenExpiresAtIso, 'tokenExpiresAtIso'),
      }),
  })

  addAdmin({
    name: 'social.generatePlan',
    permission: 'content_plan.manage',
    mode: 'write',
    idempotentWrite: true,
    handler: async (ctx, input) => {
      const reader = runtime.catalogFacts.readerForTenant(ctx.tenantId)
      const knownIds = [...(knownFactIdsByTenant.get(ctx.tenantId) ?? [])]
      const byIdMap = knownIds.length > 0 ? await reader.getMany(knownIds) : new Map<string, FactRecord>()
      const companyFacts = await reader.confirmedFor('COMPANY', null)
      const mergedMap = new Map<string, FactRecord>()
      for (const f of companyFacts) {
        if (f.status === 'CONFIRMED') mergedMap.set(f.id, f)
      }
      for (const f of byIdMap.values()) {
        if (f.status === 'CONFIRMED') mergedMap.set(f.id, f)
      }
      const explicitFacts = Array.isArray(input.confirmedFacts) ? (input.confirmedFacts as readonly FactRecord[]) : []
      for (const f of explicitFacts) {
        if (f.status === 'CONFIRMED') mergedMap.set(f.id, f)
      }

      return runtime.growthOps.generateWeeklyContentPlan({
        tenantId: ctx.tenantId,
        platforms: (Array.isArray(input.platforms) ? input.platforms.map(String) : []) as SocialPlanArg['platforms'],
        pillars: (Array.isArray(input.pillars) ? input.pillars : []) as SocialPlanArg['pillars'],
        confirmedFacts: [...mergedMap.values()],
        weekStartIso: reqStr(input.weekStartIso, 'weekStartIso'),
      })
    },
  })

  addAdmin({
    name: 'compliance.openTicket',
    permission: 'audit.view',
    mode: 'write',
    handler: (ctx, input) =>
      runtime.growthOps.openComplianceTicket({
        tenantId: ctx.tenantId,
        kind: reqStr(input.kind, 'kind') as ComplianceDsrTicket['kind'],
        requesterEmail: reqStr(input.requesterEmail, 'requesterEmail'),
        nowIso: optStr(input.nowIso) ?? new Date().toISOString(),
      }),
  })

  addAdmin({
    name: 'compliance.exportBundle',
    permission: 'tenant.delete_export',
    mode: 'write',
    requiresStepUp: true,
    handler: (ctx, input) =>
      marketingFunnel.exportPortableTenantBundle(ctx, {
        stepUpVerified: true,
        records:
          input.records && typeof input.records === 'object' && !Array.isArray(input.records) ? (input.records as Readonly<Record<string, unknown>>) : {},
      }),
  })

  addAdmin({
    name: 'channels.listSuppressions',
    permission: 'inquiry.view',
    mode: 'read',
    handler: (ctx) => webhooksHub.listSuppressionRecords(ctx.tenantId),
  })

  // ---------------- I1 / I3 / I6 / I7 平台运营台扩展过程 ----------------
  addOps({
    name: 'ops.reviewKybCase',
    allowedStaffRoles: ['PLATFORM_ADMIN', 'REVIEWER', 'OPERATIONS'],
    requiresCrossTenantTicket: true,
    handler: (staff, input) =>
      runtime.tenancy.reviewKybCaseByStaff({
        staffId: staff.staffId,
        staffRole: staff.staffRole,
        tenantId: reqStr(input.tenantId, 'tenantId'),
        caseId: reqStr(input.caseId, 'caseId'),
        decision: reqStr(input.decision, 'decision') as 'APPROVE_T1' | 'APPROVE_T2' | 'REQUIRE_SUPPLEMENT' | 'REJECT',
        reason: staff.reason,
      }),
  })

  addOps({
    name: 'ops.verifyAuditChain',
    allowedStaffRoles: ['PLATFORM_ADMIN', 'OPERATIONS', 'REVIEWER', 'FINANCE_OPS', 'SUPPORT'],
    requiresCrossTenantTicket: true,
    handler: () => {
      const res = runtime.growthOps.auditLedger.verifyChainIntegrity()
      return {
        valid: res.intact,
        intact: res.intact,
        totalRecords: res.totalRecords,
        brokenAtSeq: res.brokenAtSeq,
      }
    },
  })

  addOps({
    name: 'ops.evaluateTenantSlo',
    allowedStaffRoles: ['PLATFORM_ADMIN', 'OPERATIONS', 'REVIEWER', 'SUPPORT'],
    requiresCrossTenantTicket: true,
    handler: (_staff, input) =>
      runtime.growthOps.evaluateTenantSlo(reqStr(input.tenantId, 'tenantId'), typeof input.maxErrorRateBps === 'number' ? input.maxErrorRateBps : undefined),
  })

  addOps({
    name: 'ops.runSchedulerSweep',
    allowedStaffRoles: ['PLATFORM_ADMIN', 'OPERATIONS'],
    requiresCrossTenantTicket: true,
    handler: (_staff, input) =>
      scheduler.runAllDueJobs({
        ...(typeof input.hoursInactiveForOnboarding === 'number' ? { hoursInactiveForOnboarding: input.hoursInactiveForOnboarding } : {}),
      }),
  })

  addOps({
    name: 'ops.getFunnelReport',
    allowedStaffRoles: ['PLATFORM_ADMIN', 'OPERATIONS', 'FINANCE_OPS'],
    requiresCrossTenantTicket: true,
    handler: () => marketingFunnel.getRegistrationFunnelReport(),
  })

  return {
    mountedAdminProcedures: mountedAdmin,
    mountedOpsProcedures: mountedOps,
  }
}
