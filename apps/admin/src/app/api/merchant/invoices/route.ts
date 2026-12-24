// Invoice request from /wallet/usage-ledger: checks the form, then files it through the existing wallet invoice route.
import { z } from 'zod'
import { WALLET_CURRENCIES } from '@/app/api/wallet/_shared'
import { POST as requestInvoice } from '@/app/api/wallet/invoices/route'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'

export const dynamic = 'force-dynamic'

const bodySchema = z.strictObject({
  invoiceTitle: z.string().trim().min(2).max(200),
  taxId: z.string().trim().min(4).max(80),
  amountMinor: z.string().regex(/^[1-9]\d{0,15}$/),
  currency: z.enum(WALLET_CURRENCIES),
  recipientEmail: z.email().max(254),
})

export async function POST(request: Request): Promise<Response> {
  try {
    const headers = new Headers(request.headers)
    headers.delete('content-length')
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const parsed = bodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { invoiceTitle, taxId, amountMinor, currency, recipientEmail } = parsed.data
    const digits = amountMinor.padStart(3, '0')
    const amount = currency === 'VND' ? amountMinor : `${digits.slice(0, -2)}.${digits.slice(-2)}`
    const filed = await requestInvoice(
      new Request(request.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ invoiceTitle, taxId, amountRangeNote: `Amount: ${currency} ${amount}; send to: ${recipientEmail}` }),
      }),
    )
    if (!filed.ok) return filed
    const receipt = (await filed.json()) as { registrationNo: string; submittedAt: string }
    return jsonOk({ invoiceId: receipt.registrationNo, submittedAt: receipt.submittedAt }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
