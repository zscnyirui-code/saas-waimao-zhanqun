// D4-05 / D4-03: a contact's groups (category and level are stored as prefixed tags) and hand-written timeline notes.
import type { Db, Tx } from '@platform/db'
import type { AdminSession } from './session'

const CATEGORY = 'category:'
const LEVEL = 'level:'
export const CONTACT_LEVELS = ['A', 'B', 'C'] as const

export function splitContactTags(tags: readonly string[]): { category: string; level: string; tags: string[] } {
  return {
    category: tags.find((tag) => tag.startsWith(CATEGORY))?.slice(CATEGORY.length) ?? '',
    level: tags.find((tag) => tag.startsWith(LEVEL))?.slice(LEVEL.length) ?? '',
    tags: tags.filter((tag) => !tag.startsWith(CATEGORY) && !tag.startsWith(LEVEL)),
  }
}

export function joinContactTags(groups: { category: string; level: string; tags: readonly string[] }): string[] {
  return [...(groups.category ? [`${CATEGORY}${groups.category}`] : []), ...(groups.level ? [`${LEVEL}${groups.level}`] : []), ...new Set(groups.tags)]
}

/** Locks the contact this member may change: 'forbidden' without write access, 'not_found' outside their workspace or own customers. */
async function lockContact(tx: Tx, session: AdminSession, contactId: string): Promise<'forbidden' | 'not_found' | { companyId: string | null }> {
  const me = (
    await tx.query<{ can_write: boolean; role: string; own_only: boolean }>(
      `SELECT app_member_can($1::uuid, 'inquiry.reply', 'write') AS can_write, m.role,
              (m.role = 'SALES' AND t.sales_sees_own_inquiries_only) AS own_only
         FROM membership m JOIN tenant t ON t.id = m.tenant_id
        WHERE t.id = $1::uuid AND m.user_id = $2::uuid AND m.status = 'ACTIVE'`,
      [session.tenantId, session.userId],
    )
  ).rows[0]
  if (!me?.can_write || me.role === 'VIEWER') return 'forbidden'
  const contact = (
    await tx.query<{ company_id: string | null }>(
      `SELECT c.company_id::text AS company_id FROM contact c
        WHERE c.tenant_id = $1::uuid AND c.id = $2::uuid
          AND (NOT $3::boolean OR c.created_by = $4::uuid
               OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = c.tenant_id AND i.contact_id = c.id AND i.assignee_id = $4::uuid))
          FOR UPDATE`,
      [session.tenantId, contactId, me.own_only, session.userId],
    )
  ).rows[0]
  return contact ? { companyId: contact.company_id } : 'not_found'
}

async function audit(tx: Tx, session: AdminSession, action: string, contactId: string): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
     VALUES ($1::uuid, 'USER', $2::uuid, $3, 'contact', $4::uuid)`,
    [session.tenantId, session.userId, action, contactId],
  )
}

export async function saveContactGroups(
  db: Db,
  session: AdminSession,
  contactId: string,
  groups: { category: string; level: string; tags: readonly string[] },
): Promise<'forbidden' | 'not_found' | { category: string; level: string; tags: string[] }> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const contact = await lockContact(tx, session, contactId)
    if (typeof contact === 'string') return contact
    const tags = joinContactTags(groups)
    await tx.query('UPDATE contact SET tags = $3::text[] WHERE tenant_id = $1::uuid AND id = $2::uuid', [session.tenantId, contactId, tags])
    await audit(tx, session, 'contact.groups_update', contactId)
    return splitContactTags(tags)
  })
}

export async function addContactNote(db: Db, session: AdminSession, contactId: string, note: string): Promise<'forbidden' | 'not_found' | { id: string }> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const contact = await lockContact(tx, session, contactId)
    if (typeof contact === 'string') return contact
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO activity (tenant_id, kind, contact_id, company_id, note, actor_type, actor_id)
       VALUES ($1::uuid, 'NOTE', $2::uuid, $3::uuid, $4, 'USER', $5::uuid)
       RETURNING id::text AS id`,
      [session.tenantId, contactId, contact.companyId, note, session.userId],
    )
    await audit(tx, session, 'contact.note_add', contactId)
    return { id: inserted.rows[0]?.id ?? '' }
  })
}
