import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readWeeklyReportConfig, saveWeeklyReportConfig, weeklyReportSchema } from '@/server/weekly-report-settings'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk({ config: await readWeeklyReportConfig(await getDb(), session) })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = weeklyReportSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk({ config: await saveWeeklyReportConfig(await getDb(), auth.session, parsed.data) })
  } catch (error) {
    return mapRouteError(error)
  }
}
