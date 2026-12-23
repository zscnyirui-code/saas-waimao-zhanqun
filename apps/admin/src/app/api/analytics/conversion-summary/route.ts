// G1-05：询盘转化率汇总接口 GET /api/analytics/conversion-summary（直连 analytics_daily VISITORS 与 INQUIRIES 按日对齐）。
// 严格区分：
// - 缺序列（如仅记录访客无询盘日汇总行，或无任何日汇总行）→ seriesStatus='INCOMPLETE_SERIES'，rate/value=null（绝不伪装成实测 0%）；
// - 部分重叠（某天有访客缺询盘行，或某天有询盘缺访客行）→ seriesStatus='PARTIAL_OVERLAP'，拒绝计算失真整窗比率，rate/value=null；
// - 完整逐日对齐且显式 0 访客分母 → seriesStatus='ZERO_DENOMINATOR'，rate/value=null；
// - 完整逐日对齐且访客 > 0（含显式记录 0 条询盘）→ seriesStatus='COMPLETE'，计算真实转化率（如 10 访客 + 0 询盘行 => 0%）。
import { ERROR_CODES } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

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

export type ConversionSeriesStatus = 'COMPLETE' | 'INCOMPLETE_SERIES' | 'PARTIAL_OVERLAP' | 'ZERO_DENOMINATOR'

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const days = parseWindowDays(new URL(request.url).searchParams.get('window'))
    if (days === null) return failure('invalid_input')

    const db = await getDb()
    const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ day: string | null; metric: string | null; val: string | null }>(
        `SELECT to_char(d.day, 'YYYY-MM-DD') AS day, d.metric, d.value::text AS val
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2::uuid AND m.status = 'ACTIVE'
           LEFT JOIN analytics_daily d ON d.tenant_id = t.id
             AND d.metric IN ('VISITORS', 'INQUIRIES', 'VALID_INQUIRIES')
             AND d.dimension = 'TOTAL'
             AND d.day >= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - $3::int
             AND d.day < (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
          WHERE t.id = $1::uuid AND t.status = 'ACTIVE'
          ORDER BY d.day ASC, d.metric ASC`,
        [session.tenantId, session.userId, days],
      ),
    )

    if (!rows.length) return failure('forbidden')

    const perDay = new Map<string, { visitors?: number; inquiries?: number; validInquiries?: number }>()
    for (const row of rows) {
      if (!row.day || !row.metric || row.val === null) continue
      const parsed = Number.parseInt(row.val, 10)
      const num = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
      const entry = perDay.get(row.day) ?? {}
      if (row.metric === 'VISITORS') entry.visitors = num
      else if (row.metric === 'INQUIRIES') entry.inquiries = num
      else if (row.metric === 'VALID_INQUIRIES') entry.validInquiries = num
      perDay.set(row.day, entry)
    }

    const visitorDays: string[] = []
    const inquiryDays: string[] = []
    const pairedDays: string[] = []
    let recordedVisitorsSum = 0
    let recordedInquiriesSum = 0
    let recordedValidInquiriesSum = 0
    let hasAnyValidInquiryRow = false

    for (const [day, entry] of perDay.entries()) {
      if (entry.visitors !== undefined) {
        visitorDays.push(day)
        recordedVisitorsSum += entry.visitors
      }
      if (entry.inquiries !== undefined) {
        inquiryDays.push(day)
        recordedInquiriesSum += entry.inquiries
      }
      if (entry.validInquiries !== undefined) {
        hasAnyValidInquiryRow = true
        recordedValidInquiriesSum += entry.validInquiries
      }
      if (entry.visitors !== undefined && entry.inquiries !== undefined) {
        pairedDays.push(day)
      }
    }

    let seriesStatus: ConversionSeriesStatus
    let conversionRateBps: number | null = null
    let rate: number | null = null

    if (visitorDays.length === 0 || inquiryDays.length === 0) {
      seriesStatus = 'INCOMPLETE_SERIES'
    } else if (pairedDays.length !== visitorDays.length || pairedDays.length !== inquiryDays.length) {
      seriesStatus = 'PARTIAL_OVERLAP'
    } else if (recordedVisitorsSum === 0) {
      seriesStatus = 'ZERO_DENOMINATOR'
    } else {
      seriesStatus = 'COMPLETE'
      conversionRateBps = Math.round((recordedInquiriesSum * 10000) / recordedVisitorsSum)
      rate = conversionRateBps / 100
    }

    return Response.json(
      {
        windowDays: days,
        seriesStatus,
        visitorDaysCount: visitorDays.length,
        inquiryDaysCount: inquiryDays.length,
        pairedDaysCount: pairedDays.length,
        visitors: visitorDays.length > 0 ? recordedVisitorsSum : null,
        inquiries: inquiryDays.length > 0 ? recordedInquiriesSum : null,
        validInquiries: hasAnyValidInquiryRow ? recordedValidInquiriesSum : null,
        conversionRateBps,
        rate,
        value: rate,
      },
      { headers },
    )
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
