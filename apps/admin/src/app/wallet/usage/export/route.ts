// A5 用量明细导出 CSV：表单 POST（同源、带会话），按所选月份导出。
import { AppError } from '@platform/core'
import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'
import { exportUsageCsv } from '@/server/wallet'

export const dynamic = 'force-dynamic'

export async function POST(req: Request): Promise<Response> {
  const session = await currentSession()
  if (!session) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 })
  // 只收本站表单：浏览器会带 Origin，跨站来的直接拒绝
  const origin = req.headers.get('origin')
  const sameSite = req.headers.get('sec-fetch-site')
  const sameOrigin = origin !== null ? origin === new URL(req.url).origin : sameSite === 'same-origin'
  if (!sameOrigin) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  const fd = await req.formData()
  const m = fd.get('month')
  const month = typeof m === 'string' && m !== '' ? m : undefined
  try {
    const csv = await exportUsageCsv(await getDb(), session, { month })
    const label = month && /^\d{4}-\d{2}$/.test(month) ? month : new Date().toISOString().slice(0, 7)
    // 开头加 BOM，Excel 打开中文不乱码
    return new Response(`﻿${csv}`, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="usage-${label}.csv"`,
        'cache-control': 'no-store',
      },
    })
  } catch (e) {
    const code = e instanceof AppError ? e.code : 'internal'
    return NextResponse.redirect(new URL(`/wallet/usage?export=${code}`, req.url), 303)
  }
}
