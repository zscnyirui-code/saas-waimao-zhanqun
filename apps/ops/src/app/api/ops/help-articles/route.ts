import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { handleOpsWrite, OPS_WRITE_ROLES } from '@/server/ops-finance-write'
import { listOpsHelpArticles, writeOpsHelpArticle } from '@/server/ops-help-articles'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台查看帮助文章')
    if (auth instanceof Response) return auth
    const articles = await listOpsHelpArticles(auth.db, auth.staff.staffId)
    return opsJsonOk({ canWrite: !auth.qaTenantIds && OPS_WRITE_ROLES.has(auth.staff.staffRole), articles })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  return handleOpsWrite(request, '运营台维护帮助文章', writeOpsHelpArticle)
}
