// D4-07：收一张名片照片，经 Google Cloud Vision DOCUMENT_TEXT_DETECTION 识别并返回可核对字段与会话签名凭证。图片不保存。
import { publicUrl } from '@platform/access-gate'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { CARD_IMAGE_MAX_BYTES, isCardImage, readCardLinesWithVision, signCardOcrProof } from '@/server/card-ocr'
import { cardWasRead, EMPTY_CARD, parseCard } from '@/server/card-ocr-parse'
import { canAddContact } from '@/server/card-ocr-save'
import { getDb } from '@/server/db'

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (request.headers.get('origin') !== publicUrl(request).origin) return jsonFailure('forbidden')
    // 先看声明的长度，超大的请求不读进内存（表单边界等开销给 64 KiB 余量）
    if (Number(request.headers.get('content-length') ?? 0) > CARD_IMAGE_MAX_BYTES + 65_536) return jsonFailure('invalid_input', 413)
    if (!(await canAddContact(await getDb(), session))) return jsonFailure('forbidden')
    const file = (await request.formData().catch(() => null))?.get('image')
    if (!(file instanceof File)) return jsonFailure('invalid_input')
    if (file.size > CARD_IMAGE_MAX_BYTES) return jsonFailure('invalid_input', 413)
    const image = Buffer.from(await file.arrayBuffer())
    if (!isCardImage(image)) return jsonFailure('invalid_input', 415)

    const ocr = await readCardLinesWithVision(image)
    if (!ocr.ok) {
      if (ocr.reason === 'unconfigured') {
        return jsonFailure('external_unavailable', 503, { reason: 'ocr_unconfigured', manualEntry: true })
      }
      if (ocr.reason === 'timeout') {
        return jsonFailure('external_unavailable', 504, { reason: 'ocr_timeout', manualEntry: true })
      }
      return jsonFailure('external_unavailable', 502, { reason: 'ocr_upstream_error', manualEntry: true })
    }

    const fields = parseCard(ocr.lines)
    if (!cardWasRead(fields)) {
      return jsonOk({ read: false, fields: EMPTY_CARD, ocrToken: null })
    }
    const proof = signCardOcrProof({ tenantId: session.tenantId, userId: session.userId })
    return jsonOk({ read: true, fields, ocrToken: proof })
  } catch (error) {
    return mapRouteError(error)
  }
}
