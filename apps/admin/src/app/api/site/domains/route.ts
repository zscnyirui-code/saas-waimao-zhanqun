import { bindSiteCustomDomainInDb, listSiteCustomDomainsFromDb } from '@platform/db-repositories/site-domain-rollback'
import { z } from 'zod'
import { getSiteApiRuntimeDeps } from '@/app/api/site/runtime-config'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const bindDomainBodySchema = z.strictObject({
  hostname: z.string().min(1).max(512),
  isPrimary: z.boolean().optional(),
  siteId: z.string().uuid().optional(),
})

export async function GET(_request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const deps = getSiteApiRuntimeDeps()
    const snapshot = await listSiteCustomDomainsFromDb(await getDb(), {
      tenantId: session.tenantId,
      userId: session.userId,
      cnameTarget: deps?.cnameTarget,
    })
    return jsonOk(snapshot)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth

    const parsed = bindDomainBodySchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const deps = getSiteApiRuntimeDeps()
    const outcome = await bindSiteCustomDomainInDb(await getDb(), {
      tenantId: auth.session.tenantId,
      userId: auth.session.userId,
      hostname: parsed.data.hostname,
      isPrimary: parsed.data.isPrimary ?? false,
      siteId: parsed.data.siteId,
      systemDb: deps?.systemDb,
      platformSiteRootDomain: deps?.platformSiteRootDomain,
      adminControlPlaneDomain: deps?.adminControlPlaneDomain,
      cnameTarget: deps?.cnameTarget,
    })

    return jsonOk({ ok: true, created: outcome.created, domain: outcome.domain }, outcome.created ? 201 : 200)
  } catch (error) {
    return mapRouteError(error)
  }
}
