import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { sendTestWeeklyReport, weeklyReportSchema } from '@/server/weekly-report-settings'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = weeklyReportSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk(await sendTestWeeklyReport(await getDb(), auth.session, parsed.data))
  } catch (error) {
    return mapRouteError(error)
  }
}
