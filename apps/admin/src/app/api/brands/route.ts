import { publicUrl } from '@platform/access-gate'
import { NextResponse } from 'next/server'
import { getLocale } from 'next-intl/server'
import { publishBrandSite, unpublishBrandSite } from '@/server/brand-publish'
import { BrandFailure, saveBrand } from '@/server/brand-store'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  const url = publicUrl(request)
  const origin = request.headers.get('origin')
  if (origin && origin !== url.origin) return NextResponse.json({ code: 'forbidden' }, { status: 403 })
  const session = await currentSession()
  if (!session) return NextResponse.redirect(new URL('/login', url.origin), 303)

  const back = (query: string) => NextResponse.redirect(new URL(`/brands?${query}`, url.origin), 303)
  const form = await request.formData()
  const text = (key: string) => String(form.get(key) ?? '')
  const action = text('action')
  const uiLocale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  let done: 'saved' | 'published' | 'unpublished' = 'saved'

  try {
    const db = await getDb()
    if (action === 'save') {
      const file = form.get('logoFile')
      const brand = await saveBrand(db, session, {
        brandId: text('brandId') || null,
        brandName: text('brandName'),
        tone: text('tone'),
        siteSlug: text('siteSlug'),
        tagline: text('tagline'),
        accentColor: form.get('useColour') === 'on' ? text('accentColor') : '',
        logoAssetId: text('logoAssetId'),
        logoFile: file instanceof File && file.size > 0 ? new Uint8Array(await file.arrayBuffer()) : null,
        logoFileName: file instanceof File ? file.name : '',
      })
      // A live brand site follows its profile at once
      if (brand.publishedAt) {
        await publishBrandSite(db, session, brand.id, uiLocale)
        done = 'published'
      }
    } else if (action === 'publish') {
      await publishBrandSite(db, session, text('brandId'), uiLocale)
      done = 'published'
    } else if (action === 'unpublish') {
      await unpublishBrandSite(db, session, text('brandId'))
      done = 'unpublished'
    } else {
      return NextResponse.json({ code: 'unknown_brand_action' }, { status: 400 })
    }
  } catch (err) {
    if (!(err instanceof BrandFailure)) console.error('[brands] action failed:', err instanceof Error ? err.message : err)
    const detail = err instanceof BrandFailure && err.detail ? `&detail=${encodeURIComponent(err.detail)}` : ''
    return back(`error=${err instanceof BrandFailure ? err.code : 'publish_failed'}${detail}`)
  }
  return back(`done=${done}`)
}
