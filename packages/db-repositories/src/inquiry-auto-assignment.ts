// D2-04: post-intake assignment of a persisted inquiry; never sends a notification.
import { accessOf, type Member } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertUuidInput, insertAuditLog } from './helpers.ts'

// Region groups of the assignment rules page, the same lists as migration 1202 uses for website inquiries.
const REGION_GROUPS: Readonly<Record<string, string>> = {
  EU: 'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE',
  NA: 'US CA MX',
  XS: 'BN KH ID LA MY MM PH SG TH TL VN',
  XM: 'AE BH IL IQ IR JO KW LB OM PS QA SA SY TR YE DZ AO BJ BW BF BI CV CM CF TD KM CG CD CI DJ EG GQ ER SZ ET GA GM GH GN GW KE LS LR LY MG MW ML MR MU MA MZ NA NE NG RW ST SN SC SL SO ZA SS SD TZ TG TN UG ZM ZW',
  XL: 'AR BO BR CL CO CR CU DO EC SV GT HT HN MX NI PA PY PE PR UY VE',
}

/** Every rule code that covers a buyer country. NA as a rule means North America, never Namibia. */
function ruleCodesFor(country: string | null): string[] {
  if (!country) return []
  const groups = Object.keys(REGION_GROUPS).filter((code) => REGION_GROUPS[code]!.split(' ').includes(country))
  return country === 'NA' ? groups : [country, ...groups]
}

/** Trusted tenant worker only. Run after the inquiry and its product items have committed.
 * Returns the newly assigned user ID, or null when there is no eligible transition.
 */
export async function autoAssignInquiryInDb(db: Db, tenantId: string, inquiryId: string): Promise<string | null> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const id = assertUuidInput(inquiryId, 'inquiryId')

  return db.asTenant({ tenantId: tenant, userId: null, actor: 'SYSTEM' }, (tx) => autoAssignInquiryInTx(tx, tenant, id))
}

/** The same rules inside the caller's transaction, for an entry that may not open a system session (manual entry in the admin). */
export async function autoAssignInquiryInTx(
  tx: Tx,
  tenant: string,
  id: string,
  actor: { type: 'SYSTEM'; id: null } | { type: 'USER'; id: string } = { type: 'SYSTEM', id: null },
): Promise<string | null> {
  const eligibleInquiry = await tx.query<{ buyer_country: string | null }>(
    `SELECT buyer_country FROM inquiry WHERE tenant_id = $1 AND id = $2 AND status = 'NEW'
       AND NOT is_test AND assignee_id IS NULL FOR UPDATE`,
    [tenant, id],
  )
  const inquiry = eligibleInquiry.rows[0]
  if (!inquiry) {
    // A website inquiry is assigned by the database as it arrives: report that assignment to the worker that asks.
    const atIntake = await tx.query<{ assignee_id: string }>(
      `SELECT i.assignee_id FROM inquiry i JOIN inquiry_event e
         ON e.tenant_id = i.tenant_id AND e.inquiry_id = i.id AND e.type = 'ASSIGN' AND e.payload->>'source' = 'intake'
        AND e.payload->>'to' = i.assignee_id::text
        WHERE i.tenant_id = $1 AND i.id = $2 AND i.status = 'NEW'`,
      [tenant, id],
    )
    return atIntake.rows[0]?.assignee_id ?? null
  }

  // Serialise all assignment decisions for this tenant. In particular, a second worker
  // reads the committed last_assigned_at of the first rather than choosing the same rep.
  const setting = await tx.query<{ assignment_mode: 'MANUAL' | 'ROUND_ROBIN' | 'RULES' }>(
    'SELECT assignment_mode FROM inquiry_setting WHERE tenant_id = $1 FOR NO KEY UPDATE',
    [tenant],
  )
  const mode = setting.rows[0]?.assignment_mode ?? 'MANUAL'
  if (mode === 'MANUAL') return null

  const rules = await tx.query<{ id: string; user_id: string; role: Member['role']; grants: string[] }>(
    `SELECT r.id, m.user_id, m.role,
       ARRAY(SELECT g.permission FROM role_grant g
         WHERE g.tenant_id = r.tenant_id AND g.membership_id = m.id AND g.revoked_at IS NULL) AS grants
     FROM inquiry_assignment_rule r
     JOIN membership m ON m.tenant_id = r.tenant_id AND m.id = r.membership_id AND m.status = 'ACTIVE'
     WHERE r.tenant_id = $1 AND r.enabled AND (
       ($3 = 'ROUND_ROBIN' AND r.match_country IS NULL AND r.match_category_id IS NULL) OR
       ($3 = 'RULES' AND (r.match_country IS NULL OR r.match_country = ANY ($4::text[]))
         AND (r.match_category_id IS NULL OR EXISTS (
           SELECT 1 FROM inquiry_item it
           JOIN product p ON p.tenant_id = it.tenant_id AND p.id = it.product_id
           WHERE it.tenant_id = r.tenant_id AND it.inquiry_id = $2 AND p.category_id = r.match_category_id
         )))
     ) ORDER BY CASE WHEN $3 = 'ROUND_ROBIN' THEN r.last_assigned_at END ASC NULLS FIRST,
                r.position, r.id
     FOR SHARE OF r, m`,
    [tenant, id, mode, ruleCodesFor(inquiry.buyer_country)],
  )
  const rule = rules.rows.find((member) => accessOf({ role: member.role, grants: member.grants }, 'inquiry.reply').level === 'write')
  if (!rule) return null

  const metadata = { from: null, to: rule.user_id, mode, ruleId: rule.id }
  await tx.query('UPDATE inquiry SET assignee_id = $3 WHERE tenant_id = $1 AND id = $2', [tenant, id, rule.user_id])
  if (mode === 'ROUND_ROBIN') {
    await tx.query('UPDATE inquiry_assignment_rule SET last_assigned_at = clock_timestamp() WHERE tenant_id = $1 AND id = $2', [tenant, rule.id])
  }
  await tx.query(
    `INSERT INTO inquiry_event (tenant_id, inquiry_id, type, actor_type, payload)
     VALUES ($1, $2, 'ASSIGN', 'SYSTEM', $3::jsonb)`,
    [tenant, id, JSON.stringify(metadata)],
  )
  await insertAuditLog(tx, {
    tenantId: tenant,
    actor,
    action: 'inquiry.auto_assigned',
    targetType: 'inquiry',
    targetId: id,
    metadata,
  })
  return rule.user_id
}
