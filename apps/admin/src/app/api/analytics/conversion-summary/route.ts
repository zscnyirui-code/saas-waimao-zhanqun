// G1-05：询盘转化率汇总接口 GET /api/analytics/conversion-summary（直连 analytics_daily VISITORS 与 INQUIRIES 按日对齐）。
// 严格区分：
// - 缺序列（如仅记录访客无询盘日汇总行，或无任何日汇总行）→ seriesStatus='INCOMPLETE_SERIES'，rate/value=null（绝不伪装成实测 0%）；
// - 部分重叠（某天有访客缺询盘行，或某天有询盘缺访客行）→ seriesStatus='PARTIAL_OVERLAP'，拒绝计算失真整窗比率，rate/value=null；
// - 完整逐日对齐且显式 0 访客分母 → seriesStatus='ZERO_DENOMINATOR'，rate/value=null；
// - 完整逐日对齐且访客 > 0（含显式记录 0 条询盘）→ 计算真实转化率（如 10 访客 + 0 询盘行 => 0%）；
//   配对天数 = 窗口天数时 seriesStatus='COMPLETE'，少于窗口时 'PARTIAL_COVERAGE'
//   并以 pairedDaysCount/windowDays 诚实标注覆盖（owner 2026-12-28 批准 B3，
//   与首页 home/summary 同一算法同一默认；显式 coverage=complete 仍为整窗严格口径）。
import { ERROR_CODES } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'
import { readConversionSummary } from './conversion-coverage'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'external_unavailable'): Response {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

function parseWindowDays(raw: string | null): 7 | 14 | 30 | null {
  if (raw === null || raw.trim() === '') return 7
  const cleaned = raw.trim().toLowerCase()
  if (cleaned === '7d' || cleaned === '7') return 7
  if (cleaned === '14d' || cleaned === '14') return 14
  if (cleaned === '30d' || cleaned === '30') return 30
  return null
}

export type { ConversionSeriesStatus } from './conversion-coverage'

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const params = new URL(request.url).searchParams
    const days = parseWindowDays(params.get('window'))
    const coverage = params.get('coverage') ?? 'observed'
    if (days === null || (coverage !== 'observed' && coverage !== 'complete') || params.getAll('coverage').length > 1) return failure('invalid_input')

    const db = await getDb()
    const data = await readConversionSummary(db, session, days, coverage)
    if (!data) return failure('forbidden')
    return Response.json(data, { headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
