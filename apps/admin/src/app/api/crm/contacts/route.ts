// D4：联系人名录（客户目录页与手机端联系人列表读这里，附带同租户活跃成员列表、当前负责人、商机阶段与跟进移交过滤）。
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { splitContactTags } from '@/server/contact-groups'
import { IMPORT_FAILURES_ACTION } from '@/server/contact-import-failures'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

function mapDealStageToDirectoryStage(stage: string | null): 'qualified' | 'proposal' | 'negotiation' | 'won' | 'archived' {
  switch (stage) {
    case 'QUOTED':
      return 'proposal'
    case 'NEGOTIATING':
      return 'negotiation'
    case 'WON':
      return 'won'
    case 'LOST':
      return 'archived'
    default:
      return 'qualified'
  }
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const query = new URL(request.url).searchParams
    const int = (key: string, fallback: number, max: number) => Math.min(Math.max(Math.trunc(Number(query.get(key))) || fallback, 1), max)
    const page = int('page', 1, 10_000)
    const pageSize = int('pageSize', 20, 100)
    const like = (key: string) =>
      query
        .get(key)
        ?.trim()
        .slice(0, 200)
        .replace(/[\\%_]/g, '\\$&') || null
    const rawHandoffFrom = query.get('handoffFrom')?.trim() || null
    const handoffFromFilter = rawHandoffFrom && isValidUuid(rawHandoffFrom) ? rawHandoffFrom : rawHandoffFrom ? '__invalid__' : null

    const exact = (key: string) => query.get(key)?.trim().slice(0, 40) || null
    const category = exact('category')
    const level = exact('level')
    const tagFilters = [category && `category:${category}`, level && `level:${level}`, exact('tag')].filter((tag): tag is string => Boolean(tag))

    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const me = (
        await tx.query<{ allowed: boolean; can_write: boolean; role: string; own_only: boolean }>(
          `SELECT app_member_can($1,'inquiry.view','read') AS allowed,
                  app_member_can($1,'inquiry.reply','write') AS can_write,
                  m.role,
                  (m.role='SALES' AND t.sales_sees_own_inquiries_only) AS own_only
           FROM membership m JOIN tenant t ON t.id=m.tenant_id WHERE t.id=$1 AND m.user_id=$2 AND m.status='ACTIVE'`,
          [session.tenantId, session.userId],
        )
      ).rows[0]
      if (!me?.allowed) return jsonFailure('forbidden')

      const membersRes = await tx.query<{ id: string; display_name: string; email: string | null; role: string }>(
        `SELECT u.id::text AS id,
                u.display_name,
                u.email,
                m.role
           FROM membership m
           JOIN user_account u ON u.id = m.user_id
          WHERE m.tenant_id = $1::uuid
            AND m.status = 'ACTIVE'
            AND m.role <> 'VIEWER'
          ORDER BY CASE m.role WHEN 'OWNER' THEN 0 WHEN 'ADMIN' THEN 1 ELSE 2 END, m.created_at ASC`,
        [session.tenantId],
      )
      const teamMembers = membersRes.rows.map((m) => ({
        id: m.id,
        displayName: m.display_name,
        email: m.email ?? '',
        role: m.role.toLowerCase(),
      }))

      if (handoffFromFilter === '__invalid__') {
        return jsonOk({
          items: [],
          page,
          pageSize,
          total: 0,
          actorRole: me.role.toLowerCase(),
          readOnly: !me.can_write || me.role === 'VIEWER',
          teamMembers,
          groups: { countries: [], categories: [], levels: [] },
        })
      }

      const { rows } = await tx.query<
        Record<string, unknown> & {
          total: number
          deal_stage: string | null
          next_follow_up_on: string | null
        }
      >(
        `SELECT c.id::text AS id,
                coalesce(nullif(btrim(co.name), ''), nullif(btrim(d_co.name), ''), inq_co.buyer_company, '—') AS company,
                coalesce(nullif(btrim(co.name), ''), nullif(btrim(d_co.name), ''), inq_co.buyer_company) AS "companyName",
                c.name AS "contactName",
                c.job_title AS "jobTitle",
                c.email,
                c.phone,
                c.country,
                c.tags,
                coalesce(c.data_source, c.source) AS source,
                coalesce(h.to_user_id, d.owner_user_id, inq_owner.assignee_id, c.created_by)::text AS "ownerId",
                coalesce(u_owner.display_name, '') AS "ownerName",
                h.from_user_id::text AS "handoffFrom",
                h.from_user_name AS "handoffFromName",
                coalesce(d.stage, CASE WHEN EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = c.tenant_id AND i.contact_id = c.id
                                                       AND i.status = 'WON' AND NOT i.is_test) THEN 'WON' END) AS deal_stage,
                to_char(d.next_follow_up_on, 'YYYY-MM-DD') AS next_follow_up_on,
                c.updated_at AS "updatedAtIso",
                EXISTS (SELECT 1 FROM ticket tk
                         WHERE tk.tenant_id = c.tenant_id AND tk.category = 'DATA_SUBJECT_REQUEST'
                           AND tk.status NOT IN ('RESOLVED', 'CLOSED')
                           AND tk.context->>'privacyContactId' = c.id::text
                           AND tk.context->>'action' = 'erase') AS "erasurePending",
                count(*) OVER ()::int AS total
           FROM contact c
           LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
           LEFT JOIN LATERAL (
             SELECT dm.user_id AS owner_user_id, dl.stage, dl.next_follow_up_on, dl.company_id
               FROM deal dl
               LEFT JOIN membership dm ON dm.tenant_id = dl.tenant_id AND dm.id = dl.owner_membership_id
              WHERE dl.tenant_id = c.tenant_id AND dl.contact_id = c.id
              ORDER BY dl.updated_at DESC, dl.id DESC
              LIMIT 1
           ) d ON true
           LEFT JOIN company d_co ON d_co.tenant_id = c.tenant_id AND d_co.id = d.company_id
           LEFT JOIN LATERAL (
             SELECT nullif(btrim(iq.buyer_company), '') AS buyer_company
               FROM inquiry iq
              WHERE iq.tenant_id = c.tenant_id
                AND nullif(btrim(iq.buyer_company), '') IS NOT NULL
                AND (
                  iq.contact_id = c.id
                  OR (c.email IS NOT NULL AND lower(iq.buyer_email) = c.email)
                )
              ORDER BY (iq.contact_id = c.id) DESC, iq.received_at DESC, iq.id DESC
              LIMIT 1
           ) inq_co ON true
           LEFT JOIN LATERAL (
             SELECT i.assignee_id
               FROM inquiry i
              WHERE i.tenant_id = c.tenant_id AND i.contact_id = c.id AND i.assignee_id IS NOT NULL
              ORDER BY i.received_at DESC, i.id DESC
              LIMIT 1
           ) inq_owner ON true
           LEFT JOIN LATERAL (
             SELECT NULLIF(al.metadata->>'fromMemberId', '')::uuid AS from_user_id,
                    NULLIF(al.metadata->>'toMemberId', '')::uuid AS to_user_id,
                    uf.display_name AS from_user_name
               FROM audit_log al
               LEFT JOIN user_account uf ON uf.id = NULLIF(al.metadata->>'fromMemberId', '')::uuid
              WHERE al.tenant_id = c.tenant_id
                AND al.action = 'contact.handoff'
                AND al.target_type = 'contact'
                AND al.target_id = c.id
              ORDER BY al.created_at DESC, al.id DESC
              LIMIT 1
           ) h ON true
           LEFT JOIN user_account u_owner ON u_owner.id = coalesce(h.to_user_id, d.owner_user_id, inq_owner.assignee_id, c.created_by)
          WHERE c.tenant_id = $1::uuid
            AND (NOT $2::boolean
                 OR c.created_by = $3::uuid
                 OR h.to_user_id = $3::uuid
                 OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = c.tenant_id AND i.contact_id = c.id AND i.assignee_id = $3::uuid))
            AND ($4::text IS NULL OR coalesce(nullif(btrim(co.name), ''), nullif(btrim(d_co.name), ''), inq_co.buyer_company) ILIKE '%'||$4||'%' OR c.name ILIKE '%'||$4||'%')
            AND ($5::text IS NULL OR c.country ILIKE $5)
            AND ($6::text IS NULL OR coalesce(c.data_source, c.source) ILIKE '%'||$6||'%')
            AND ($7::uuid IS NULL OR h.from_user_id = $7::uuid)
            AND c.tags @> $10::text[]
          ORDER BY c.created_at DESC, c.id
          LIMIT $8 OFFSET $9`,
        [
          session.tenantId,
          me.own_only,
          session.userId,
          like('company'),
          like('country'),
          like('source'),
          handoffFromFilter,
          pageSize,
          (page - 1) * pageSize,
          tagFilters,
        ],
      )

      // D4-05: how many customers fall in each country, category and level, over everyone this member can see.
      const grouped = await tx.query<{ kind: string; value: string; count: number }>(
        `WITH visible AS (
           SELECT c.country, c.tags, coalesce(c.data_source, c.source) AS source FROM contact c
            WHERE c.tenant_id = $1::uuid
              AND (NOT $2::boolean
                   OR c.created_by = $3::uuid
                   OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = c.tenant_id AND i.contact_id = c.id AND i.assignee_id = $3::uuid))
         )
         SELECT kind, value, count(*)::int AS count FROM (
           SELECT 'countries' AS kind, country::text AS value FROM visible WHERE country IS NOT NULL
           UNION ALL
           SELECT 'sources', source FROM visible
           UNION ALL
           SELECT CASE WHEN tag LIKE 'category:%' THEN 'categories' ELSE 'levels' END, substr(tag, strpos(tag, ':') + 1)
             FROM visible, unnest(tags) AS tag WHERE tag LIKE 'category:%' OR tag LIKE 'level:%'
         ) g
         GROUP BY kind, value
         ORDER BY kind, value`,
        [session.tenantId, me.own_only, session.userId],
      )
      const groupOf = (kind: string) => grouped.rows.filter((g) => g.kind === kind).map(({ value, count }) => ({ value, count }))

      const items = rows.map(({ total: _, updatedAtIso, deal_stage, next_follow_up_on, tags, ...row }) => ({
        ...row,
        ...splitContactTags(tags as string[]),
        stage: mapDealStageToDirectoryStage(deal_stage),
        nextFollowUpOn: next_follow_up_on,
        updatedAtIso: new Date(updatedAtIso as string).toISOString(),
      }))

      // The latest import that left failed rows, unless a clean import happened after it.
      const canImport = me.can_write && me.role !== 'VIEWER' && !me.own_only
      const job = canImport
        ? await tx.query<{ id: string }>(
            `SELECT f.target_id::text AS id FROM audit_log f
              WHERE f.tenant_id = $1::uuid AND f.action = $2
                AND NOT EXISTS (SELECT 1 FROM audit_log n
                                 WHERE n.tenant_id = f.tenant_id AND n.action = 'contact.csv_import' AND n.created_at > f.created_at)
              ORDER BY f.created_at DESC, f.id DESC LIMIT 1`,
            [session.tenantId, IMPORT_FAILURES_ACTION],
          )
        : null

      return jsonOk({
        activeImportJobId: job?.rows[0]?.id ?? null,
        groups: { countries: groupOf('countries'), categories: groupOf('categories'), levels: groupOf('levels') },
        // What the source filter offers: the values actually stored
        sources: groupOf('sources'),
        items,
        page,
        pageSize,
        total: rows[0]?.total ?? 0,
        actorRole: me.role.toLowerCase(),
        readOnly: !me.can_write || me.role === 'VIEWER',
        teamMembers,
      })
    })
  } catch (error) {
    return mapRouteError(error)
  }
}
