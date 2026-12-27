// E3-09: the buyer's own bank slip file. Size, type and hash come from the received bytes, never from the caller.
import { createHash, randomUUID } from 'node:crypto'
import type { Db } from '../../../packages/db/src/client.ts'
import { jsonResponse, readBoundedBytes } from './http.ts'

export const WIRE_SLIP_FILE_PATH = '/_api/payments/wire-slip/file'
export const MAX_SLIP_FILE_BYTES = 5 * 1024 * 1024
/** The file plus the form fields around it */
export const MAX_SLIP_FORM_BYTES = MAX_SLIP_FILE_BYTES + 16 * 1024

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The type the first bytes show: PDF, JPEG or PNG, else null */
function sniffSlipType(bytes: Uint8Array): 'application/pdf' | 'image/jpeg' | 'image/png' | null {
  const starts = (...head: number[]) => head.every((value, index) => bytes[index] === value)
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf'
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  return null
}

const refuse = (status: number, code: string) => jsonResponse(status, { code }, { noindex: true })

export async function handleWireSlipUpload(request: Request, edgeDb: Db, tenantId: string): Promise<Response> {
  const contentType = request.headers.get('content-type') ?? ''
  if (!contentType.toLowerCase().startsWith('multipart/form-data')) return refuse(415, 'invalid_input')
  if (Number(request.headers.get('content-length') ?? '0') > MAX_SLIP_FORM_BYTES) return refuse(413, 'slip_too_large')
  let form: FormData
  try {
    const body = await readBoundedBytes(request, MAX_SLIP_FORM_BYTES)
    form = await new Request('https://local.invalid/', { method: 'POST', headers: { 'content-type': contentType }, body }).formData()
  } catch (error) {
    return (error as { code?: unknown }).code === 'invalid_input' ? refuse(400, 'invalid_input') : refuse(413, 'slip_too_large')
  }
  const text = (name: string) => {
    const value = form.get(name)
    return typeof value === 'string' ? value.trim() : ''
  }
  const file = form.get('slip')
  const token = text('buyerToken')
  const requestId = text('paymentRequestId')
  const currency = text('currency').toUpperCase()
  const amount = text('amountMinor')
  const reference = text('payerReference')
  if (token.length < 20 || token.length > 256) return refuse(403, 'forbidden')
  if (!(file instanceof Blob) || !UUID_RE.test(requestId) || !/^[A-Z]{3}$/.test(currency) || !/^[1-9][0-9]{0,14}$/.test(amount) || reference.length > 140) {
    return refuse(400, 'invalid_input')
  }
  if (file.size > MAX_SLIP_FILE_BYTES) return refuse(413, 'slip_too_large')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const mimeType = sniffSlipType(bytes)
  if (!mimeType) return refuse(415, 'slip_type')

  const claimId = randomUUID()
  try {
    await edgeDb.asPublic({ tenantId }, async (tx) => {
      await tx.query("SELECT set_config('app.buyer_token', $1, true)", [token])
      await tx.query(
        `INSERT INTO public.bank_transfer_claim (id, tenant_id, payment_request_id, currency, amount_minor, payer_reference,
           slip_storage_key, slip_sha256, slip_mime_type, slip_size_bytes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          claimId,
          tenantId,
          requestId,
          currency,
          amount,
          reference || null,
          `db/${claimId}`,
          createHash('sha256').update(bytes).digest('hex'),
          mimeType,
          bytes.byteLength,
        ],
      )
      await tx.query(`INSERT INTO public.bank_transfer_slip_file (claim_id, tenant_id, payment_request_id, mime_type, content) VALUES ($1, $2, $3, $4, $5)`, [
        claimId,
        tenantId,
        requestId,
        mimeType,
        Buffer.from(bytes),
      ])
    })
  } catch (error) {
    const code = (error as { code?: unknown }).code ?? (error as { cause?: { code?: unknown } }).cause?.code
    // The same file is already waiting: the buyer's intent is stored.
    if (code === '23505') return jsonResponse(202, { accepted: true }, { noindex: true })
    if (code === 'E3003') return refuse(409, 'slip_limit')
    // Another workspace's or an unknown request, a paid one, or a wrong currency.
    if (code === '42501' || code === '23503' || code === 'P0001') return refuse(403, 'forbidden')
    throw error
  }
  return jsonResponse(202, { accepted: true }, { noindex: true })
}
