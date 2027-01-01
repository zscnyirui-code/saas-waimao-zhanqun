// I5-04, plan 5.3 (portability): what the workspace owner's export holds beside their own account records. One tenant only,
// every statement filtered by its id; columns are named one by one so that tokens, key hashes, payment and checkout links,
// bank accounts and visitor identifiers cannot slip in. Uploaded files are listed, their bytes are not included.
import type { getOpsDb } from '@/server/db'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>
type OpsTx = Parameters<Parameters<OpsDb['asPlatform']>[1]>[0]
type Row = Record<string, unknown>

const SECTIONS: Readonly<Record<string, readonly [columns: string, from: string, only?: string]>> = {
  company: ['slug, legal_name, display_name_zh, country, industry_pack, created_at', 'tenant'],
  companyProfile: [
    'business_models, target_markets, intro_zh, legal_names, short_names, registered_address, factory_address, trade_terms, contacts, story, field_visibility, updated_at',
    'company_profile',
  ],
  brand: ['logo_asset_id, design_tokens, tone, updated_at', 'brand'],
  certificates: [
    'id, scheme_code, cert_number, standard, issuer, applicable_models, holder_name, claim_scope, valid_from, valid_until, created_at',
    'certificate',
  ],
  productCategories: ['id, parent_id, name_zh, names, slug, sort_order', 'product_category'],
  products: ['id, category_id, sku, model_no, name_zh, slug, status, price_display, created_at, updated_at', 'product'],
  productVariants: ['id, product_id, model_no, sku, option_values, sort_order', 'product_variant'],
  facts: [
    'id, subject_type, subject_id, product_id, variant_id, certificate_id, attribute_key, value, unit, origin, status, source_quote, confirmed_at, valid_until, created_at, updated_at',
    'fact',
  ],
  assets: ['id, kind, origin, mime_type, size_bytes, sha256, width, height, alt_text, tags, rights_note, created_at', 'asset'],
  site: ['id, default_locale, locales, status, settings, created_at', 'site'],
  sitePages: ['id, route, page_type, status, draft_data, draft_version, updated_at', 'page'],
  siteDomains: ['hostname, is_primary, status, created_at', 'site_domain'],
  customerCompanies: ['id, name, email_domain, website, country, tags, source, created_at', 'company'],
  customers: ['id, company_id, name, email, phone, country, language, time_zone, job_title, tags, source, created_at', 'contact'],
  inquiries: [
    'id, channel, buyer_name, buyer_email, buyer_phone, buyer_company, buyer_country, buyer_website, shipping_address, preferred_call_time, language, subject, message, status, contact_id, received_at, first_replied_at, consent, tags, is_test',
    'inquiry',
  ],
  inquiryItems: ['id, inquiry_id, product_id, product_name, quantity, unit, note, position', 'inquiry_item'],
  conversations: ['id, channel, contact_id, status, language, last_message_at, created_at', 'conversation'],
  messages: ['id, conversation_id, sender_type, channel, body, sent_at, created_at', 'message'],
  mailSent: [
    "'outbound' AS direction, inquiry_id, subject, body_text AS text, status, coalesce(sent_at, created_at) AS time",
    'outbound_message',
    "kind = 'REPLY'",
  ],
  mailReceived: ["'inbound' AS direction, inquiry_id, subject, body_text AS text, received_at AS time", 'inbound_message'],
  quotes: [
    'id, kind, number, revision, status, inquiry_id, contact_id, locale, currency, total_minor, incoterm, incoterm_place, payment_terms, lead_time, valid_until, packaging, notes, terms, sent_at, accepted_at, created_at',
    'quote',
  ],
  quoteLines: ['id, quote_id, position, kind, product_id, description, quantity, unit, unit_price_minor, amount_minor', 'quote_line'],
  paymentRequests: [
    'id, quote_id, milestone_seq, milestone_kind, label, method, provider, currency, amount_minor, status, note, transfer_reference, paid_at, created_at',
    'payment_request',
  ],
  refunds: ['id, payment_request_id, provider, currency, amount_minor, reason, status, succeeded_at', 'refund'],
}

const select = ([columns, from, only]: (typeof SECTIONS)[string]) =>
  `SELECT ${columns} FROM ${from} WHERE ${from === 'tenant' ? 'id' : 'tenant_id'} = $1::uuid${only ? ` AND ${only}` : ''}`

/** The file is held whole in memory and stored in one column (80,000,000 characters); CSV and indented JSON come out larger than the records */
export const WORKSPACE_MAX_CHARS = 25_000_000
export const EXPORT_MAX_CHARS = 80_000_000
export const EXPORT_TOO_LARGE = 'workspace export too large'

/** Measured in the database, before anything is read into memory */
export async function workspaceTooLarge(tx: OpsTx, tenantId: string): Promise<boolean> {
  let chars = 0
  for (const section of Object.values(SECTIONS)) {
    const { rows } = await tx.query<{ n: string }>(`SELECT coalesce(sum(length(row_to_json(r)::text)), 0)::text AS n FROM (${select(section)}) r`, [tenantId])
    chars += Number(rows[0]?.n ?? 0)
    if (chars > WORKSPACE_MAX_CHARS) return true
  }
  return false
}

export async function readWorkspaceData(tx: OpsTx, tenantId: string): Promise<Record<string, Row[]>> {
  const data: Record<string, Row[]> = {}
  for (const [name, section] of Object.entries(SECTIONS)) data[name] = (await tx.query<Row>(select(section), [tenantId])).rows
  return data
}

function cell(value: unknown): string {
  const raw =
    value === null || value === undefined ? '' : value instanceof Date ? value.toISOString() : typeof value === 'object' ? JSON.stringify(value) : String(value)
  const safe = typeof value === 'string' && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

/** One table for everything: a line per field of every record */
export function toCsvBundle(about: Row, data: Readonly<Record<string, readonly Row[]>>): string {
  const lines = ['section,record,field,value']
  for (const [section, rows] of Object.entries({ about: [about], ...data })) {
    rows.forEach((row, index) => {
      for (const [field, value] of Object.entries(row)) lines.push([section, index + 1, field, value].map(cell).join(','))
    })
  }
  return lines.join('\r\n')
}
