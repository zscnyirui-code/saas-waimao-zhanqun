import type { Db } from '@platform/db'
import type { AdminSession } from '@/server/session'

export type ConversionSeriesStatus = 'COMPLETE' | 'PARTIAL_COVERAGE' | 'INCOMPLETE_SERIES' | 'PARTIAL_OVERLAP' | 'ZERO_DENOMINATOR'
export type ConversionCoverage = 'observed' | 'complete'

// Owner-approved 2026-12-28 (B3): home summary and conversion-summary share this
// one algorithm and default. The rate is computed over the paired days (days with
// both VISITORS and INQUIRIES records) in the window; coverage is reported
// honestly via pairedDaysCount/windowDays and seriesStatus: COMPLETE only when
// every window day is paired, PARTIAL_COVERAGE when fewer days are paired.
// Missing day aggregates are not measured zeroes, and unpaired days
// (PARTIAL_OVERLAP) still refuse a rate. Explicit coverage='complete' keeps the
// strict whole-window contract: fewer paired days than the window yields
// PARTIAL_OVERLAP with a null rate.
export async function readConversionSummary(db: Db, session: AdminSession, days: 7 | 14 | 30, coverage: ConversionCoverage) {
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

  if (!rows.length) return null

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
  } else if (pairedDays.length !== visitorDays.length || pairedDays.length !== inquiryDays.length || (coverage === 'complete' && pairedDays.length !== days)) {
    seriesStatus = 'PARTIAL_OVERLAP'
  } else if (recordedVisitorsSum === 0) {
    seriesStatus = 'ZERO_DENOMINATOR'
  } else {
    seriesStatus = pairedDays.length === days ? 'COMPLETE' : 'PARTIAL_COVERAGE'
    conversionRateBps = Math.round((recordedInquiriesSum * 10000) / recordedVisitorsSum)
    rate = conversionRateBps / 100
  }

  return {
    coverage,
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
  }
}
