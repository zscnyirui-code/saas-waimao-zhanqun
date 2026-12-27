// SITE-BUYER-QUOTE-RESPOND-REAL (E1-06, E1-09): the buyer records the first view and accepts a quote.
// Runs as app_public with the transaction-local app.buyer_token: the 0610 buyer_respond policy and
// quote guard decide which quote can change and stamp the times. An expired, withdrawn or foreign
// link matches no row, so all of them answer not_found.
import { AppError, toAppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertUuidInput, toIsoTimestamp } from './helpers.ts'
import { assertQuoteRouteInTx, checkBuyerToken, normalizeOptionalHostname, type PublicQuoteReadTarget } from './public-quote-read.ts'

interface BuyerQuoteRow {
  readonly id: string
  readonly number: string
  readonly revision: number
  readonly status: 'SENT' | 'VIEWED' | 'ACCEPTED'
  readonly first_viewed_at: Date | string | null
  readonly accepted_at: Date | string | null
}

const COLUMNS = 'id, number, revision, status, first_viewed_at, accepted_at'

async function withBuyerQuote<T>(
  db: Db,
  target: PublicQuoteReadTarget,
  buyerToken: string,
  fn: (tx: Tx, tenantId: string, quote: BuyerQuoteRow) => Promise<T>,
): Promise<T> {
  if (db.roles.length !== 1 || db.roles[0] !== 'app_public') {
    throw new AppError('forbidden', 'Edge entry required')
  }
  const tenantId = assertUuidInput(target.tenantId, 'tenantId')
  const siteId = target.siteId ? assertUuidInput(target.siteId, 'siteId') : null
  const hostname = normalizeOptionalHostname(target.hostname)
  const token = checkBuyerToken(buyerToken)
  try {
    return await db.asPublic({ tenantId }, async (tx) => {
      await tx.query("SELECT set_config('app.buyer_token', $1, true)", [token])
      await assertQuoteRouteInTx(tx, { tenantId, siteId, hostname })
      // Row lock: a second simultaneous request waits and then sees what the first one stored.
      const res = await tx.query<BuyerQuoteRow>(`SELECT ${COLUMNS} FROM public.quote WHERE tenant_id = $1::uuid FOR UPDATE`, [tenantId])
      const quote = res.rows[0]
      if (!quote || res.rows.length !== 1) {
        throw new AppError('not_found', 'Quote not found')
      }
      return fn(tx, tenantId, quote)
    })
  } catch (err) {
    throw toAppError(err)
  }
}

async function setStatus(tx: Tx, tenantId: string, quoteId: string, status: 'VIEWED' | 'ACCEPTED'): Promise<BuyerQuoteRow> {
  const res = await tx.query<BuyerQuoteRow>(`UPDATE public.quote SET status = $3 WHERE tenant_id = $1::uuid AND id = $2::uuid RETURNING ${COLUMNS}`, [
    tenantId,
    quoteId,
    status,
  ])
  const row = res.rows[0]
  if (!row) throw new AppError('not_found', 'Quote not found')
  return row
}

export async function recordPublicQuoteViewInDb(db: Db, target: PublicQuoteReadTarget, buyerToken: string) {
  return withBuyerQuote(db, target, buyerToken, async (tx, tenantId, quote) => {
    const row = quote.status === 'SENT' ? await setStatus(tx, tenantId, quote.id, 'VIEWED') : quote
    return { status: row.status, firstViewedAtIso: toIsoTimestamp(row.first_viewed_at) }
  })
}

export async function acceptPublicQuoteInDb(
  db: Db,
  target: PublicQuoteReadTarget,
  buyerToken: string,
  input: { readonly acceptedByName: string; readonly revision: number },
) {
  return withBuyerQuote(db, target, buyerToken, async (tx, tenantId, quote) => {
    if (Number(quote.revision) !== input.revision) {
      throw new AppError('conflict', 'This quote has been replaced by a newer version')
    }
    const alreadyAccepted = quote.status === 'ACCEPTED'
    let row = quote
    if (!alreadyAccepted) {
      row = await setStatus(tx, tenantId, quote.id, 'ACCEPTED')
      // quote has no column for the buyer's name; it is kept as one buyer note on the quote.
      await tx.query('INSERT INTO public.quote_comment (tenant_id, quote_id, body) VALUES ($1::uuid, $2::uuid, $3)', [
        tenantId,
        quote.id,
        `Quote v${input.revision} accepted by: ${input.acceptedByName}`,
      ])
    }
    return {
      status: 'ACCEPTED' as const,
      quoteNumber: row.number,
      revision: Number(row.revision),
      acceptedAtIso: toIsoTimestamp(row.accepted_at),
      alreadyAccepted,
    }
  })
}

export interface PublicQuoteMessage {
  readonly body: string
  readonly createdAtIso: string
}

interface MessageRow {
  readonly body: string
  readonly created_at: Date | string
}

const toMessage = (row: MessageRow): PublicQuoteMessage => ({ body: row.body, createdAtIso: toIsoTimestamp(row.created_at) ?? '' })

/** E1-06: the messages of the quote this link shows (RLS 1419 limits them to it). */
export async function listPublicQuoteMessagesInDb(db: Db, target: PublicQuoteReadTarget, buyerToken: string) {
  return withBuyerQuote(db, target, buyerToken, async (tx, tenantId, quote) => {
    const res = await tx.query<MessageRow>(
      // The acceptance note is written in the accepting transaction, so it carries the quote's accepted_at: not a message
      `SELECT m.body, m.created_at FROM public.quote_comment m JOIN public.quote q ON q.tenant_id = m.tenant_id AND q.id = m.quote_id
        WHERE m.tenant_id = $1::uuid AND m.quote_id = $2::uuid AND m.created_at IS DISTINCT FROM q.accepted_at
        ORDER BY m.created_at, m.id LIMIT 200`,
      [tenantId, quote.id],
    )
    return { messages: res.rows.map(toMessage) }
  })
}

export async function postPublicQuoteMessageInDb(db: Db, target: PublicQuoteReadTarget, buyerToken: string, body: string) {
  return withBuyerQuote(db, target, buyerToken, async (tx, tenantId, quote) => {
    const res = await tx.query<MessageRow>(
      `INSERT INTO public.quote_comment (tenant_id, quote_id, body) VALUES ($1::uuid, $2::uuid, $3) RETURNING body, created_at`,
      [tenantId, quote.id, body],
    )
    const row = res.rows[0]
    if (!row) throw new AppError('not_found', 'Quote not found')
    return toMessage(row)
  })
}
