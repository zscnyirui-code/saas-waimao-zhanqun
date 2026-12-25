// G3-02/G3-05: visits and inquiries per social post, counted from stored rows. A post's tracked link carries
// utm_content = post id; platform metrics come only from stored snapshots and are never estimated.
import { AppError, can, type Role } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

export const PLATFORMS = ['FACEBOOK', 'INSTAGRAM', 'LINKEDIN', 'PINTEREST', 'YOUTUBE', 'TIKTOK', 'X', 'THREADS']

export interface PostConversion {
  readonly id: string
  /** LINK: the merchant published it by hand; PUBLISHED: a published social_post row */
  readonly source: 'LINK' | 'PUBLISHED'
  readonly platform: string
  readonly title: string
  readonly trackedUrl: string | null
  readonly visits: number
  readonly inquiries: number
  /** whether a metric snapshot has been stored for the post */
  readonly hasSnapshot: boolean
  readonly reach: string | null
  readonly engagements: string | null
  readonly clicks: string | null
}

export interface PostLinkInput {
  readonly platform: string
  readonly title: string
  readonly targetPath: string
}

export function parsePostLink(input: unknown): PostLinkInput {
  const { platform, title, targetPath } = input as Record<string, unknown>
  if (
    typeof platform !== 'string' ||
    !PLATFORMS.includes(platform) ||
    typeof title !== 'string' ||
    !title.trim() ||
    title.trim().length > 200 ||
    typeof targetPath !== 'string' ||
    !/^\/[^?#\s]{0,1023}$/.test(targetPath) ||
    targetPath.startsWith('//')
  ) {
    throw new AppError('invalid_input', 'invalid post link')
  }
  return { platform, title: title.trim(), targetPath }
}

async function requireAccess(tx: Tx, session: AdminSession, mode: 'read' | 'write'): Promise<void> {
  const res = await tx.query<{ role: Role }>("SELECT role FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'", [
    session.tenantId,
    session.userId,
  ])
  const role = res.rows[0]?.role
  if (!role || !can({ role }, 'content_plan.manage', mode)) throw new AppError('forbidden', 'no access to social posts')
}

const trackedUrl = (host: string, path: string, platform: string, id: string) =>
  `https://${host}${path}?utm_source=${platform.toLowerCase()}&utm_medium=social&utm_content=${id}`

type Row = Omit<PostConversion, 'trackedUrl'> & { targetPath: string | null; publishedUrl: string | null }

const query = `
  WITH posts AS (
    SELECT l.id, 'LINK' AS source, l.platform, l.title, l.target_path, NULL::text AS link_url, l.created_at AS at,
           false AS has_snapshot, NULL::bigint AS reach, NULL::bigint AS engagements, NULL::bigint AS clicks
      FROM social_post_link l WHERE l.tenant_id = app_tenant_id()
    UNION ALL
    SELECT p.id, 'PUBLISHED', p.platform, coalesce(p.topic, left(p.caption, 80), p.platform), NULL, p.link_url, p.published_at,
           m.id IS NOT NULL, m.reach, m.engagements, m.clicks
      FROM social_post p
      LEFT JOIN LATERAL (SELECT id, reach, engagements, clicks FROM social_post_metric s
                          WHERE s.tenant_id = p.tenant_id AND s.social_post_id = p.id
                          ORDER BY s.as_of_date DESC LIMIT 1) m ON true
     WHERE p.tenant_id = app_tenant_id() AND p.status = 'PUBLISHED'
  ), visits AS (
    SELECT coalesce(social_post_id::text, utm->>'content') AS ref, count(*)::int AS n FROM analytics_event
     WHERE tenant_id = app_tenant_id() AND event_type = 'PAGE_VIEW' AND (social_post_id IS NOT NULL OR utm->>'content' IS NOT NULL)
     GROUP BY 1
  ), asked AS (
    SELECT coalesce(source_post_id::text, utm->>'content') AS ref, count(*)::int AS n FROM inquiry
     WHERE tenant_id = app_tenant_id() AND NOT is_test AND status <> 'SPAM' AND (source_post_id IS NOT NULL OR utm->>'content' IS NOT NULL)
     GROUP BY 1
  )
  SELECT p.id::text AS id, p.source, p.platform, p.title, p.target_path AS "targetPath", p.link_url AS "publishedUrl",
         coalesce(v.n, 0) AS visits, coalesce(q.n, 0) AS inquiries, p.has_snapshot AS "hasSnapshot",
         p.reach::text AS reach, p.engagements::text AS engagements, p.clicks::text AS clicks
    FROM posts p
    LEFT JOIN visits v ON v.ref = p.id::text
    LEFT JOIN asked q ON q.ref = p.id::text
   ORDER BY p.at DESC, p.id LIMIT 200`

export async function readPostConversion(db: Db, session: AdminSession, rootDomain: string): Promise<PostConversion[]> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await requireAccess(tx, session, 'read')
    const site = await tx.query<{ slug: string; domain: string | null }>(
      `SELECT t.slug, (SELECT d.hostname FROM site_domain d WHERE d.tenant_id = t.id AND d.status = 'ACTIVE'
                        ORDER BY d.is_primary DESC, d.created_at LIMIT 1) AS domain
         FROM tenant t WHERE t.id = app_tenant_id()`,
    )
    const host = site.rows[0]?.domain ?? `${site.rows[0]?.slug}.${rootDomain}`
    const { rows } = await tx.query<Row>(query)
    return rows.map(({ targetPath, publishedUrl, ...post }) => ({
      ...post,
      trackedUrl: targetPath === null ? publishedUrl : trackedUrl(host, targetPath, post.platform, post.id),
    }))
  })
}

export async function createPostLink(db: Db, session: AdminSession, link: PostLinkInput): Promise<string> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await requireAccess(tx, session, 'write')
    const res = await tx.query<{ id: string }>(
      'INSERT INTO social_post_link (tenant_id, platform, title, target_path) VALUES (app_tenant_id(), $1, $2, $3) RETURNING id::text AS id',
      [link.platform, link.title, link.targetPath],
    )
    return (res.rows[0] as { id: string }).id
  })
}
