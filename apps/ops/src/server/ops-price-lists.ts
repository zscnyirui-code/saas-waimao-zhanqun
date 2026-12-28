// A5-03 / A5-04 / A5-11: operations staff draft a price list, enter supplier prices and publish it with an effective date.
// The database computes merchant prices from the markup, keeps published versions immutable and enforces the 30-day
// notice for increases (migration 0150). Every change is written to the audit log with the staff member.

import { PRICE_PUBLISH_ROLES } from '@platform/core'
import type { Tx } from '../../../../packages/db/src/client.ts'
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsApiStaff } from './ops-api-http'
import { appendOpsAudit, OPS_WRITE_ROLES, type OpsWriteContext, OpsWriteError, textField, uuidField } from './ops-finance-write'

const REASON = '运营台价目表维护'
// The wallet currencies besides the pricing currency (A5-05)
const RATE_CURRENCIES = new Set(['MYR', 'SGD', 'VND', 'CNY'])
// No KYB_CHECK: nothing charges a business verification and the public site says it is free
const FEE_TYPES = new Set(['X_POST', 'AGGREGATOR_POST', 'SMS', 'WHATSAPP_MESSAGE'])

interface ListRow {
  id: string
  version: number
  status: 'DRAFT' | 'PUBLISHED'
  markup_bps: number
  effective_from: Date | string
  published_at: Date | string | null
  publisher: string | null
  contains_increase: boolean
  change_note: string | null
  in_effect: boolean
}

interface ItemRow {
  id: string
  price_list_id: string
  kind: 'MODEL' | 'THIRD_PARTY'
  code: string
  model: string | null
  provider: string | null
  fee_type: string | null
  input_cost: string | null
  output_cost: string | null
  cached_cost: string | null
  input_price: string | null
  output_price: string | null
  cached_price: string | null
  unit_cost: string | null
  unit_price: string | null
}

export async function readPriceLists(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取价目表')
    if (auth instanceof Response) return auth
    if (auth.qaTenantIds) return opsJsonFailure('forbidden')
    const data = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取价目表' }, async (tx) => {
      const lists = await tx.query<ListRow>(
        `SELECT l.id::text AS id, l.version, l.status, l.markup_bps, l.effective_from, l.published_at, u.display_name AS publisher,
                l.contains_increase, l.change_note, coalesce(l.id = a5_price_list_in_effect(now()), false) AS in_effect
           FROM price_list l LEFT JOIN user_account u ON u.id = l.published_by
          WHERE l.id <> '5a4d0000-0000-4000-8000-000000000001'
          ORDER BY l.version DESC LIMIT 20`,
      )
      const items = await tx.query<ItemRow>(
        `SELECT id::text AS id, price_list_id::text AS price_list_id, kind, code, model, provider, fee_type,
                input_cost_per_mtok_micros::text AS input_cost, output_cost_per_mtok_micros::text AS output_cost,
                cached_cost_per_mtok_micros::text AS cached_cost, input_price_per_mtok_micros::text AS input_price,
                output_price_per_mtok_micros::text AS output_price, cached_price_per_mtok_micros::text AS cached_price,
                unit_cost_micros::text AS unit_cost, unit_price_micros::text AS unit_price
           FROM price_item WHERE price_list_id = ANY($1::uuid[]) ORDER BY kind, code`,
        [lists.rows.map((l) => l.id)],
      )
      const models = await tx.query<{ id: string; key: string; model: string; provider: string; data_region: string }>(
        'SELECT id::text AS id, key, model, provider, data_region FROM model_endpoint WHERE enabled ORDER BY key',
      )
      const rates = await tx.query<{ currency: string; date: string; rate: string; source: string }>(
        `SELECT DISTINCT ON (quote_currency) quote_currency AS currency, to_char(effective_date, 'YYYY-MM-DD') AS date,
                trim_scale(rate)::text AS rate, source
           FROM fx_rate WHERE effective_date <= current_date ORDER BY quote_currency, effective_date DESC`,
      )
      return { lists: lists.rows, items: items.rows, models: models.rows, rates: rates.rows }
    })
    const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null)
    return opsJsonOk({
      canWrite: OPS_WRITE_ROLES.has(auth.staff.staffRole),
      canPublish: mayPublish(auth.staff.staffRole),
      rates: data.rates,
      models: data.models.map((m) => ({ id: m.id, key: m.key, model: m.model, provider: m.provider, dataRegion: m.data_region })),
      lists: data.lists.map((l) => ({
        id: l.id,
        version: l.version,
        status: l.status,
        markupBps: l.markup_bps,
        effectiveFrom: l.status === 'PUBLISHED' ? iso(l.effective_from) : null,
        publishedAt: iso(l.published_at),
        publishedBy: l.publisher,
        containsIncrease: l.contains_increase,
        note: l.change_note,
        inEffect: l.in_effect,
        items: data.items
          .filter((i) => i.price_list_id === l.id)
          .map((i) => ({
            id: i.id,
            kind: i.kind,
            code: i.code,
            model: i.model,
            provider: i.provider,
            feeType: i.fee_type,
            inputCost: i.input_cost,
            outputCost: i.output_cost,
            cachedCost: i.cached_cost,
            inputPrice: i.input_price,
            outputPrice: i.output_price,
            cachedPrice: i.cached_price,
            unitCost: i.unit_cost,
            unitPrice: i.unit_price,
          })),
      })),
    })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}

