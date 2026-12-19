import { unbindSiteCustomDomainInDb } from '@platform/db-repositories/site-domain-rollback'
import { z } from 'zod'
import { getSiteApiRuntimeDeps } from '@/app/api/site/runtime-config'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const unbindDomainBodySchema = z.strictObject({
  confirmHostname: z.string().min(1).max(512).optional(),
})

export async function DELETE(request: Request, { params }: { params: Promise<{ domainId: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth

    const { domainId } = await params
    if (!isValidUuid(domainId)) return jsonFailure('not_found')

    const parsed = unbindDomainBodySchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const deps = getSiteApiRuntimeDeps()
    const outcome = await unbindSiteCustomDomainInDb(await getDb(), {
      tenantId: auth.session.tenantId,
      userId: auth.session.userId,
      domainId,
      confirmHostname: parsed.data.confirmHostname,
      systemDb: deps?.systemDb,
      staticRootDir: deps?.staticRootDir,
      cnameTarget: deps?.cnameTarget,
    })
    return jsonOk(outcome)
  } catch (error) {
    return mapRouteError(error)
  }
}
