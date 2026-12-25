// A7-01 帮助中心文章（help_article，平台表）：运营台建稿、修改、发布、撤回。商户端只读已发布的（0140 的 read_published 策略）。
import { appendOpsAudit, type OpsDb, type OpsWriteContext, OpsWriteError, textField } from './ops-finance-write'

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/
const CONTEXT_RE = /^(?:task|wizard|blocker):[A-Za-z][A-Za-z0-9_]*(?:[.-][A-Za-z0-9_]+)*$/
const LOCALES: ReadonlySet<string> = new Set(['en', 'zh-CN'])

export interface OpsHelpArticle {
  readonly slug: string
  readonly locale: string
  readonly title: string
  readonly bodyMd: string
  readonly context: string
  readonly status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED'
}

export async function listOpsHelpArticles(db: OpsDb, staffId: string): Promise<readonly OpsHelpArticle[]> {
  return db.asPlatform({ staffId, reason: '运营台查看帮助文章' }, async (tx) => {
    const { rows } = await tx.query<OpsHelpArticle>(
      `SELECT slug, locale, title, body_md AS "bodyMd", COALESCE(context_keys[1], '') AS context, status
         FROM help_article WHERE kind = 'GUIDE' ORDER BY updated_at DESC, slug, locale LIMIT 200`,
    )
    return rows
  })
}

const STATEMENTS = {
  create: `INSERT INTO help_article (slug, locale, title, body_md, context_keys)
           VALUES ($1, $2, $3, $4, ARRAY[$5]::text[]) RETURNING id`,
  update: `UPDATE help_article SET title = $3, body_md = $4, context_keys = ARRAY[$5]::text[]
            WHERE slug = $1 AND locale = $2 AND kind = 'GUIDE' RETURNING id`,
  publish: `UPDATE help_article SET status = 'PUBLISHED', published_at = now()
             WHERE slug = $1 AND locale = $2 AND kind = 'GUIDE' AND status <> 'PUBLISHED' RETURNING id`,
  unpublish: `UPDATE help_article SET status = 'DRAFT', published_at = NULL
               WHERE slug = $1 AND locale = $2 AND kind = 'GUIDE' AND status = 'PUBLISHED' RETURNING id`,
} as const

export async function writeOpsHelpArticle({ db, staff, body }: OpsWriteContext) {
  const action = body.action
  if (action !== 'create' && action !== 'update' && action !== 'publish' && action !== 'unpublish') throw new OpsWriteError('invalid_input')
  const slug = textField(body.slug, 1, 80)
  const locale = textField(body.locale, 2, 5)
  if (!SLUG_RE.test(slug) || !LOCALES.has(locale)) throw new OpsWriteError('invalid_input')
  const params = [slug, locale]
  if (action === 'create' || action === 'update') {
    const context = textField(body.context, 1, 128)
    if (!CONTEXT_RE.test(context)) throw new OpsWriteError('invalid_input')
    params.push(textField(body.title, 1, 200), textField(body.bodyMd, 1, 20_000), context)
  }
  const reason = `运营台维护帮助文章：${action}`
  return db.asPlatform({ staffId: staff.staffId, reason }, async (tx) => {
    const { rows } = await tx.query<{ id: string }>(STATEMENTS[action], params)
    const id = rows[0]?.id
    // 0 行：没有这篇，或状态已经变了（别人先发布或撤回了）
    if (!id) throw new OpsWriteError('conflict')
    await appendOpsAudit(tx, {
      tenantId: null,
      staffId: staff.staffId,
      action: `help_article.${action}`,
      targetType: 'help_article',
      targetId: id,
      reason,
      metadata: { slug, locale },
    })
    return { status: action === 'create' ? 201 : 200, body: { ok: true } }
  })
}
