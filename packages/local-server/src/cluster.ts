// PKG-25 全平台零端口 Web Fetch 多主机联调集群核心实现（WWW / Admin / Ops / Webhooks / Storefront 边缘域隔离路由）。

import { fileURLToPath } from 'node:url'
import { deriveSigningKey, resolveAppProfile, resolveHmacKeyMaterial } from '@platform/adapters'
import { createPlatformApiServer, type SessionResolverResult } from '@platform/api-server'
import { AppError, SITE_LOCALES, type SiteLocale, type TenantContext } from '@platform/core'
import { createNotificationsAndCrmProHub } from '@platform/crm-inquiries'
import {
  createVisualEditorEngine,
  type EditorBlockFieldBinding,
  type EditorCommand,
  type EditorViewportMode,
  type VisualEditorEngine,
} from '@platform/editor-engine'
import { createPlatformMarketingFunnelService, type OfficialSiteLocale } from '@platform/marketing-funnel'
import { assertBootEnvironmentFromConfig } from '@platform/migration-auditor'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { createPlatformScheduler } from '@platform/scheduler'
import { PAGE_TYPES, type PageData, type PageType } from '@platform/sitespec'
import { createStorefrontWorker } from '@platform/storefront-worker'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { compileAndPublishTenantSite, createTenantEditorTracker } from './site-publisher.ts'
import type { LocalPlatformCluster, LocalPlatformClusterDeps, OpsBearerPrincipal } from './types.ts'

const DEFAULT_ADMIN_HOST = 'admin.platform.local'
const DEFAULT_OPS_HOST = 'ops.platform.local'
const DEFAULT_WWW_HOST = 'www.platform.local'
const DEFAULT_WEBHOOK_HOST = 'webhooks.platform.local'

const VALID_PAGE_TYPES = new Set<string>(PAGE_TYPES)
const VALID_SITE_LOCALES = new Set<string>(SITE_LOCALES)
const VALID_SOURCE_MODES = new Set(['TEMPLATE', 'BLANK', 'AI_GENERATED'])
const VALID_VIEWPORT_MODES = new Set<EditorViewportMode>(['DESKTOP', 'TABLET', 'MOBILE_SIMPLIFIED'])
const VALID_OFFICIAL_LOCALES = new Set<OfficialSiteLocale>(['zh-CN', 'en'])
const VALID_BILINGUAL_PREVIEW_LOCALES = new Set<'en' | 'zh-CN'>(['en', 'zh-CN'])
const ALLOWED_BILINGUAL_PREVIEW_KEYS = new Set(['inquiryId', 'referencedFactIds', 'targetLocale'])

function normalizeHost(rawHost: string): string {
  return rawHost.trim().toLowerCase().replace(/\.+$/, '')
}

function jsonResponse(status: number, body: unknown, extraHeaders?: Readonly<Record<string, string>>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    },
  })
}

function htmlResponse(status: number, html: string, contentType = 'text/html; charset=utf-8', noindex = false): Response {
  const headers: Record<string, string> = {
    'content-type': contentType,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
  }
  if (noindex) {
    headers['x-robots-tag'] = 'noindex, nofollow'
  }
  return new Response(html, { status, headers })
}

function readRequiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError('invalid_input', `${field} must be a non-empty string`)
  }
  return value.trim()
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function resolveOfficialSiteFile(
  files: Readonly<Record<string, { readonly content: string; readonly contentType: string }>>,
  rawPathname: string,
  defaultLocale: OfficialSiteLocale,
): { readonly content: string; readonly contentType: string } | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(rawPathname)
  } catch {
    return null
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    return null
  }
  const trimmed = decoded.replace(/^\/+|\/+$/g, '')
  if (trimmed.length > 0) {
    const segments = trimmed.split('/')
    if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
      return null
    }
  }

  const candidates: string[] = []
  if (trimmed.length === 0) {
    candidates.push('index.html', `${defaultLocale}/index.html`)
  } else {
    candidates.push(`${trimmed}/index.html`, `${trimmed}.html`, trimmed)
    if (trimmed === defaultLocale) {
      candidates.push('index.html')
    } else if (trimmed.startsWith(`${defaultLocale}/`)) {
      const rest = trimmed.slice(defaultLocale.length + 1)
      if (rest.length > 0) {
        candidates.push(`${rest}/index.html`, `${rest}.html`, rest)
      }
    }
  }

  for (const candidate of candidates) {
    const hit = files[candidate] ?? files[`/${candidate}`]
    if (hit) {
      return hit
    }
  }
  return null
}

