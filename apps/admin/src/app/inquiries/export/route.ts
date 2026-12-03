// D2-10 导出 CSV：表单 POST（同源、带会话），先核验再次验证的验证码，通过后按当前筛选导出并写审计。
import { AppError } from '@platform/core'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { verifyStepUp } from '@/server/auth'
import { getDb } from '@/server/db'
import { exportInquiriesCsv, type InquiryFilter } from '@/server/inquiries'
import { currentSession } from '@/server/session'
import { STEPUP_COOKIE } from '../shared'

export const dynamic = 'force-dynamic'

const FILTER_KEYS = ['status', 'assignee', 'country', 'quality', 'channel', 'q'] as const

export async function POST(req: Request): Promise<Response> {
  const session = await currentSession()
  if (!session) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 })
  // 只收本站表单：浏览器会带 Origin，跨站来的直接拒绝
  const origin = req.headers.get('origin')
  const sameSite = req.headers.get('sec-fetch-site')
  const sameOrigin = origin !== null ? origin === new URL(req.url).origin : sameSite === 'same-origin'
  if (!sameOrigin) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  const fd = await req.formData()
  const store = await cookies()
  const challengeId = store.get(STEPUP_COOKIE)?.value ?? ''
  const code = typeof fd.get('code') === 'string' ? (fd.get('code') as string) : ''
  const ok = await verifyStepUp(challengeId, code, session.userId).catch(() => false)
  store.delete({ name: STEPUP_COOKIE, path: '/inquiries' })
  if (!ok) return NextResponse.redirect(new URL('/inquiries?export=bad_code', req.url), 303)
  const filter: InquiryFilter = {}
  for (const k of FILTER_KEYS) {
    const v = fd.get(k)
    if (typeof v === 'string' && v !== '') filter[k] = v
  }
  try {
    const { csv } = await exportInquiriesCsv(await getDb(), session, filter, { reverified: true })
    const stamp = new Date().toISOString().slice(0, 10)
    // 开头加 BOM，Excel 打开中文不乱码
    return new Response(`﻿${csv}`, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="inquiries-${stamp}.csv"`,
        'cache-control': 'no-store',
      },
    })
  } catch (e) {
    const code = e instanceof AppError ? e.code : 'internal'
    return NextResponse.redirect(new URL(`/inquiries?export=${code}`, req.url), 303)
  }
}
