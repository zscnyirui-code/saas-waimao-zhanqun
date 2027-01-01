import { AppError, type SiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { componentSchema, type INQUIRY_FIELDS, InquiryForm } from '@platform/sitespec'
import type { AdminSession } from './session'

const pageSize = 20
const byteLimit = 131072
const maxNodes = 250
const maxDepth = 16

type Form = { blockId: string; extraFields: (typeof INQUIRY_FIELDS)[number][] }
type Scan = { scanState: 'CHECKED' | 'NO_DRAFT' | 'INVALID_DRAFT' | 'OVER_BUDGET'; forms: Form[] }
const unchecked = (scanState: Exclude<Scan['scanState'], 'CHECKED'>): Scan => ({ scanState, forms: [] })
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

// 仅盘点当前草稿语言的 content 与注册插槽，不解析任意道具里的表单外形，也不作整页质检。
function scan(draft: unknown): Scan {
  if (!record(draft) || !Object.hasOwn(draft, 'content') || !Array.isArray(draft.content)) return unchecked('INVALID_DRAFT')
  const forms: Form[] = []
  type Frame = { nodes: unknown[]; index: number; depth: number }
  const stack: Frame[] = [{ nodes: draft.content, index: 0, depth: 0 }]
  let visited = 0
  while (stack.length) {
    const frame = stack[stack.length - 1]
    if (!frame || frame.index >= frame.nodes.length) {
      stack.pop()
      continue
    }
    if (++visited > maxNodes || frame.depth > maxDepth) return unchecked('OVER_BUDGET')
    const node = componentSchema.safeParse(frame.nodes[frame.index++])
    if (!node.success) return unchecked('INVALID_DRAFT')
    const { type, props } = node.data
    const def = FULL_BLOCK_REGISTRY.get(type)
    if (!def) return unchecked('INVALID_DRAFT')
    if (type === InquiryForm.type) {
      const { id, _v, _variant, _style, _devices, _place, _motion, ...config } = props
      const parsed = InquiryForm.props.safeParse(config)
      if (!parsed.success) return unchecked('INVALID_DRAFT')
      forms.push({ blockId: id, extraFields: parsed.data.extraFields })
    }
    // 栈反序压入各插槽，遍历顺序仍是文档顺序；不把整个子树复制到栈中。
    for (const slot of (def.slots ?? []).toReversed()) {
      const children = props[slot]
      if (!Object.hasOwn(props, slot) || !Array.isArray(children)) return unchecked('INVALID_DRAFT')
      if (children.length) stack.push({ nodes: children, index: 0, depth: frame.depth + 1 })
    }
  }
  return { scanState: 'CHECKED', forms }
}

type Row = { site_found: boolean; enabled: boolean; has_more: boolean; designer: unknown; site_revision: string | null } & (
  | { page_id: null }
  | { page_id: string; draft_version: number; has_locale: boolean; too_large: boolean; draft: unknown }
)

// 先只取 21 个 ID 判定是否还有一页；只读前 20 页的选定语言，超字节上限的 JSON 不出库。
const query = `
  WITH site_access AS MATERIALIZED (
    SELECT m.tenant_id, s.id AS site_id, coalesce($4::text = ANY(s.locales), false) AS enabled,
           s.settings -> 'inquiryFormDesigner' AS designer, to_char(s.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS site_revision
    FROM membership m JOIN tenant t ON t.id = m.tenant_id
    LEFT JOIN site s ON s.tenant_id = m.tenant_id AND s.id = $3
    WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE'
      AND t.status IN ('ONBOARDING','ACTIVE') AND app_member_can(m.tenant_id,'page.edit','read')
  ), keys AS MATERIALIZED (
    SELECT p.id FROM site_access a JOIN page p ON a.enabled AND p.tenant_id = a.tenant_id AND p.site_id = a.site_id
    WHERE $5::uuid IS NULL OR p.id > $5 ORDER BY p.id LIMIT $6
  ), selected AS (SELECT id FROM keys ORDER BY id LIMIT $7)
  SELECT a.site_id IS NOT NULL AS site_found, a.enabled, a.designer, a.site_revision, EXISTS(SELECT 1 FROM keys OFFSET $7) AS has_more,
         p.id AS page_id, p.draft_version, d.doc IS NOT NULL AS has_locale, b.size > $8 AS too_large,
         CASE WHEN b.size <= $8 THEN d.doc END AS draft
  FROM site_access a LEFT JOIN selected k ON true
  LEFT JOIN page p ON p.tenant_id = a.tenant_id AND p.site_id = a.site_id AND p.id = k.id
  CROSS JOIN LATERAL (SELECT p.draft_data -> 'locales' -> $4 AS doc) d
  CROSS JOIN LATERAL (SELECT octet_length(convert_to(d.doc::text, 'UTF8')) AS size) b
  ORDER BY p.id`

export function readInquiryFieldInventory(db: Db, session: AdminSession, siteId: string, locale: SiteLocale, after: string | null) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<Row>(query, [session.tenantId, session.userId, siteId, locale, after, pageSize + 1, pageSize, byteLimit])
    const first = rows[0]
    if (!first) throw new AppError('forbidden', '不能读取站点草稿')
    if (!first.site_found) throw new AppError('not_found', '站点不存在')
    if (!first.enabled) throw new AppError('invalid_input', '站点未启用此语言')
    const pages = rows.flatMap((r) => {
      if (r.page_id === null) return []
      const result = !r.has_locale ? unchecked('NO_DRAFT') : r.too_large ? unchecked('OVER_BUDGET') : scan(r.draft)
      return [{ pageId: r.page_id, draftVersion: r.draft_version, ...result }]
    })
    // The form designer reads its saved configuration from the same response; unconfigured sites add nothing.
    const saved = Array.isArray(first.designer) ? { fields: first.designer, updatedAt: first.site_revision } : {}
    return { pages, nextCursor: first.has_more ? (pages.at(-1)?.pageId ?? null) : null, ...saved }
  })
}
