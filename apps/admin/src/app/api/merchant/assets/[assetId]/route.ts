// 直传页保存一张图片某一语言的描述。读取仍在 ./alt/[locale]。
import { OPEN_SITE_LOCALES } from '@platform/core'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { saveAssetAlt } from '@/server/merchant-assets'

export const dynamic = 'force-dynamic'

const body = z.object({ locale: z.enum(OPEN_SITE_LOCALES), alt: z.string().trim() })

export async function PATCH(request: Request, { params }: { params: Promise<{ assetId: string }> }): Promise<Response> {
  try {
    const input = await requireJsonMutationSession(request)
    if (input instanceof Response) return input
    const parsed = body.safeParse(input.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    await saveAssetAlt(await getDb(), input.session, (await params).assetId, parsed.data.locale, parsed.data.alt)
    return jsonOk({ alt: parsed.data.alt })
  } catch (error) {
    return mapRouteError(error)
  }
}
