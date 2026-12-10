'use server'
// 报价页面的服务端动作：租户与用户只取会话；入参交给 server/quotes.ts 校验（金额在这里按币种换算成最小货币单位）。
import { AppError, type ErrorCode } from '@platform/core'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { parseMoney } from '@/app/customers/shared'
import { getDb } from '@/server/db'
import {
  addQuoteLine,
  convertQuoteToOrder,
  createQuote,
  deleteDraftQuote,
  quoteCurrency,
  removeQuoteLine,
  reviseQuote,
  rotateQuoteLink,
  sendQuote,
  updateOrderStatus,
  updateQuote,
  updateQuoteLine,
} from '@/server/quotes'
import { requireSession } from '@/server/session'

export type QuoteFormState = { ok?: boolean; error?: ErrorCode | 'unknown'; detail?: string; at?: number; token?: string | null; number?: string }

const str = (fd: FormData, k: string): string => {
  const v = fd.get(k)
  return typeof v === 'string' ? v.trim() : ''
}
const opt = (fd: FormData, k: string): string | null => str(fd, k) || null

function fail(e: unknown): QuoteFormState {
  if (e instanceof AppError) return { error: e.code, at: Date.now() }
  console.error('[quotes] action failed:', e instanceof Error ? e.message : e)
  return { error: 'unknown', at: Date.now() }
}

async function run(id: string, fn: () => Promise<unknown>): Promise<QuoteFormState> {
  try {
    await fn()
  } catch (e) {
    return fail(e)
  }
  revalidatePath('/quotes')
  revalidatePath(`/quotes/${id}`)
  return { ok: true, at: Date.now() }
}

/** 有效期：日期输入框给 YYYY-MM-DD，按当天 UTC 23:59:59 截止 */
function validUntilOf(v: string | null): string | null {
  if (!v) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new AppError('invalid_input', 'validUntil must be YYYY-MM-DD')
  return `${v}T23:59:59.000Z`
}

function priceOf(fd: FormData, currency: string): number | null {
  const raw = str(fd, 'unitPrice')
  if (raw === '') return null
  const m = parseMoney(raw, currency)
  if (m === null) throw new AppError('invalid_input', 'unit price is not valid for this currency')
  return m
}

export async function createQuoteAction(_prev: QuoteFormState, fd: FormData): Promise<QuoteFormState> {
  const session = await requireSession()
  let id: string
  try {
    id = await createQuote(await getDb(), session, {
      kind: str(fd, 'kind'),
      currency: str(fd, 'currency').toUpperCase(),
      inquiryId: opt(fd, 'inquiryId'),
      validUntil: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    })
  } catch (e) {
    return fail(e)
  }
  revalidatePath('/quotes')
  redirect(`/quotes/${id}`)
}

export async function saveQuoteAction(_prev: QuoteFormState, fd: FormData): Promise<QuoteFormState> {
  const session = await requireSession()
  const id = str(fd, 'id')
  return run(id, async () => {
    const patch: Record<string, unknown> = {
      incoterm: opt(fd, 'incoterm'),
      incotermPlace: opt(fd, 'incotermPlace'),
      paymentTerms: opt(fd, 'paymentTerms'),
      leadTime: opt(fd, 'leadTime'),
      validUntil: validUntilOf(opt(fd, 'validUntil')),
      packaging: opt(fd, 'packaging'),
      containerLoading: opt(fd, 'containerLoading'),
      notes: opt(fd, 'notes'),
      terms: opt(fd, 'terms'),
      locale: opt(fd, 'locale') ?? undefined,
    }
    if (fd.has('currency')) patch.currency = str(fd, 'currency').toUpperCase()
    if (fd.has('payoutAccountId')) patch.payoutAccountId = opt(fd, 'payoutAccountId')
    await updateQuote(await getDb(), session, id, patch)
  })
}

export async function addLineAction(_prev: QuoteFormState, fd: FormData): Promise<QuoteFormState> {
  const session = await requireSession()
  const id = str(fd, 'quoteId')
  return run(id, async () =>
    addQuoteLine(await getDb(), session, id, {
      kind: str(fd, 'kind') || 'ITEM',
      productId: opt(fd, 'productId'),
      description: str(fd, 'description'),
      quantity: str(fd, 'quantity'),
      unit: opt(fd, 'unit'),
      unitPriceMinor: priceOf(fd, await quoteCurrency(await getDb(), session, { quoteId: id })),
    }),
  )
}

export async function updateLineAction(_prev: QuoteFormState, fd: FormData): Promise<QuoteFormState> {
  const session = await requireSession()
  const id = str(fd, 'quoteId')
  return run(id, async () =>
    updateQuoteLine(await getDb(), session, str(fd, 'lineId'), {
      kind: str(fd, 'kind') || 'ITEM',
      productId: opt(fd, 'productId'),
      description: str(fd, 'description'),
      quantity: str(fd, 'quantity'),
      unit: opt(fd, 'unit'),
      unitPriceMinor: priceOf(fd, await quoteCurrency(await getDb(), session, { lineId: str(fd, 'lineId') })),
    }),
  )
}

export async function removeLineAction(fd: FormData): Promise<void> {
  const session = await requireSession()
  const id = str(fd, 'quoteId')
  await run(id, async () => removeQuoteLine(await getDb(), session, str(fd, 'lineId')))
}

export async function sendQuoteAction(_prev: QuoteFormState, fd: FormData): Promise<QuoteFormState> {
  const session = await requireSession()
  const id = str(fd, 'id')
  try {
    const r = await sendQuote(await getDb(), session, id)
    revalidatePath('/quotes')
    revalidatePath(`/quotes/${id}`)
    return { ok: true, at: Date.now(), token: r.token, number: r.number }
  } catch (e) {
    return fail(e)
  }
}

export async function rotateLinkAction(_prev: QuoteFormState, fd: FormData): Promise<QuoteFormState> {
  const session = await requireSession()
  const id = str(fd, 'id')
  try {
    const token = await rotateQuoteLink(await getDb(), session, id)
    return { ok: true, at: Date.now(), token }
  } catch (e) {
    return fail(e)
  }
}

export async function reviseQuoteAction(_prev: QuoteFormState, fd: FormData): Promise<QuoteFormState> {
  const session = await requireSession()
  let newId: string
  try {
    newId = await reviseQuote(await getDb(), session, str(fd, 'id'))
  } catch (e) {
    return fail(e)
  }
  revalidatePath('/quotes')
  redirect(`/quotes/${newId}`)
}

export async function deleteDraftAction(_prev: QuoteFormState, fd: FormData): Promise<QuoteFormState> {
  const session = await requireSession()
  try {
    await deleteDraftQuote(await getDb(), session, str(fd, 'id'))
  } catch (e) {
    return fail(e)
  }
  revalidatePath('/quotes')
  redirect('/quotes')
}

export async function convertOrderAction(_prev: QuoteFormState, fd: FormData): Promise<QuoteFormState> {
  const session = await requireSession()
  const id = str(fd, 'id')
  return run(id, async () => convertQuoteToOrder(await getDb(), session, id))
}

export async function orderStatusAction(_prev: QuoteFormState, fd: FormData): Promise<QuoteFormState> {
  const session = await requireSession()
  const id = str(fd, 'quoteId')
  return run(id, async () =>
    updateOrderStatus(await getDb(), session, str(fd, 'orderId'), {
      status: str(fd, 'status'),
      carrier: opt(fd, 'carrier'),
      trackingNumber: opt(fd, 'trackingNumber'),
      cancelReason: opt(fd, 'cancelReason'),
    }),
  )
}
