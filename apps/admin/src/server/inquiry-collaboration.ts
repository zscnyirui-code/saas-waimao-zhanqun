// D2-06 internal collaboration on one inquiry: notes, mentions of colleagues and tags. Everything is read and written in the
// signed-in member's own tenant transaction; a mention only reaches a colleague who can open the inquiry.
import { AppError, ROLES, type Role } from '@platform/core'
import type { Db } from '@platform/db'
import { z } from 'zod'
import { readInquiryNotesInTx } from '@/server/merchant-inquiry-patch-events'
import type { AdminSession } from '@/server/session'

type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

export const collaborationSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('note'), body: z.string().trim().min(1).max(5000), mentions: z.array(z.guid()).max(20) }),
  z.strictObject({ action: z.literal('add-tag'), tag: z.string().trim().min(1).max(40) }),
  z.strictObject({ action: z.literal('remove-tag'), tag: z.string().min(1).max(1600) }),
])

export interface CollaborationView {
  readonly tags: readonly string[]
  readonly notes: readonly { id: string; body: string; author: string | null; mentions: readonly string[]; createdAtIso: string }[]
  readonly colleagues: readonly { userId: string; name: string; role: Role }[]
  readonly canWrite: boolean
  /** Only an owner or admin may give the inquiry to someone else; `assignees` is who they may give it to. */
  readonly canAssignOthers: boolean
  readonly assignees: readonly { userId: string; name: string }[]
}

const MAX_TAGS = 20
// The roles that hold inquiry.view in the permission matrix.
const VIEW_ROLES: ReadonlySet<Role> = new Set(ROLES.filter((r) => r !== 'EDITOR'))

async function open(tx: Tx, inquiryId: string, write: boolean) {
  const { rows } = await tx.query<{ can_view: boolean; can_write: boolean; role: Role; own_only: boolean }>(
    `SELECT app_member_can(t.id, 'inquiry.view', 'read') AS can_view, app_member_can(t.id, 'inquiry.reply', 'write') AS can_write,
            m.role, t.sales_sees_own_inquiries_only AS own_only
       FROM membership m JOIN tenant t ON t.id = m.tenant_id
      WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.status = 'ACTIVE' AND t.status IN ('ONBOARDING', 'ACTIVE')`,
  )
  const me = rows[0]
  if (!me?.can_view || (write && !me.can_write)) throw new AppError('forbidden', 'inquiry collaboration not permitted')
  const found = await tx.query<{ assignee_id: string | null; tags: string[] }>(
    `SELECT assignee_id, to_jsonb(tags) AS tags FROM inquiry
      WHERE tenant_id = app_tenant_id() AND id = $1 AND NOT is_test
        AND ($2::boolean = false OR assignee_id = app_user_id())${write ? ' FOR NO KEY UPDATE' : ''}`,
    [inquiryId, me.own_only && me.role === 'SALES'],
  )
  const inquiry = found.rows[0]
  if (!inquiry) throw new AppError('not_found', 'inquiry not found')
  return { me, inquiry }
}

/** Active members, with whether each of them could open this inquiry. */
async function members(tx: Tx, ownOnly: boolean, assigneeId: string | null) {
  const { rows } = await tx.query<{ user_id: string; role: Role; name: string }>(
    `SELECT m.user_id, m.role, coalesce(nullif(btrim(u.display_name), ''), split_part(u.email, '@', 1)) AS name
       FROM membership m JOIN user_account u ON u.id = m.user_id
      WHERE m.tenant_id = app_tenant_id() AND m.status = 'ACTIVE'
      ORDER BY name, m.user_id`,
  )
  return rows.map((r) => ({
    userId: r.user_id,
    name: r.name,
    role: r.role,
    canOpen: VIEW_ROLES.has(r.role) && (!ownOnly || r.role !== 'SALES' || r.user_id === assigneeId),
  }))
}

