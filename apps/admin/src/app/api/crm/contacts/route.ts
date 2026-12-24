// D4：联系人名录（客户目录页与手机端联系人列表读这里）。
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'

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

    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const me = (
        await tx.query<{ allowed: boolean; role: string; own_only: boolean }>(
          `SELECT app_member_can($1,'inquiry.view','read') AS allowed, m.role,
                  (m.role='SALES' AND t.sales_sees_own_inquiries_only) AS own_only
           FROM membership m JOIN tenant t ON t.id=m.tenant_id WHERE t.id=$1 AND m.user_id=$2 AND m.status='ACTIVE'`,
          [session.tenantId, session.userId],
        )
      ).rows[0]
      if (!me?.allowed) return jsonFailure('forbidden')

      // 只看自己的业务员：自己录的联系人，加上分配给自己的询盘的联系人
      const { rows } = await tx.query<Record<string, unknown> & { total: number }>(
        `SELECT c.id, coalesce(co.name,'—') AS company, c.name AS "contactName", c.job_title AS "jobTitle", c.email, c.phone,
                c.country, coalesce(c.data_source, c.source) AS source, c.updated_at AS "updatedAtIso", count(*) OVER ()::int AS total
         FROM contact c LEFT JOIN company co ON co.tenant_id=c.tenant_id AND co.id=c.company_id
         WHERE c.tenant_id=$1
           AND (NOT $2::boolean OR c.created_by=$3
                OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id=c.tenant_id AND i.contact_id=c.id AND i.assignee_id=$3))
           AND ($4::text IS NULL OR co.name ILIKE '%'||$4||'%' OR c.name ILIKE '%'||$4||'%')
           AND ($5::text IS NULL OR c.country ILIKE $5)
           AND ($6::text IS NULL OR coalesce(c.data_source, c.source) ILIKE '%'||$6||'%')
         ORDER BY c.created_at DESC, c.id LIMIT $7 OFFSET $8`,
        [session.tenantId, me.own_only, session.userId, like('company'), like('country'), like('source'), pageSize, (page - 1) * pageSize],
      )
      const items = rows.map(({ total: _, updatedAtIso, ...row }) => ({ ...row, updatedAtIso: new Date(updatedAtIso as string).toISOString() }))
      return jsonOk({ items, page, pageSize, total: rows[0]?.total ?? 0, actorRole: me.role.toLowerCase() })
    })
  } catch (error) {
    return mapRouteError(error)
  }
}
