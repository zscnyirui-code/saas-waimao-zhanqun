// 直传页保存一张图片某一语言的描述（页面发到 ./alt/[locale]，由 next.config 转到这里）。读取仍在 ./alt/[locale]。
import { OPEN_SITE_LOCALES } from '@platform/core'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { saveAssetAlt } from '@/server/merchant-assets'

export const dynamic = 'force-dynamic'

const body = z.object({ locale: z.enum(OPEN_SITE_LOCALES), alt: z.string().trim() })
// 语言放在请求头里：弹窗发出的请求体只有描述

export async function PUT(request: Request, { params }: { params: Promise<{ assetId: string }> }): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request)
    if (input instanceof Response) return input
    const parsed = body.safeParse({ ...(input.body as object), locale: request.headers.get('x-asset-alt-save') })
    if (!parsed.success) return jsonFailure('invalid_input')
    await saveAssetAlt(await getDb(), input.session, (await params).assetId, parsed.data.locale, parsed.data.alt)
    return jsonOk({ alt: parsed.data.alt })
  } catch (error) {
    return mapRouteError(error)
  }
}
