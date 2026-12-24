// ADM-SEO-META-REDIRECT-API：可复用的 SEO HTTP Route Handler 处理器。
// 统一复用 @/server/api-http 的会话认证、同源 Origin 校验、有界 UTF-8 请求体与错误码映射。
import { publicUrl } from '@platform/access-gate'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { livePageMetaPatchSchema, updateLivePageMeta } from './live-page-meta'
import {
  createSiteRedirect,
  createSiteRedirects,
  deleteSiteRedirect,
  getPageSeoMeta,
  getSiteSeoSettings,
  listSeoPagesMeta,
  listSiteRedirects,
  replaceSiteRedirects,
  SeoMetaRejected,
  updatePageSeoMeta,
  updateSiteRedirect,
  updateSiteSeoSettings,
} from './service'
import {
  batchRedirectsPutSchema,
  normalizePageMetaInput,
  normalizeSingleRedirectInput,
  pageMetaPatchSchema,
  REDIRECT_MAX_RULES,
  redirectRuleInputSchema,
  siteSeoSettingsPatchSchema,
} from './validation'

function resolveSiteParam(raw: string | null | undefined): string | undefined {
  if (!raw?.trim()) return undefined
  return raw.trim()
}

export async function handleGetSeoMetaInventory(request: Request, explicitSiteId?: string): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const searchParams = new URL(request.url).searchParams
    const queryPageId = searchParams.get('pageId')
    if (queryPageId !== null) {
      if (!isValidUuid(queryPageId)) return jsonFailure('invalid_input')
      return jsonOk(await getPageSeoMeta(await getDb(), session, queryPageId))
    }

    const querySiteId = searchParams.get('siteId')
    const siteId = explicitSiteId ?? resolveSiteParam(querySiteId)
    if (siteId && siteId !== 'current' && !isValidUuid(siteId)) return jsonFailure('invalid_input')

    return jsonOk(await listSeoPagesMeta(await getDb(), session, siteId))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function handleGetPageMeta(pageId: string): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!isValidUuid(pageId)) return jsonFailure('invalid_input')
    return jsonOk(await getPageSeoMeta(await getDb(), session, pageId))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function handleWritePageMeta(request: Request, explicitPageId?: string): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request, { maxBytes: 16_384, allowQuery: !explicitPageId })
    if (auth instanceof Response) return auth

    if (explicitPageId && isValidUuid(explicitPageId)) {
      const livePatch = livePageMetaPatchSchema.safeParse(auth.body)
      if (livePatch.success) return jsonOk(await updateLivePageMeta(await getDb(), auth.session, explicitPageId, livePatch.data))
    }

    const parsed = pageMetaPatchSchema.safeParse(auth.body)
    if (!parsed.success) {
      return jsonFailure('invalid_input', 400, { issues: parsed.error.issues.map((i) => i.message) })
    }

    const pageId = explicitPageId ?? parsed.data.pageId ?? new URL(request.url).searchParams.get('pageId')
    if (!isValidUuid(pageId)) return jsonFailure('invalid_input')

    const result = await updatePageSeoMeta(await getDb(), auth.session, pageId, normalizePageMetaInput(parsed.data))
    return jsonOk(result)
  } catch (error) {
    if (error instanceof SeoMetaRejected) return jsonFailure('invalid_input', 400, { reason: error.reason, message: error.message })
    return mapRouteError(error)
  }
}