export async function readCollaboration(db: Db, session: AdminSession, inquiryId: string): Promise<CollaborationView> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { me, inquiry } = await open(tx, inquiryId, false)
    const all = await members(tx, me.own_only, inquiry.assignee_id)
    const names = new Map(all.map((m) => [m.userId, m.name]))
    const notes = await readInquiryNotesInTx(tx, inquiryId, me.role === 'VIEWER')
    const mentioned = await tx.query<{ id: string; mentions: unknown }>(
      `SELECT id, payload->'mentions' AS mentions FROM inquiry_event WHERE tenant_id = app_tenant_id() AND inquiry_id = $1 AND type = 'NOTE'`,
      [inquiryId],
    )
    const byNote = new Map(mentioned.rows.map((r) => [r.id, Array.isArray(r.mentions) ? (r.mentions as string[]) : []]))
    const canAssignOthers = me.can_write && (me.role === 'OWNER' || me.role === 'ADMIN')
    return {
      tags: inquiry.tags,
      notes: notes.map((n) => ({
        id: n.id,
        body: n.body,
        author: (n.actorId && names.get(n.actorId)) || null,
        mentions: (byNote.get(n.id) ?? []).map((id) => names.get(id)).filter((v): v is string => !!v),
        createdAtIso: n.createdAtIso,
      })),
      colleagues: me.can_write ? all.filter((m) => m.canOpen && m.userId !== session.userId).map(({ userId, name, role }) => ({ userId, name, role })) : [],
      canWrite: me.can_write,
      canAssignOthers,
      // the same roles the assign action accepts; a sales colleague can open the inquiry once it is theirs
      assignees: canAssignOthers
        ? all
            .filter((m) => ['OWNER', 'ADMIN', 'SALES'].includes(m.role) && m.userId !== session.userId && m.userId !== inquiry.assignee_id)
            .map(({ userId, name }) => ({ userId, name }))
        : [],
    }
  })
}

async function audit(tx: Tx, action: string, inquiryId: string) {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES (app_tenant_id(), 'USER', app_user_id(), $1, 'INQUIRY', $2, '{}'::jsonb)`,
    [action, inquiryId],
  )
}

export async function writeCollaboration(db: Db, session: AdminSession, inquiryId: string, input: z.infer<typeof collaborationSchema>): Promise<void> {
  await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const { me, inquiry } = await open(tx, inquiryId, true)

    if (input.action === 'note') {
      if (input.body.includes('\0') || /[\uD800-\uDFFF]/u.test(input.body)) throw new AppError('invalid_input', 'invalid note text')
      const mentions = [...new Set(input.mentions)].filter((id) => id !== session.userId)
      const reachable = new Set((await members(tx, me.own_only, inquiry.assignee_id)).filter((m) => m.canOpen).map((m) => m.userId))
      if (mentions.some((id) => !reachable.has(id))) throw new AppError('invalid_input', 'colleague cannot open this inquiry')
      const note = await tx.query<{ id: string }>(
        `INSERT INTO inquiry_event (tenant_id, inquiry_id, actor_type, actor_id, type, payload)
         VALUES (app_tenant_id(), $1, 'USER', app_user_id(), 'NOTE', $2::jsonb) RETURNING id`,
        [inquiryId, JSON.stringify({ kind: 'inquiry.merchant_note', schema: 1, body: input.body, mentions })],
      )
      for (const userId of mentions) {
        // No RETURNING: a member may create a colleague's notification but cannot read it.
        await tx.query(
          `INSERT INTO notification (tenant_id, user_id, channel, template_key, payload, dedupe_key, status, event_type)
           VALUES (app_tenant_id(), $1, 'IN_APP', 'inquiry.mentioned', jsonb_build_object('inquiry_id', $2::text), $3, 'DELIVERED', 'inquiry.mentioned')`,
          [userId, inquiryId, `inquiry.mentioned:${note.rows[0]?.id}`],
        )
      }
      await audit(tx, 'inquiry.internal_note_added', inquiryId)
      return
    }

    const has = inquiry.tags.includes(input.tag)
    if (has === (input.action === 'add-tag')) return
    if (!has && inquiry.tags.length >= MAX_TAGS) throw new AppError('conflict', 'too many tags')
    await tx.query(`UPDATE inquiry SET tags = ${has ? 'array_remove' : 'array_append'}(tags, $2::text) WHERE tenant_id = app_tenant_id() AND id = $1`, [
      inquiryId,
      input.tag,
    ])
    await tx.query(
      `INSERT INTO inquiry_event (tenant_id, inquiry_id, actor_type, actor_id, type, payload)
       VALUES (app_tenant_id(), $1, 'USER', app_user_id(), 'TAGS_CHANGED', '{}'::jsonb)`,
      [inquiryId],
    )
    await audit(tx, 'inquiry.tags_changed', inquiryId)
  })
}
