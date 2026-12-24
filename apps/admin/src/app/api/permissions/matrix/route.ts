import { PERMISSION_MATRIX, PERMISSIONS } from '@platform/core'
import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'

export const dynamic = 'force-dynamic'

/** The role permissions the server enforces. */
export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk({ rows: PERMISSIONS.map((permission) => ({ permission, ...PERMISSION_MATRIX[permission] })) })
  } catch (error) {
    return mapRouteError(error)
  }
}
