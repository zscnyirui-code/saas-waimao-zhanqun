import { createNodeDnsSiteDomainResolver, verifySiteCustomDomainDnsInDb } from '@platform/db-repositories/site-domain-rollback'
import { z } from 'zod'
import { getSiteApiRuntimeDeps } from '@/app/api/site/runtime-config'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { publicDomain } from '../../public-domain'

export const dynamic = 'force-dynamic'

// 严禁接受客户端自报 DNS TXT/CNAME 观测值以防绕过所有权核验；仅允许空 JSON 对象触发服务端探测。
const verifyDomainBodySchema = z.strictObject({})

export async function POST(request: Request, { params }: { params: Promise<{ domainId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth

    const { domainId } = await params
    if (!isValidUuid(domainId)) return jsonFailure('not_found')

    const parsed = verifyDomainBodySchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const deps = getSiteApiRuntimeDeps()
    const outcome = await verifySiteCustomDomainDnsInDb(await getDb(), {
      tenantId: auth.session.tenantId,
      userId: auth.session.userId,
      domainId,
      resolver:
        deps?.dnsResolver !== undefined
          ? deps.dnsResolver
          : (process.env.SITE_DOMAIN_LIVE_DNS_PROBE ?? '').trim() === '0'
            ? null
            : createNodeDnsSiteDomainResolver(),
      systemDb: deps?.systemDb,
      staticRootDir: deps?.staticRootDir,
      cnameTarget: deps?.cnameTarget,
      now: deps?.now,
    })

    return jsonOk({ ...outcome, domain: publicDomain(outcome.domain) })
  } catch (error) {
    return mapRouteError(error)
  }
}
