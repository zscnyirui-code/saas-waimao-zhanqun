import { cookies } from 'next/headers'
import { toOrgShortCode } from '@/app/settings/switch-org/org-switch-model'
import { openWorkspace } from '@/server/agency-pg'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { SESSION_COOKIE } from '@/server/auth'
import { getDb } from '@/server/db'
import { loadMyWorkspaces } from '@/server/my-workspaces-pg'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request)
    if (input instanceof Response) return input
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const code = (input.body as { targetOrgCode?: unknown } | null)?.targetOrgCode
    if (typeof code !== 'string') return jsonFailure('invalid_input')

    const db = await getDb()
    // The code is only looked up among the person's own workspaces
    const target = (await loadMyWorkspaces(db, input.session)).find((w) => toOrgShortCode(w.tenantId) === code)
    if (!target) return jsonFailure('forbidden')
    if (target.siteStatus === 'frozen') return jsonFailure('forbidden', 423)
    const token = (await cookies()).get(SESSION_COOKIE)?.value ?? ''
    if (!(await openWorkspace(db, input.session.userId, token, target.tenantId))) return jsonFailure('forbidden')
    return jsonOk({ workspaceName: target.name, role: target.role, siteStatus: target.siteStatus })
  } catch (error) {
    return mapRouteError(error)
  }
}