/** A US dollar amount with up to 6 decimals, as micros */
function micros(value: unknown): string {
  const match = typeof value === 'string' ? /^(\d{1,6})(?:\.(\d{1,6}))?$/.exec(value.trim()) : null
  if (!match) throw new OpsWriteError('invalid_input', 'INVALID_PRICE')
  return (BigInt(match[1] as string) * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0'))).toString()
}

/** Copies the supplier prices of the version in force into a new draft, priced at the draft's markup */
async function copyInForce(tx: Tx, draftId: string): Promise<number> {
  const price = (column: string) => `(i.${column} * (10000 + l.markup_bps) + 9999) / 10000`
  // a business verification is free, so an old row for it is not carried over
  const copied = await tx.query(
    `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, model_endpoint_id, provider, model, data_region,
                             input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
                             input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros,
                             unit_cost_micros, unit_price_micros)
     SELECT l.id, l.markup_bps, i.kind, i.code, i.unit, i.fee_type, i.model_endpoint_id, i.provider, i.model, i.data_region,
            i.input_cost_per_mtok_micros, i.output_cost_per_mtok_micros, i.cached_cost_per_mtok_micros,
            ${price('input_cost_per_mtok_micros')}, ${price('output_cost_per_mtok_micros')}, ${price('cached_cost_per_mtok_micros')},
            i.unit_cost_micros, ${price('unit_cost_micros')}
       FROM price_list l JOIN price_item i ON i.price_list_id = a5_price_list_in_effect(now())
      WHERE l.id = $1::uuid AND i.code <> 'kyb_check' AND i.fee_type IS DISTINCT FROM 'KYB_CHECK'
     RETURNING id`,
    [draftId],
  )
  return copied.rows.length
}

const mayPublish = (role: string): boolean => (PRICE_PUBLISH_ROLES as readonly string[]).includes(role)

export async function writePriceList({ db, staff, body }: OpsWriteContext) {
  const action = body.action
  // R-046: drafting stays with the writer roles, publishing is the platform administrator's
  if (action === 'publish' && !mayPublish(staff.staffRole)) throw new OpsWriteError('forbidden')
  try {
    return await db.asPlatform({ staffId: staff.staffId, reason: REASON }, async (tx) => {
      const audit = (name: string, targetId: string, reason: string, metadata: Record<string, unknown>) =>
        appendOpsAudit(tx, {
          tenantId: null,
          staffId: staff.staffId,
          action: `billing.price_list_${name}`,
          targetType: 'price_list',
          targetId,
          reason,
          metadata,
        })

      if (action === 'create') {
        const markup = body.markupBps
        if (typeof markup !== 'number' || !Number.isInteger(markup) || markup < 2000 || markup > 5000) {
          throw new OpsWriteError('invalid_input', 'INVALID_MARKUP')
        }
        const note = textField(body.note)
        await tx.query("SELECT pg_advisory_xact_lock(hashtext('price-list-version'))")
        // 2147483647 is the private sandbox list (migration 1178)
        const created = await tx.query<{ id: string; version: number }>(
          `INSERT INTO price_list (version, markup_bps, effective_from, change_note)
           VALUES ((SELECT coalesce(max(version), 0) + 1 FROM price_list WHERE version < 2147483640), $1, now(), $2)
           RETURNING id::text AS id, version`,
          [markup, note],
        )
        const row = created.rows[0] as { id: string; version: number }
        // prices not re-entered would otherwise drop off at publishing
        const copied = body.copyFromInForce === true ? await copyInForce(tx, row.id) : 0
        await audit('created', row.id, note, { version: row.version, markupBps: markup, copiedItems: copied })
        return { status: 201, body: { id: row.id, version: row.version } }
      }

      // A5-21: one reference rate per day and currency; the table is append-only
      if (action === 'record_rate') {
        const currency = typeof body.currency === 'string' && RATE_CURRENCIES.has(body.currency) ? body.currency : null
        const date = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : null
        const rate = typeof body.rate === 'string' && /^\d{1,12}(\.\d{1,8})?$/.test(body.rate.trim()) ? body.rate.trim() : null
        if (!currency || !date || Number.isNaN(Date.parse(date))) throw new OpsWriteError('invalid_input')
        if (!rate || Number(rate) <= 0) throw new OpsWriteError('invalid_input', 'INVALID_RATE')
        const source = textField(body.source)
        const added = await tx.query<{ id: string }>(
          `INSERT INTO fx_rate (effective_date, quote_currency, rate, source) VALUES ($1::date, $2, $3::numeric, $4)
           ON CONFLICT (effective_date, quote_currency) DO NOTHING RETURNING id::text AS id`,
          [date, currency, rate, source],
        )
        const rateId = added.rows[0]?.id
        if (!rateId) throw new OpsWriteError('conflict', 'DUPLICATE_RATE')
        await appendOpsAudit(tx, {
          tenantId: null,
          staffId: staff.staffId,
          action: 'billing.fx_rate_recorded',
          targetType: 'fx_rate',
          targetId: rateId,
          reason: source,
          metadata: { currency, date, rate },
        })
        return { status: 201, body: { id: rateId } }
      }

      const listId = uuidField(body.priceListId)
      const list = (
        await tx.query<{ status: string; version: number; markup_bps: number }>(
          'SELECT status, version, markup_bps FROM price_list WHERE id = $1::uuid FOR UPDATE',
          [listId],
        )
      ).rows[0]
      if (!list) throw new OpsWriteError('not_found')
      if (list.status !== 'DRAFT') throw new OpsWriteError('conflict', 'ALREADY_PUBLISHED')

      if (action === 'add_item') {
        const code = typeof body.code === 'string' ? body.code.trim() : ''
        // kyb_check is the code a verification charge would be priced by
        if (!/^[a-z0-9][a-z0-9._:/-]{0,99}$/.test(code) || code === 'kyb_check') throw new OpsWriteError('invalid_input', 'INVALID_CODE')
        const price = (column: string) => `(${column} * (10000 + l.markup_bps) + 9999) / 10000`
        let added: { rows: { id: string }[] }
        if (body.kind === 'MODEL') {
          const costs = [micros(body.inputCost), micros(body.outputCost), body.cachedCost ? micros(body.cachedCost) : null]
          added = await tx.query<{ id: string }>(
            `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
                                     input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
                                     input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros)
             SELECT l.id, l.markup_bps, 'MODEL', $2, 'TOKEN', e.id, e.provider, e.model, e.data_region, $4::bigint, $5::bigint, $6::bigint,
                    ${price('$4::bigint')}, ${price('$5::bigint')}, ${price('$6::bigint')}
               FROM price_list l, model_endpoint e WHERE l.id = $1::uuid AND e.id = $3::uuid AND e.enabled
             RETURNING id::text AS id`,
            [listId, code, uuidField(body.endpointId), ...costs],
          )
          if (!added.rows[0]) throw new OpsWriteError('not_found', 'UNKNOWN_MODEL')
        } else if (body.kind === 'THIRD_PARTY' && typeof body.feeType === 'string' && FEE_TYPES.has(body.feeType)) {
          added = await tx.query<{ id: string }>(
            `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
             SELECT l.id, l.markup_bps, 'THIRD_PARTY', $2, 'COUNT', $3, $4::bigint, ${price('$4::bigint')}
               FROM price_list l WHERE l.id = $1::uuid
             RETURNING id::text AS id`,
            [listId, code, body.feeType, micros(body.unitCost)],
          )
        } else {
          throw new OpsWriteError('invalid_input')
        }
        const itemId = added.rows[0]?.id
        await audit('item_added', listId, REASON, { version: list.version, itemId, code, kind: body.kind })
        return { status: 201, body: { id: itemId } }
      }

      if (action === 'remove_item') {
        const removed = await tx.query<{ code: string }>('DELETE FROM price_item WHERE id = $1::uuid AND price_list_id = $2::uuid RETURNING code', [
          uuidField(body.itemId),
          listId,
        ])
        if (!removed.rows[0]) throw new OpsWriteError('not_found')
        await audit('item_removed', listId, REASON, { version: list.version, code: removed.rows[0].code })
        return { body: { removed: true } }
      }

      if (action === 'publish') {
        const reason = textField(body.reason)
        const from = typeof body.effectiveFrom === 'string' && body.effectiveFrom ? new Date(body.effectiveFrom) : null
        if (from && Number.isNaN(from.getTime())) throw new OpsWriteError('invalid_input')
        const items = await tx.query('SELECT 1 FROM price_item WHERE price_list_id = $1::uuid LIMIT 1', [listId])
        if (items.rows.length === 0) throw new OpsWriteError('conflict', 'NO_ITEMS')
        // Publishing cannot be undone, so the draft must still hold what the publisher was shown. The list row is locked above,
        // which also holds back add_item and remove_item
        if (body.listed !== undefined) {
          const held = await tx.query<{ line: string }>(
            `SELECT concat_ws('|', id::text, coalesce(input_price_per_mtok_micros::text, ''), coalesce(output_price_per_mtok_micros::text, ''),
                              coalesce(cached_price_per_mtok_micros::text, ''), coalesce(unit_price_micros::text, '')) AS line
               FROM price_item WHERE price_list_id = $1::uuid`,
            [listId],
          )
          const sorted = (lines: readonly unknown[]) => JSON.stringify(lines.map(String).sort())
          if (!Array.isArray(body.listed) || sorted(body.listed) !== sorted(held.rows.map((row) => row.line))) {
            throw new OpsWriteError('conflict', 'DRAFT_CHANGED')
          }
        }
        const done = await tx.query<{ effective_from: Date | string; contains_increase: boolean }>(
          `UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = coalesce($3::timestamptz, now())
            WHERE id = $1::uuid RETURNING effective_from, contains_increase`,
          [listId, staff.staffId, from?.toISOString() ?? null],
        )
        const effectiveFrom = new Date(done.rows[0]?.effective_from as string).toISOString()
        await audit('published', listId, reason, { version: list.version, effectiveFrom, containsIncrease: done.rows[0]?.contains_increase })
        return { body: { status: 'PUBLISHED', effectiveFrom } }
      }
      throw new OpsWriteError('invalid_input')
    })
  } catch (error) {
    const constraint = (error as { constraint?: string }).constraint
    if (constraint === 'price_list_increase_notice') throw new OpsWriteError('conflict', 'INCREASE_NEEDS_30_DAYS')
    if (constraint === 'price_list_not_retroactive') throw new OpsWriteError('conflict', 'EFFECTIVE_IN_PAST')
    if (constraint === 'price_item_price_list_id_code_key') throw new OpsWriteError('conflict', 'DUPLICATE_CODE')
    throw error
  }
}
