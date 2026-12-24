import { loadStatement, microsToAmount, statementMonth } from '@/server/agency-pg'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const cell = (v: string): string => `"${(/^[=+\-@]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`

export async function GET(request: Request): Promise<Response> {
  const session = await currentSession()
  if (!session) return Response.json({ code: 'unauthenticated' }, { status: 401 })
  const range = statementMonth(new URL(request.url).searchParams.get('month'))
  const rows = await loadStatement(await getDb(), session.userId, range)
  const csv = [
    'month,client,currency,usage_charges,share_percent,share_amount',
    ...rows.map((r) =>
      [range.month, cell(r.company), r.currency, microsToAmount(r.basis_micros), r.revenue_share_bps / 100, microsToAmount(r.share_micros)].join(','),
    ),
  ].join('\r\n')
  return new Response(`\uFEFF${csv}\r\n`, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="agency-statement-${range.month}.csv"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
