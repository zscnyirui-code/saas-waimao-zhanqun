// A6-06 / D4-07: step-up verified download of the workspace's inquiries, contacts or product catalog.
// The rows are read as the signed-in member, so RLS decides what exists; the file is returned once and not stored.
import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { z } from 'zod'
import type { AdminSession } from '@/server/session'

export const dataExportSchema = z.strictObject({
  scope: z.enum(['CUSTOMERS_CONTACTS', 'INQUIRIES_LEADS', 'PRODUCTS_CATALOG']),
  format: z.enum(['CSV', 'JSON']),
  piiRedacted: z.boolean(),
})

export type DataExportInput = z.infer<typeof dataExportSchema>

const MAX_ROWS = 10_000

type Cell = string | null
type Row = Record<string, Cell>

interface Dataset {
  readonly columns: readonly string[]
  readonly sql: string
  /** How each personal column is written when masking is on. */
  readonly mask: Readonly<Record<string, (value: string) => Cell>>
}

const maskName = (v: string) => `${[...v][0] ?? ''}***`
const maskEmail = (v: string) => {
  const at = v.indexOf('@')
  return at > 0 ? `${v.slice(0, Math.min(2, at - 1))}***${v.slice(at)}` : '***'
}
const maskPhone = (v: string) => `***${v.slice(-2)}`
// free text may name people or quote their contacts, so a masked file leaves it out
const omit = () => null

const DATASETS: Readonly<Record<DataExportInput['scope'], Dataset>> = {
  INQUIRIES_LEADS: {
    columns: [
      'receivedAt',
      'channel',
      'status',
      'buyerName',
      'buyerCompany',
      'buyerCountry',
      'buyerEmail',
      'buyerPhone',
      'shippingAddress',
      'preferredCallTime',
      'message',
    ],
    // one row per inquiry, and one per website chat with its whole transcript as the message
    sql: `SELECT "receivedAt", channel, status, "buyerName", "buyerCompany", "buyerCountry", "buyerEmail", "buyerPhone", "shippingAddress",
                 "preferredCallTime", message
            FROM (
              SELECT received_at AS at, id, to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "receivedAt",
                     channel, status, buyer_name AS "buyerName", buyer_company AS "buyerCompany", buyer_country::text AS "buyerCountry",
                     buyer_email AS "buyerEmail", buyer_phone AS "buyerPhone", shipping_address AS "shippingAddress",
                     preferred_call_time AS "preferredCallTime", message
                FROM inquiry WHERE tenant_id = app_tenant_id() AND is_test = false
              UNION ALL
              SELECT c.created_at, c.id, to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                     c.channel, c.status, k.name, NULL, k.country::text, k.email, k.phone, NULL, NULL,
                     (SELECT string_agg(m.sender_type || ': ' || coalesce(m.body, ''), E'\\n' ORDER BY m.sent_at)
                        FROM message m WHERE m.tenant_id = c.tenant_id AND m.conversation_id = c.id)
                FROM conversation c
                LEFT JOIN contact k ON k.tenant_id = c.tenant_id AND k.id = c.contact_id
               WHERE c.tenant_id = app_tenant_id() AND c.channel = 'WEB_CHAT'
            ) x ORDER BY at DESC, id LIMIT $1`,
    mask: { buyerName: maskName, buyerEmail: maskEmail, buyerPhone: maskPhone, shippingAddress: omit, message: omit },
  },
  CUSTOMERS_CONTACTS: {
    columns: ['name', 'email', 'phone', 'country', 'language', 'source', 'createdAt'],
    sql: `SELECT name, email, phone, country::text AS country, language, source,
                 to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "createdAt"
            FROM contact WHERE tenant_id = app_tenant_id() ORDER BY created_at DESC, id LIMIT $1`,
    mask: { name: maskName, email: maskEmail, phone: maskPhone },
  },
  PRODUCTS_CATALOG: {
    columns: ['sku', 'nameZh', 'slug', 'status', 'createdAt', 'nameEn'],
    sql: `SELECT sku, name_zh AS "nameZh", slug, status, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "createdAt",
                 (SELECT c.title FROM product_copy c WHERE c.tenant_id = p.tenant_id AND c.product_id = p.id AND c.locale = 'en') AS "nameEn"
            FROM product p WHERE tenant_id = app_tenant_id() ORDER BY created_at DESC, id LIMIT $1`,
    mask: {},
  },
}

function csvCell(value: Cell): string {
  const raw = value ?? ''
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

export async function assertMayExport(db: Db, session: AdminSession): Promise<void> {
  const allowed = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'inquiry.export', 'write') AS allowed`)
    return res.rows[0]?.allowed === true
  })
  if (!allowed) throw new AppError('forbidden', 'insufficient permission to export data')
}

export async function exportDataset(db: Db, session: AdminSession, input: DataExportInput) {
  const dataset = DATASETS[input.scope]
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const res = await tx.query<Row>(dataset.sql, [MAX_ROWS + 1])
    // a cut-off file would look complete
    if (res.rows.length > MAX_ROWS) throw new AppError('conflict', 'too many rows for a direct download')
    const rows = res.rows.map((row) =>
      Object.fromEntries(
        dataset.columns.map((column) => {
          const value = row[column] ?? null
          const mask = input.piiRedacted ? dataset.mask[column] : undefined
          return [column, value !== null && mask ? mask(value) : value]
        }),
      ),
    )
    const id = randomUUID()
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (app_tenant_id(), 'USER', app_user_id(), 'data.exported', 'data_export', $1::uuid, $2::jsonb)`,
      [id, JSON.stringify({ ...input, recordCount: rows.length })],
    )
    const content =
      input.format === 'JSON'
        ? JSON.stringify(rows, null, 2)
        : [dataset.columns.join(','), ...rows.map((row) => dataset.columns.map((c) => csvCell(row[c] ?? null)).join(','))].join('\n')
    return { exportJob: { id, status: 'READY' as const, recordCount: rows.length }, content }
  })
}
