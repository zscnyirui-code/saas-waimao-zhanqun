// B2-14 导出事实 CSV：表单 POST（同源、带会话），按当前筛选导出并写审计。
import { AppError } from '@platform/core'
import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import { exportFactsCsv, type FactFilter } from '@/server/facts'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const FILTER_KEYS: [keyof FactFilter, string][] = [
  ['status', 'status'],
  ['subjectType', 'subject'],
  ['risk', 'risk'],
  ['q', 'q'],
]

export async function POST(req: Request): Promise<Response> {
  const session = await currentSession()
  if (!session) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 })
  // 只收本站表单：浏览器会带 Origin，跨站来的直接拒绝
  const origin = req.headers.get('origin')
  const sameSite = req.headers.get('sec-fetch-site')
  const sameOrigin = origin !== null ? origin === new URL(req.url).origin : sameSite === 'same-origin'
  if (!sameOrigin) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  const fd = await req.formData()
  const filter: FactFilter = {}
  for (const [k, name] of FILTER_KEYS) {
    const v = fd.get(name)
    if (typeof v === 'string' && v !== '') (filter as Record<string, string>)[k] = v
  }
  try {
    const csv = await exportFactsCsv(await getDb(), session, filter)
    const stamp = new Date().toISOString().slice(0, 10)
    // 开头加 BOM，Excel 打开中文不乱码
    return new Response(`﻿${csv}`, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="facts-${stamp}.csv"`,
        'cache-control': 'no-store',
      },
    })
  } catch (e) {
    const code = e instanceof AppError ? e.code : 'internal'
    return NextResponse.redirect(new URL(`/facts?export=${code}`, req.url), 303)
  }
}