async function parseJsonObject(request: Request): Promise<Record<string, unknown>> {
  const raw = await request.text()
  if (raw.trim().length === 0) {
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new AppError('invalid_input', 'request body must be valid JSON')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AppError('invalid_input', 'request body must be a JSON object')
  }
  return parsed as Record<string, unknown>
}

/** 启动守卫：档位只读 APP_PROFILE（缺省 local，APP_ENV 忽略）；staging / production 必须 ADAPTER_MODE=live，否则失败关闭 */
function assertBootEnvironment(): void {
  const env = typeof process !== 'undefined' ? process.env : {}
  let envKey = env.APP_PROFILE?.trim() ?? ''
  if (envKey === '') {
    // 与 @platform/adapters 的 resolveAppProfile 一致：生产构建未设档位失败关闭
    if (env.NODE_ENV?.trim().toLowerCase() === 'production') {
      throw new AppError('precondition_failed', 'NODE_ENV=production 时必须显式设置 APP_PROFILE，不能缺省为 local')
    }
    envKey = 'local'
  }
  assertBootEnvironmentFromConfig({
    config: fileURLToPath(new URL('../../../infra/environments/environments.json', import.meta.url)),
    envKey,
    runtimeEnv: env,
  })
}

export function createLocalPlatformClusterImpl(deps?: LocalPlatformClusterDeps): LocalPlatformCluster {
  assertBootEnvironment()
  const now = deps?.now ?? (() => new Date())
  const adminHost = normalizeHost(deps?.hosts?.adminHost ?? DEFAULT_ADMIN_HOST)
  const opsHost = normalizeHost(deps?.hosts?.opsHost ?? DEFAULT_OPS_HOST)
  const wwwHost = normalizeHost(deps?.hosts?.wwwHost ?? DEFAULT_WWW_HOST)
  const webhookHost = normalizeHost(deps?.hosts?.webhookHost ?? DEFAULT_WEBHOOK_HOST)
  const reservedControlHosts = new Set<string>([adminHost, opsHost, wwwHost, webhookHost])
  if (reservedControlHosts.has('') || reservedControlHosts.size !== 4) {
    throw new AppError('precondition_failed', '后台、运营台、官网和 Webhook 的主机名规范化后必须非空且互不相同')
  }

  const runtime = deps?.runtime ?? createPlatformBackendRuntime({ now })
  const renderer = createStaticSiteRenderer()

  const adminTokens = new Map<string, SessionResolverResult>()
  const opsTokens = new Map<string, OpsBearerPrincipal>()
  const trackedTenants = new Set<string>()
  const publishedHostByTenant = new Map<string, string>()
  const publishedSiteContextByTenant = new Map<string, { readonly ctx: TenantContext; readonly domainHostname: string; readonly industry: string }>()
  const withdrawnCertFactIdsByTenant = new Map<string, Set<string>>()
  const editorTracker = createTenantEditorTracker()

  // 派生前先按档位校验主密钥（注入 runtime 时不会经 createAdapterSuite 校验）
  const signingMaster = process.env.PLATFORM_SIGNING_SECRET?.trim()
    ? resolveHmacKeyMaterial(resolveAppProfile(), process.env.PLATFORM_SIGNING_SECRET)
    : undefined
  const rawEditor = createVisualEditorEngine({
    audit: runtime.growthOps.auditLedger,
    now,
    // FU-EDITOR-PREVIEW-KEY：预览令牌用派生子密钥；未配主密钥时由引擎按档位决定（非 local 失败关闭）
    ...(signingMaster === undefined ? {} : { previewSecret: deriveSigningKey(signingMaster, 'editor-preview') }),
  })

  const editor: VisualEditorEngine = {
    ...rawEditor,
    createPage(ctx, input) {
      const record = rawEditor.createPage(ctx, input)
      editorTracker.recordPage(ctx.tenantId, record.pageId)
      return record
    },
    duplicatePage(ctx, sourcePageId, nextRoute, nextPageId) {
      const record = rawEditor.duplicatePage(ctx, sourcePageId, nextRoute, nextPageId)
      editorTracker.recordPage(ctx.tenantId, record.pageId)
      return record
    },
    deleteDraftPage(ctx, pageId) {
      rawEditor.deleteDraftPage(ctx, pageId)
      editorTracker.removePage(ctx.tenantId, pageId)
    },
    applyCommand(ctx, input) {
      const record = rawEditor.applyCommand(ctx, input)
      if (input.command.kind === 'SELECT_ASSET_FOR_SLOT') {
        editorTracker.recordAsset(ctx.tenantId, input.command.asset)
      }
      return record
    },
  }

  const marketingFunnel = createPlatformMarketingFunnelService({
    audit: runtime.growthOps.auditLedger,
    growthOps: runtime.growthOps,
    now,
  })

  const webhooksHub = createWebhooksAndChannelsHub({
    hmacKeyMaterial: signingMaster === undefined ? undefined : deriveSigningKey(signingMaster, 'channel'),
    mailAdapter: runtime.adapters.mail,
    audit: runtime.growthOps.auditLedger,
    now,
  })

  // Runbook 01 的全量探针只补入本集群成功发布的沙盒站点，不隐式扩大业务作业的租户范围。
  const includeLocalPublications =
    deps?.runtime === undefined &&
    runtime.adapters.profile === 'local' &&
    process.env.ADAPTER_MODE?.trim() !== 'live' &&
    runtime.adapters.storage.impl === 'builtin' &&
    runtime.adapters.edgeKv.impl === 'builtin' &&
    runtime.adapters.mail.impl === 'sandbox' &&
    runtime.adapters.mail.sandbox

  const scheduler = createPlatformScheduler({
    runtime,
    getLocalPublishedTenantIds: includeLocalPublications ? () => [...publishedHostByTenant.keys()] : undefined,
    getKnownTenantIds: () => [...trackedTenants],
    getPublishedStorefrontHost: (tenantId) => publishedHostByTenant.get(tenantId),
    republishTenantSiteAfterCertExpiry: async ({ tenantId, expiredFactIds }) => {
      let withdrawn = withdrawnCertFactIdsByTenant.get(tenantId)
      if (!withdrawn) {
        withdrawn = new Set<string>()
        withdrawnCertFactIdsByTenant.set(tenantId, withdrawn)
      }
      for (const factId of expiredFactIds) {
        withdrawn.add(factId.toLowerCase())
      }
      const publishedCtx = publishedSiteContextByTenant.get(tenantId)
      if (!publishedCtx) {
        return false
      }
      const receipt = await compileAndPublishTenantSite({
        ctx: publishedCtx.ctx,
        domainHostname: publishedCtx.domainHostname,
        industry: publishedCtx.industry,
        reservedControlHosts,
        runtime,
        editor,
        tracker: editorTracker,
        renderer,
        now,
        withdrawnExpiredFactIds: withdrawn,
      })
      publishedHostByTenant.set(tenantId, receipt.domainHostname)
      return true
    },
    now,
  })

  const storefrontWorker = createStorefrontWorker({
    runtime,
    adminControlPlaneDomain: adminHost,
    webhookApiDomain: webhookHost,
    nowMs: () => now().getTime(),
  })

  const apiServer = createPlatformApiServer({
    runtime,
    resolveAdminSession: (tok) => adminTokens.get(tok) ?? null,
    resolveOpsStaffSession: (tok) => opsTokens.get(tok) ?? null,
  })

  apiServer.registerAdminProcedure({
    name: 'editor.createPage',
    permission: 'page.edit',
    mode: 'write',
    handler: (ctx, input) => {
      const pageTypeRaw = readRequiredString(input.pageType, 'pageType')
      if (!VALID_PAGE_TYPES.has(pageTypeRaw)) {
        throw new AppError('validation_failed', `unsupported pageType: ${pageTypeRaw}`)
      }
      const route = readRequiredString(input.route, 'route')
      const sourceModeRaw = readOptionalString(input.sourceMode) ?? 'TEMPLATE'
      if (!VALID_SOURCE_MODES.has(sourceModeRaw)) {
        throw new AppError('validation_failed', `unsupported sourceMode: ${sourceModeRaw}`)
      }
      if (!input.initialData || typeof input.initialData !== 'object' || Array.isArray(input.initialData)) {
        throw new AppError('invalid_input', 'initialData must be a PageData object')
      }
      const localeRaw = readOptionalString(input.locale)
      if (localeRaw !== undefined && !VALID_SITE_LOCALES.has(localeRaw)) {
        throw new AppError('validation_failed', `unsupported locale: ${localeRaw}`)
      }

      return editor.createPage(ctx, {
        pageId: readOptionalString(input.pageId),
        pageType: pageTypeRaw as PageType,
        route,
        sourceMode: sourceModeRaw as 'TEMPLATE' | 'BLANK' | 'AI_GENERATED',
        initialData: input.initialData as PageData,
        locale: localeRaw as SiteLocale | undefined,
        requiredBlockIds: Array.isArray(input.requiredBlockIds) ? input.requiredBlockIds.map(String) : undefined,
        factBindings: Array.isArray(input.factBindings) ? (input.factBindings as readonly EditorBlockFieldBinding[]) : undefined,
      })
    },
  })

  apiServer.registerAdminProcedure({
    name: 'editor.applyCommand',
    permission: 'page.edit',
    mode: 'write',
    handler: (ctx, input) => {
      const pageId = readRequiredString(input.pageId, 'pageId')
      const viewportModeRaw = readOptionalString(input.viewportMode) ?? 'DESKTOP'
      if (!VALID_VIEWPORT_MODES.has(viewportModeRaw as EditorViewportMode)) {
        throw new AppError('validation_failed', `unsupported viewportMode: ${viewportModeRaw}`)
      }
      if (!input.command || typeof input.command !== 'object' || Array.isArray(input.command)) {
        throw new AppError('invalid_input', 'command must be an EditorCommand object')
      }

      return editor.applyCommand(ctx, {
        pageId,
        viewportMode: viewportModeRaw as EditorViewportMode,
        command: input.command as EditorCommand,
      })
    },
  })

  apiServer.registerAdminProcedure({
    name: 'editor.configureInquiryForm',
    permission: 'page.edit',
    mode: 'write',
    handler: (ctx, input) => {
      if (!Array.isArray(input.fields)) {
        throw new AppError('invalid_input', 'fields must be an array of InquiryFormFieldConfig')
      }
      const fields = input.fields.map((raw, idx) => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new AppError('invalid_input', `fields[${idx}] must be an object`)
        }
        const rec = raw as Record<string, unknown>
        const key = readRequiredString(rec.key, `fields[${idx}].key`)
        const labelZh = typeof rec.labelZh === 'string' ? rec.labelZh : ''
        const labelEn = typeof rec.labelEn === 'string' ? rec.labelEn : ''
        const required = Boolean(rec.required)
        return { key, labelZh, labelEn, required }
      })
      const postSubmitMessageZh = typeof input.postSubmitMessageZh === 'string' ? input.postSubmitMessageZh : ''
      const postSubmitMessageEn = typeof input.postSubmitMessageEn === 'string' ? input.postSubmitMessageEn : ''
      return editor.configureInquiryForm(ctx, {
        fields,
        postSubmitMessageZh,
        postSubmitMessageEn,
      })
    },
  })

  apiServer.registerAdminProcedure({
    name: 'editor.getInquiryFormSettings',
    permission: 'page.edit',
    mode: 'read',
    handler: (ctx) => {
      return editor.getInquiryFormSettings(ctx)
    },
  })

  apiServer.registerAdminProcedure({
    name: 'site.compileAndPublish',
    permission: 'site.publish',
    mode: 'write',
    handler: async (ctx, input) => {
      const domainHostname = readRequiredString(input.domainHostname, 'domainHostname')
      const industry = readOptionalString(input.industry) ?? 'lighting'

      const receipt = await compileAndPublishTenantSite({
        ctx,
        domainHostname,
        industry,
        reservedControlHosts,
        runtime,
        editor,
        tracker: editorTracker,
        renderer,
        now,
        withdrawnExpiredFactIds: withdrawnCertFactIdsByTenant.get(ctx.tenantId),
      })
      // 仅使用发布完成后的规范化回执；上传中或失败时仍保留上次成功的主机。
      publishedHostByTenant.set(ctx.tenantId, receipt.domainHostname)
      publishedSiteContextByTenant.set(ctx.tenantId, { ctx, domainHostname: receipt.domainHostname, industry })
      return receipt
    },
  })

  const crmHub = createNotificationsAndCrmProHub({
    crm: runtime.crmInquiries,
    mail: runtime.adapters.mail,
    audit: runtime.growthOps.auditLedger,
    walletForTenant: (tid) => runtime.wallet.gateForTenant(tid),
    factsForTenant: (tid) => runtime.catalogFacts.readerForTenant(tid),
    now,
  })

  apiServer.registerAdminProcedure({
    name: 'inquiries.previewBilingualReply',
    permission: 'inquiry.reply',
    mode: 'write',
    handler: (ctx, input) => {
      for (const key of Object.keys(input)) {
        if (!ALLOWED_BILINGUAL_PREVIEW_KEYS.has(key)) {
          throw new AppError('invalid_input', `unexpected field: ${key}`)
        }
      }
      const inquiryId = readRequiredString(input.inquiryId, 'inquiryId')
      const targetLocaleRaw = typeof input.targetLocale === 'string' ? input.targetLocale.trim() : ''
      if (!VALID_BILINGUAL_PREVIEW_LOCALES.has(targetLocaleRaw as 'en' | 'zh-CN')) {
        throw new AppError('validation_failed', `unsupported targetLocale: ${targetLocaleRaw || '(missing)'}`)
      }
      if (!Array.isArray(input.referencedFactIds)) {
        throw new AppError('invalid_input', 'referencedFactIds must be an array of fact IDs')
      }
      const referencedFactIds = input.referencedFactIds.map((item, idx) => readRequiredString(item, `referencedFactIds[${idx}]`))
      return crmHub.draftBilingualReplyWithAttachments(ctx, {
        inquiryId,
        targetLocale: targetLocaleRaw as 'en' | 'zh-CN',
        referencedFactIds,
      })
    },
  })

  apiServer.registerOpsProcedure({
    name: 'ops.runSchedulerSweep',
    allowedStaffRoles: ['PLATFORM_ADMIN', 'OPERATIONS'],
    requiresCrossTenantTicket: true,
    handler: async (_staff, input) => {
      const hoursInactive =
        typeof input.hoursInactiveForOnboarding === 'number' && Number.isFinite(input.hoursInactiveForOnboarding) ? input.hoursInactiveForOnboarding : undefined
      return scheduler.runAllDueJobs({
        hoursInactiveForOnboarding: hoursInactive,
      })
    },
  })

  async function handleWwwFetch(request: Request, url: URL): Promise<Response> {
    const method = request.method.toUpperCase()

    if (url.pathname === '/_api/funnel/visit') {
      if (method !== 'POST') {
        return jsonResponse(405, { ok: false, error: { code: 'invalid_input', message: 'Method not allowed' } })
      }
      try {
        const body = await parseJsonObject(request)
        const visitorSessionKey = readRequiredString(body.visitorSessionKey, 'visitorSessionKey')
        const path = readRequiredString(body.path, 'path')
        const localeRaw = readOptionalString(body.locale) ?? 'en'
        if (!VALID_OFFICIAL_LOCALES.has(localeRaw as OfficialSiteLocale)) {
          throw new AppError('validation_failed', `unsupported official site locale: ${localeRaw}`)
        }
        const recorded = marketingFunnel.recordLandingVisit({
          visitorSessionKey,
          path,
          locale: localeRaw as OfficialSiteLocale,
          utmSource: readOptionalString(body.utmSource),
          utmMedium: readOptionalString(body.utmMedium),
          utmCampaign: readOptionalString(body.utmCampaign),
          referrerHost: readOptionalString(body.referrerHost),
        })
        return jsonResponse(200, { ok: true, ...recorded, data: recorded })
      } catch (err) {
        const code = err instanceof AppError ? err.code : 'invalid_input'
        const status = apiServer.mapErrorCodeToHttpStatus(code)
        return jsonResponse(status, {
          ok: false,
          error: {
            code,
            message: err instanceof Error ? err.message : 'invalid funnel visit payload',
          },
        })
      }
    }

    if (method !== 'GET' && method !== 'HEAD') {
      return jsonResponse(405, { ok: false, error: { code: 'invalid_input', message: 'Method not allowed' } })
    }

    const officialSpec = marketingFunnel.buildOfficialPlatformSiteSpec()
    const defaultLocale: OfficialSiteLocale = officialSpec.settings.defaultLocale === 'zh-CN' ? 'zh-CN' : 'en'
    const compiled = marketingFunnel.compileAndVerifyOfficialSite()
    const matched = resolveOfficialSiteFile(compiled.artifact.files, url.pathname, defaultLocale)

    if (!matched) {
      const notFoundHtml =
        compiled.artifact.files['404.html']?.content ??
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>404</title></head><body><h1>Not Found</h1></body></html>'
      return htmlResponse(404, method === 'HEAD' ? '' : notFoundHtml, 'text/html; charset=utf-8', true)
    }

    return htmlResponse(200, method === 'HEAD' ? '' : matched.content, matched.contentType)
  }

  async function handleOpsHostFetch(request: Request, url: URL): Promise<Response> {
    if (!url.pathname.startsWith('/api/rpc/') || url.pathname.length <= '/api/rpc/'.length) {
      return jsonResponse(404, { ok: false, error: { code: 'not_found', message: 'Ops endpoint not found' } }, { 'x-robots-tag': 'noindex, nofollow' })
    }

    if (request.method.toUpperCase() !== 'POST') {
      return apiServer.handleOpsFetch(request)
    }

    const rawText = await request.text()
    let parsedObj: Record<string, unknown> | null = null
    if (rawText.trim().length === 0) {
      parsedObj = {}
    } else {
      try {
        const candidate: unknown = JSON.parse(rawText)
        if (candidate !== null && typeof candidate === 'object' && !Array.isArray(candidate)) {
          parsedObj = { ...(candidate as Record<string, unknown>) }
        }
      } catch {
        parsedObj = null
      }
    }

    if (!parsedObj) {
      const passthrough = new Request(request.url, {
        method: request.method,
        headers: request.headers,
        body: rawText,
      })
      return apiServer.handleOpsFetch(passthrough)
    }

    const headerTicketId = request.headers.get('x-ops-ticket-id')?.trim() ?? ''
    const headerReason = request.headers.get('x-ops-reason')?.trim() ?? ''

    if ((typeof parsedObj.ticketId !== 'string' || parsedObj.ticketId.trim().length === 0) && headerTicketId.length > 0) {
      parsedObj.ticketId = headerTicketId
    }
    if ((typeof parsedObj.reason !== 'string' || parsedObj.reason.trim().length === 0) && headerReason.length > 0) {
      parsedObj.reason = headerReason
    }

    const finalTicketId = typeof parsedObj.ticketId === 'string' ? parsedObj.ticketId.trim() : ''
    const finalReason = typeof parsedObj.reason === 'string' ? parsedObj.reason.trim() : ''

    const forwarded = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: JSON.stringify(parsedObj),
    })

    const response = await apiServer.handleOpsFetch(forwarded)

    if (response.status === 422 && (finalTicketId.length === 0 || finalReason.length === 0)) {
      return jsonResponse(
        400,
        {
          ok: false,
          error: {
            code: 'invalid_input',
            message: apiServer.getLocalizedErrorMessage('invalid_input', 'en'),
          },
        },
        { 'x-robots-tag': 'noindex, nofollow' },
      )
    }

    if (url.pathname.replace(/\/+$/, '') === '/api/rpc/ops.emergencyFreezeTenant' && response.status === 200) {
      const frozenTenantId = typeof parsedObj.tenantId === 'string' ? parsedObj.tenantId.trim() : ''
      if (frozenTenantId.length > 0) {
        runtime.siteEngine.setServingState(frozenTenantId, 'FROZEN_ABUSE')
      }
    }

    return response
  }

  async function handleWebhookHostFetch(request: Request, url: URL): Promise<Response> {
    if (url.pathname === '/webhooks/payment') {
      return storefrontWorker.fetch(request)
    }

    if (url.pathname !== '/webhooks/email' && url.pathname !== '/webhooks/social' && url.pathname !== '/webhooks/inbound-message') {
      return jsonResponse(404, { ok: false, error: { code: 'not_found', message: 'Webhook endpoint not found' } }, { 'x-robots-tag': 'noindex, nofollow' })
    }

    if (request.method.toUpperCase() !== 'POST') {
      return jsonResponse(405, { ok: false, error: { code: 'invalid_input', message: 'Webhook requires HTTP POST' } }, { 'x-robots-tag': 'noindex, nofollow' })
    }

    const rawBody = await request.text()
    const signature = request.headers.get('x-webhook-signature')?.trim() ?? ''

    try {
      if (url.pathname === '/webhooks/email') {
        const result = await webhooksHub.ingestMailFeedbackWebhook({ rawBody, signature })
        return jsonResponse(200, { ok: true, ...result, data: result }, { 'x-robots-tag': 'noindex, nofollow' })
      }
      if (url.pathname === '/webhooks/social') {
        const result = await webhooksHub.ingestSocialCallbackWebhook({ rawBody, signature })
        return jsonResponse(200, { ok: true, ...result, data: result }, { 'x-robots-tag': 'noindex, nofollow' })
      }
      const result = await webhooksHub.ingestInboundChannelWebhook({ rawBody, signature })
      return jsonResponse(200, { ok: true, ...result, data: result }, { 'x-robots-tag': 'noindex, nofollow' })
    } catch (err) {
      const code = err instanceof AppError ? err.code : 'unauthenticated'
      const status = err instanceof AppError ? apiServer.mapErrorCodeToHttpStatus(err.code) : 401
      return jsonResponse(
        status,
        {
          ok: false,
          error: {
            code,
            message: apiServer.getLocalizedErrorMessage(code, 'en'),
          },
        },
        { 'x-robots-tag': 'noindex, nofollow' },
      )
    }
  }

  async function handleStorefrontHostFetch(request: Request, url: URL, hostname: string): Promise<Response> {
    const pointer = await runtime.adapters.edgeKv.resolveHost(hostname)
    if (pointer && runtime.growthOps.isTenantEmergencyFrozen(pointer.tenantId)) {
      runtime.siteEngine.setServingState(pointer.tenantId, 'FROZEN_ABUSE')
      if (url.pathname === '/_api' || url.pathname.startsWith('/_api/')) {
        return jsonResponse(
          451,
          { code: 'forbidden', message: 'Storefront is currently unavailable' },
          { 'x-robots-tag': 'noindex, nofollow', 'cache-control': 'no-store' },
        )
      }
    }
    return storefrontWorker.fetch(request)
  }

  return {
    runtime,
    apiServer,
    editor,
    marketingFunnel,
    renderer,
    storefrontWorker,
    webhooksHub,
    scheduler,

    registerAdminBearerToken(token: string, session: SessionResolverResult) {
      const trimmed = token.trim()
      if (trimmed.length === 0) {
        throw new AppError('invalid_input', 'bearer token must be a non-empty string')
      }
      adminTokens.set(trimmed, session)
    },

    registerOpsBearerToken(token: string, session: OpsBearerPrincipal) {
      const trimmed = token.trim()
      if (trimmed.length === 0) {
        throw new AppError('invalid_input', 'ops bearer token must be a non-empty string')
      }
      opsTokens.set(trimmed, session)
    },

    trackTenantForScheduler(tenantId: string) {
      const trimmed = tenantId.trim()
      if (trimmed.length > 0) {
        trackedTenants.add(trimmed)
      }
    },

    async fetch(request: Request): Promise<Response> {
      let url: URL
      try {
        url = new URL(request.url)
      } catch {
        return jsonResponse(400, { ok: false, error: { code: 'invalid_input', message: 'Malformed request URL' } })
      }

      const hostname = normalizeHost(url.hostname)

      if (hostname === wwwHost) {
        return handleWwwFetch(request, url)
      }

      if (hostname === adminHost) {
        if (url.pathname.startsWith('/api/rpc/') && url.pathname.length > '/api/rpc/'.length) {
          return apiServer.handleAdminFetch(request)
        }
        return jsonResponse(
          403,
          {
            ok: false,
            error: {
              code: 'forbidden',
              message: 'Storefront endpoints are strictly isolated from the admin control plane domain',
            },
          },
          { 'x-robots-tag': 'noindex, nofollow' },
        )
      }

      if (hostname === opsHost) {
        return handleOpsHostFetch(request, url)
      }

      if (hostname === webhookHost) {
        return handleWebhookHostFetch(request, url)
      }

      return handleStorefrontHostFetch(request, url, hostname)
    },
  }
}