export async function handleGetSiteSeoSettings(siteId: string): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (siteId !== 'current' && !isValidUuid(siteId)) return jsonFailure('invalid_input')
    return jsonOk(await getSiteSeoSettings(await getDb(), session, siteId))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function handleWriteSiteSeoSettings(request: Request, explicitSiteId?: string): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request, { maxBytes: 16_384 })
    if (auth instanceof Response) return auth

    const parsed = siteSeoSettingsPatchSchema.safeParse(auth.body)
    if (!parsed.success) {
      return jsonFailure('invalid_input', 400, { issues: parsed.error.issues.map((i) => i.message) })
    }

    const siteId = explicitSiteId ?? parsed.data.siteId
    if (siteId && siteId !== 'current' && !isValidUuid(siteId)) return jsonFailure('invalid_input')

    const result = await updateSiteSeoSettings(await getDb(), auth.session, siteId, {
      locale: parsed.data.locale,
      titleTemplate: parsed.data.titleTemplate.trim(),
      ...(parsed.data.defaultDescription !== undefined ? { defaultDescription: parsed.data.defaultDescription } : {}),
    })
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function handleGetRedirects(request: Request, explicitSiteId?: string): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const siteId = explicitSiteId ?? resolveSiteParam(new URL(request.url).searchParams.get('siteId'))
    if (siteId && siteId !== 'current' && !isValidUuid(siteId)) return jsonFailure('invalid_input')

    return jsonOk(await listSiteRedirects(await getDb(), session, siteId))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function handleCreateRedirect(request: Request, explicitSiteId?: string): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request, { maxBytes: 16_384 })
    if (auth instanceof Response) return auth

    // /seo/redirects also sends what the rule form is doing: mode create, update (with id) or batch (with items)
    const { mode, previousFrom: _previousFrom, items, ...single } = (auth.body ?? {}) as Record<string, unknown>
    if (mode !== undefined && mode !== 'create' && mode !== 'update' && mode !== 'batch') return jsonFailure('invalid_input')
    const parsed = redirectRuleInputSchema
      .array()
      .min(1)
      .max(REDIRECT_MAX_RULES)
      .safeParse(mode === 'batch' ? items : [single])
    if (!parsed.success) return jsonFailure('invalid_input')

    const rules = []
    for (const item of parsed.data) {
      const normalized = normalizeSingleRedirectInput(item)
      if (!normalized.ok) return jsonFailure('invalid_input', 400, { reason: normalized.errorCode })
      rules.push(normalized.rule)
    }

    if (explicitSiteId && explicitSiteId !== 'current' && !isValidUuid(explicitSiteId)) {
      return jsonFailure('invalid_input')
    }

    const db = await getDb()
    const [first] = rules
    const id = parsed.data[0]?.id
    if (mode === 'update' && (!id || !first)) return jsonFailure('invalid_input')
    const result =
      mode === 'batch'
        ? await createSiteRedirects(db, auth.session, explicitSiteId, rules)
        : mode === 'update' && id && first
          ? await updateSiteRedirect(db, auth.session, explicitSiteId, id, first)
          : first && (await createSiteRedirect(db, auth.session, explicitSiteId, first))
    // the whole list goes back so the screen shows stored rows with their real ids
    const { rules: stored } = await listSiteRedirects(db, auth.session, explicitSiteId)
    return jsonOk({ ...result, rules: stored }, mode === 'update' ? 200 : 201)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function handlePutRedirects(request: Request, explicitSiteId?: string): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request, { maxBytes: 256_000 })
    if (auth instanceof Response) return auth

    const rawBody = auth.body as Record<string, unknown>
    if (Array.isArray(rawBody.rules)) {
      const parsedBatch = batchRedirectsPutSchema.safeParse(auth.body)
      if (!parsedBatch.success) return jsonFailure('invalid_input')

      const siteId = explicitSiteId ?? parsedBatch.data.siteId
      if (siteId && siteId !== 'current' && !isValidUuid(siteId)) return jsonFailure('invalid_input')

      const normalizedRules = []
      for (const item of parsedBatch.data.rules) {
        const res = normalizeSingleRedirectInput(item)
        if (!res.ok) {
          return jsonFailure('invalid_input', 400, { reason: res.errorCode })
        }
        normalizedRules.push(res.rule)
      }

      const result = await replaceSiteRedirects(await getDb(), auth.session, siteId, normalizedRules)
      return jsonOk(result)
    }

    const parsedSingle = redirectRuleInputSchema.safeParse(auth.body)
    if (!parsedSingle.success || !parsedSingle.data.id || !isValidUuid(parsedSingle.data.id)) {
      return jsonFailure('invalid_input')
    }

    const normalized = normalizeSingleRedirectInput(parsedSingle.data)
    if (!normalized.ok) {
      return jsonFailure('invalid_input', 400, { reason: normalized.errorCode })
    }

    if (explicitSiteId && explicitSiteId !== 'current' && !isValidUuid(explicitSiteId)) {
      return jsonFailure('invalid_input')
    }

    const result = await updateSiteRedirect(await getDb(), auth.session, explicitSiteId, parsedSingle.data.id, normalized.rule)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function handleDeleteRedirect(request: Request, explicitSiteId?: string): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const url = publicUrl(request)
    const originHeader = request.headers.get('origin')
    if (originHeader !== null && originHeader !== url.origin) {
      return jsonFailure('forbidden')
    }

    let redirectId = url.searchParams.get('id')
    if (!redirectId) {
      try {
        const text = await request.text()
        if (text.trim()) {
          const parsed: unknown = JSON.parse(text)
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof (parsed as { id?: unknown }).id === 'string') {
            redirectId = (parsed as { id: string }).id
          }
        }
      } catch {
        return jsonFailure('invalid_input')
      }
    }

    if (!isValidUuid(redirectId)) return jsonFailure('invalid_input')
    if (explicitSiteId && explicitSiteId !== 'current' && !isValidUuid(explicitSiteId)) {
      return jsonFailure('invalid_input')
    }

    const result = await deleteSiteRedirect(await getDb(), session, explicitSiteId, redirectId)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
