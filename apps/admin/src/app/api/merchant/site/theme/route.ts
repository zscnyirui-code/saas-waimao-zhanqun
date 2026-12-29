import { publicUrl } from '@platform/access-gate'
import { AppError } from '@platform/core'
import { NextResponse } from 'next/server'
import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { BrandFailure } from '@/server/brand-store'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'
import { saveSiteStyle, siteStyleSchema } from '@/server/site-style'
import { loadTemplateSnapshot } from '@/server/site-template-switch'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk(await loadTemplateSnapshot(await getDb(), session))
  } catch (error) {
    return mapRouteError(error)
  }
}

/** The /site/theme form: a plain multipart post that always lands back on the page with its outcome. */
export async function POST(request: Request): Promise<Response> {
  const url = publicUrl(request)
  if (request.headers.get('origin') !== url.origin) return NextResponse.json({ code: 'forbidden' }, { status: 403 })
  const session = await currentSession()
  if (!session) return NextResponse.redirect(new URL('/login', url.origin), 303)
  const back = (query: string) => NextResponse.redirect(new URL(`/site/theme?${query}`, url.origin), 303)
  try {
    const form = await request.formData()
    const parsed = siteStyleSchema.safeParse(Object.fromEntries(form))
    if (!parsed.success) return back('error=invalid_input')
    const file = form.get('logoFile')
    await saveSiteStyle(await getDb(), session, parsed.data, {
      file: file instanceof File && file.size > 0 ? new Uint8Array(await file.arrayBuffer()) : null,
      name: file instanceof File ? file.name : '',
      remove: form.get('removeLogo') === 'on',
    })
  } catch (error) {
    if (error instanceof BrandFailure && error.code === 'storage_full') return back(`error=storage_full&detail=${error.detail}`)
    if (error instanceof AppError || error instanceof BrandFailure) return back(`error=${error.code}`)
    console.error('[site-theme] save failed:', error instanceof Error ? error.message : error)
    return back('error=failed')
  }
  return back('saved=1')
}
