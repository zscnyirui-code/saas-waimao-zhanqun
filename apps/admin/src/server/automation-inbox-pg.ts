// Approval queue and standing grants read/written from the stored work items:
// approval_request (H2), social_interaction drafts (F5), autopilot_grant (H6), social_autoreply_grant (F5-05).
import type { Db, Tx } from '@platform/db'
import { merchantMoney } from '@/lib/money'
import { decideQuoteApproval } from './quote-approval'
import type { AdminSession } from './session'

export type AutomationTextLocale = 'en' | 'zh-CN'
export type ApprovalOutcome = 'ok' | 'forbidden' | 'not_found' | 'conflict'

const TEXT = {
  en: {
    replyTitle: (platform: string, sender: string) => `${platform} reply to ${sender}`,
    replyImpact: 'Approving marks this reply approved. Nothing is sent to the platform: no outbound channel is connected.',
    replyReason: 'A drafted reply is waiting for a person to approve it',
    replyRequester: 'Social inbox draft',
    quoteTitle: (amount: string) => `Quote approval: ${amount}`,
    quoteImpact: 'Approving issues the quote and creates the buyer link. Rejecting returns it to the member as a draft.',
    quoteReason: 'A member without permission to send quotes asked for approval',
    quoteRun: 'Quote approval',
    quoteTarget: 'Quote',
    workflowImpact: 'The waiting workflow run continues on approval and is cancelled on rejection.',
    workflowReason: 'Workflow approval checkpoint',
    workflowRequester: 'Workflow',
    faqGrant: 'Social FAQ auto-reply',
    faqCaps: 'Daily caps are set per reply rule; no monthly budget',
    noCaps: 'No caps recorded',
    signer: 'Workspace member',
  },
  'zh-CN': {
    replyTitle: (platform: string, sender: string) => `回复 ${sender} 的 ${platform} 消息`,
    replyImpact: '批准后这条回复记为已批准。目前未接通对外渠道，不会发送到平台。',
    replyReason: '回复草稿等待人工批准',
    replyRequester: '社媒收件箱草稿',
    quoteTitle: (amount: string) => `报价审批：${amount}`,
    quoteImpact: '批准后签发报价并生成买家链接；驳回后退回给提交人，仍是草稿。',
    quoteReason: '没有发送报价权限的成员提交了审批',
    quoteRun: '报价审批',
    quoteTarget: '报价',
    workflowImpact: '批准后等待中的工作流继续执行，驳回则取消。',
    workflowReason: '工作流审批节点',
    workflowRequester: '工作流',
    faqGrant: '社媒常见问题自动回复',
    faqCaps: '每日上限按回复规则设置；没有月预算',
    noCaps: '未记录限额',
    signer: '工作区成员',
  },
} as const

const memberCtx = ({ tenantId, userId }: AdminSession) => ({ tenantId, userId, actor: 'MEMBER' as const })

const iso = (v: Date | string | null): string | null => (v ? new Date(v).toISOString() : null)

interface AccessRow {
  role: string | null
  manage_grants: boolean
  reply: boolean
}

async function readAccess(tx: Tx, session: AdminSession): Promise<AccessRow> {
  const res = await tx.query<AccessRow>(
    `SELECT app_member_role($1::uuid, $2::uuid) AS role,
            app_member_can($1::uuid, 'autopilot.grant', 'write') AS manage_grants,
            (app_member_can($1::uuid, 'inquiry.reply', 'write') OR app_member_can($1::uuid, 'content_plan.manage', 'write')) AS reply`,
    [session.tenantId, session.userId],
  )
  return res.rows[0] ?? { role: null, manage_grants: false, reply: false }
}

/** Who may decide a workflow request: the queue offers what decideApproval accepts. */
const mayDecideRequest = (access: AccessRow, session: AdminSession, requestedFrom: string): boolean =>
  access.role !== 'VIEWER' && (access.manage_grants || requestedFrom === session.userId)

export async function loadAutomationQueue(db: Db, session: AdminSession, locale: AutomationTextLocale) {
  const t = TEXT[locale]
  return db.asTenant({ ...memberCtx(session), readOnly: true }, async (tx) => {
    const access = await readAccess(tx, session)
    const replies = await tx.query<{
      id: string
      platform: string
      sender_display_name: string
      body_text: string
      ai_reply_draft: string
      received_at: Date | string
    }>(
      `SELECT id::text AS id, platform, sender_display_name, body_text, ai_reply_draft, received_at
         FROM social_interaction
        WHERE tenant_id = $1::uuid AND status = 'DRAFTED' AND intent_tier <> 'SPAM' AND btrim(coalesce(ai_reply_draft, '')) <> ''
        ORDER BY received_at DESC LIMIT 50`,
      [session.tenantId],
    )
    const requests = await tx.query<{
      id: string
      run_id: string | null
      subject_type: string
      currency: string | null
      total_minor: string | null
      requester: string | null
      requester_id: string | null
      requester_removed: boolean
      quote_id: string | null
      number: string | null
      incoterm: string | null
      incoterm_place: string | null
      payment_terms: string | null
      valid_until: Date | string | null
      buyer: string | null
      lines: { description: string; quantity: string; unit: string | null; price: string | null; amount: string | null }[] | null
      line_count: number
      freight_minor: string | null
      lead_time: string | null
      notes: string | null
      revision: number | null
      summary_zh: string
      expires_at: Date | string
      created_at: Date | string
      requested_from: string
    }>(
      // A quote request is listed only for someone who may send quotes, with what they are being asked to issue.
      `SELECT a.id::text AS id, a.run_id::text AS run_id, a.subject_type, a.summary_zh, a.expires_at, a.created_at, a.requested_from::text AS requested_from,
              q.currency, q.total_minor::text AS total_minor, u.email AS requester, r.trigger_info->>'requestedBy' AS requester_id,
              EXISTS (SELECT 1 FROM membership m WHERE m.tenant_id = a.tenant_id AND m.user_id = u.id AND m.status = 'SUSPENDED') AS requester_removed,
              q.id::text AS quote_id, q.number, q.incoterm, q.incoterm_place, q.payment_terms, q.valid_until, q.lead_time, q.notes, q.revision,
              coalesce(nullif(concat_ws(' · ', coalesce(co.name, i.buyer_company), coalesce(c.name, i.buyer_name)), ''), c.email, i.buyer_email) AS buyer,
              (SELECT count(*)::int FROM quote_line l WHERE l.tenant_id = q.tenant_id AND l.quote_id = q.id AND l.kind = 'ITEM') AS line_count,
              (SELECT sum(l.amount_minor)::text FROM quote_line l WHERE l.tenant_id = q.tenant_id AND l.quote_id = q.id AND l.kind = 'SHIPPING') AS freight_minor,
              (SELECT jsonb_agg(jsonb_build_object('description', l.description, 'quantity', l.quantity::text, 'unit', l.unit,
                                                   'price', l.unit_price_minor::text, 'amount', l.amount_minor::text) ORDER BY l.position, l.id)
                 FROM (SELECT * FROM quote_line WHERE tenant_id = q.tenant_id AND quote_id = q.id AND kind = 'ITEM' ORDER BY position, id LIMIT 3) l) AS lines
         FROM approval_request a
         LEFT JOIN quote q ON a.subject_type = 'QUOTE' AND q.tenant_id = a.tenant_id AND q.id = a.subject_id
         LEFT JOIN inquiry i ON i.tenant_id = q.tenant_id AND i.id = q.inquiry_id
         LEFT JOIN contact c ON c.tenant_id = q.tenant_id AND c.id = q.contact_id
         LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
         LEFT JOIN workflow_run r ON a.subject_type = 'QUOTE' AND r.tenant_id = a.tenant_id AND r.id = a.run_id
         LEFT JOIN user_account u ON u.id::text = r.trigger_info->>'requestedBy'
        WHERE a.tenant_id = $1::uuid AND a.status = 'PENDING' AND a.expires_at > now()
          AND (a.subject_type <> 'QUOTE' OR (q.status = 'DRAFT' AND app_member_can($1::uuid, 'quote.send', 'write')))
        ORDER BY a.expires_at LIMIT 50`,
      [session.tenantId],
    )
    const runs = await tx.query<{ id: string; workflow_key: string; status: string; updated_at: Date | string }>(
      `SELECT id::text AS id, workflow_key, status, updated_at
         FROM workflow_run
        WHERE tenant_id = $1::uuid AND status IN ('QUEUED', 'RUNNING', 'WAITING_APPROVAL')
        ORDER BY updated_at DESC LIMIT 20`,
      [session.tenantId],
    )

    // Both pages read this payload; each picks its own field names.
    const item = (v: {
      id: string
      runId?: string | null
      title: string
      category: string
      action: string
      target: string
      impact: string
      reason: string
      requestedBy: string
      createdAt: Date | string
      expiresAt?: Date | string
      canDecide: boolean
    }) => ({
      id: v.id,
      workflowRunId: v.runId ?? undefined,
      status: 'PENDING',
      canDecide: v.canDecide,
      riskTier: 'MEDIUM',
      category: v.category,
      title: v.title,
      actionTitle: v.title,
      proposedAction: v.action,
      affectedTargetSummary: v.target,
      impactScope: v.impact,
      impactSummary: v.action,
      triggerReason: v.reason,
      requestedBy: v.requestedBy,
      createdAt: iso(v.createdAt),
      submittedAt: iso(v.createdAt),
      expiresAt: iso(v.expiresAt ?? null),
    })

    const price = (minor: string | null, currency: string) => merchantMoney(minor ?? '0', currency)
    /** What would be issued if this request were approved: an edit of the draft withdraws the request */
    const quoteDetail = (r: (typeof requests.rows)[number]) => ({
      href: `/quotes/editor/${r.quote_id}`,
      number: r.number,
      buyer: r.buyer,
      lines: (r.lines ?? []).map(
        (l) =>
          `${l.description} · ${Number(l.quantity)}${l.unit ? ` ${l.unit}` : ''} × ${price(l.price, String(r.currency))} = ${price(l.amount, String(r.currency))}`,
      ),
      lineCount: r.line_count,
      total: price(r.total_minor, String(r.currency)),
      term: [r.incoterm, r.incoterm_place].filter(Boolean).join(' ') || null,
      validUntil: iso(r.valid_until)?.slice(0, 10) ?? null,
      expired: r.valid_until !== null && new Date(r.valid_until).getTime() <= Date.now(),
      paymentTerms: r.payment_terms,
      leadTime: r.lead_time,
      notes: r.notes,
      freight: r.freight_minor === null ? null : price(r.freight_minor, String(r.currency)),
      replaces: r.revision && r.revision > 1 ? r.revision - 1 : null,
    })

    const approvals = [
      ...requests.rows.map((r) => {
        const quote =
          r.subject_type === 'QUOTE'
            ? {
                title: t.quoteTitle(merchantMoney(String(r.total_minor ?? 0), String(r.currency))),
                category: 'QUOTE_FOLLOW_UP',
                impact: t.quoteImpact,
                reason: t.quoteReason,
                requestedBy: r.requester ? `${r.requester}${r.requester_removed ? (locale === 'en' ? ' (removed)' : '（已移除）') : ''}` : t.signer,
              }
            : null
        const listed = item({
          id: r.id,
          runId: r.run_id,
          title: r.summary_zh,
          category: r.subject_type === 'SOCIAL_POST' ? 'SOCIAL_DRAFT' : r.subject_type === 'REPLY_DRAFT' ? 'INQUIRY_ESCALATION' : 'SITE_PATCH',
          action: r.summary_zh,
          target: r.subject_type,
          impact: t.workflowImpact,
          reason: t.workflowReason,
          requestedBy: t.workflowRequester,
          createdAt: r.created_at,
          expiresAt: r.expires_at,
          // A quote is decided by anyone who may send it (the query already checked), never by the person who asked.
          canDecide: quote ? r.requester_id !== session.userId : mayDecideRequest(access, session, r.requested_from),
          ...(quote ? { ...quote, action: quote.title } : {}),
        })
        return quote ? { ...listed, affectedTargetSummary: t.quoteTarget, quote: quoteDetail(r) } : listed
      }),
      ...replies.rows.map((r) =>
        item({
          id: r.id,
          title: t.replyTitle(r.platform, r.sender_display_name),
          category: 'SOCIAL_DRAFT',
          action: r.ai_reply_draft,
          target: r.body_text.slice(0, 200),
          impact: t.replyImpact,
          reason: t.replyReason,
          requestedBy: t.replyRequester,
          createdAt: r.received_at,
          canDecide: access.reply,
        }),
      ),
    ]

    return {
      access: { actorRole: access.role },
      approvals,
      runs: runs.rows.map((r) => ({
        id: r.id,
        title: r.workflow_key === 'E1_QUOTE_APPROVAL' ? t.quoteRun : r.workflow_key,
        workflowName: r.workflow_key === 'E1_QUOTE_APPROVAL' ? t.quoteRun : r.workflow_key,
        status: r.status === 'WAITING_APPROVAL' ? 'AWAITING_APPROVAL' : 'RUNNING',
        updatedAt: iso(r.updated_at),
      })),
    }
  })
}

async function audit(tx: Tx, session: AdminSession, action: string, targetType: string, targetId: string, metadata: object): Promise<string> {
  const res = await tx.query<{ id: string }>(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ($1::uuid, 'USER', $2::uuid, $3, $4, $5::uuid, $6::jsonb) RETURNING id::text AS id`,
    [session.tenantId, session.userId, action, targetType, targetId, JSON.stringify(metadata)],
  )
  return res.rows[0]?.id ?? targetId
}

/** The row lock makes a repeated or concurrent decision see the first one and do nothing. */
export async function decideApproval(
  db: Db,
  session: AdminSession,
  id: string,
  decision: 'APPROVE' | 'REJECT',
  reason: string | null,
): Promise<{ outcome: ApprovalOutcome; receiptId?: string; buyerViewUrl?: string }> {
  const approve = decision === 'APPROVE'
  const subject = await db.asTenant(
    { ...memberCtx(session), readOnly: true },
    async (tx) =>
      (
        await tx.query<{ subject_type: string }>('SELECT subject_type FROM approval_request WHERE tenant_id = $1::uuid AND id = $2::uuid', [
          session.tenantId,
          id,
        ])
      ).rows[0]?.subject_type,
  )
  if (subject === 'QUOTE') return decideQuoteApproval(db, session, id, decision, reason)

  return db.asTenant(memberCtx(session), async (tx) => {
    const access = await readAccess(tx, session)
    const request = (
      await tx.query<{ status: string; expired: boolean; requested_from: string; run_id: string | null; step_id: string | null }>(
        `SELECT status, expires_at <= now() AS expired, requested_from::text AS requested_from, run_id::text AS run_id, step_id::text AS step_id
           FROM approval_request WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE`,
        [session.tenantId, id],
      )
    ).rows[0]
    if (request) {
      if (!mayDecideRequest(access, session, request.requested_from)) return { outcome: 'forbidden' }
      if (request.status !== 'PENDING' || request.expired) return { outcome: 'conflict' }
      await tx.query(
        `UPDATE approval_request SET status = $3, decided_at = now(), decided_by = $4::uuid, decision_note = $5
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, id, approve ? 'APPROVED' : 'REJECTED', session.userId, reason],
      )
      if (request.step_id) {
        await tx.query(`UPDATE workflow_step SET status = $3, finished_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
          session.tenantId,
          request.step_id,
          approve ? 'SUCCEEDED' : 'SKIPPED',
        ])
      }
      if (request.run_id) {
        await tx.query(
          `UPDATE workflow_run SET status = $3, finished_at = CASE WHEN $3 = 'CANCELLED' THEN now() END
            WHERE tenant_id = $1::uuid AND id = $2::uuid AND status = 'WAITING_APPROVAL'`,
          [session.tenantId, request.run_id, approve ? 'RUNNING' : 'CANCELLED'],
        )
      }
      const receiptId = await audit(tx, session, approve ? 'approval.approved' : 'approval.rejected', 'approval_request', id, { reason })
      return { outcome: 'ok', receiptId }
    }

    const reply = (
      await tx.query<{ status: string; intent_tier: string }>(
        'SELECT status, intent_tier FROM social_interaction WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE',
        [session.tenantId, id],
      )
    ).rows[0]
    if (!reply) return { outcome: 'not_found' }
    if (!access.reply) return { outcome: 'forbidden' }
    if (reply.status !== 'DRAFTED' || reply.intent_tier === 'SPAM') return { outcome: 'conflict' }
    // Approve is the same transition as the inbox's approve_reply; reject discards the draft back to unanswered.
    await tx.query(
      approve
        ? `UPDATE social_interaction SET status = 'APPROVED', approved_at = now(), approved_by = $3::uuid, auto_replied = false, updated_at = now()
            WHERE tenant_id = $1::uuid AND id = $2::uuid`
        : `UPDATE social_interaction SET status = 'UNREAD', ai_reply_draft = NULL, auto_replied = false, updated_at = now()
            WHERE tenant_id = $1::uuid AND id = $2::uuid AND $3::uuid IS NOT NULL`,
      [session.tenantId, id, session.userId],
    )
    const receiptId = await audit(tx, session, approve ? 'social.reply.approved' : 'social.reply.rejected', 'social_interaction', id, { reason })
    return { outcome: 'ok', receiptId }
  })
}

export async function loadStandingGrants(db: Db, session: AdminSession, locale: AutomationTextLocale) {
  const t = TEXT[locale]
  const factor = await db.asAuth({ userId: session.userId }, (auth) =>
    auth.query("SELECT 1 FROM auth_factor WHERE user_id = app_user_id() AND kind = 'TOTP' AND verified_at IS NOT NULL LIMIT 1"),
  )
  return db.asTenant({ ...memberCtx(session), readOnly: true }, async (tx) => {
    const access = await readAccess(tx, session)
    const signed = await tx.query<{
      id: string
      action: string
      scope_key: string
      limits: Record<string, unknown>
      status: string
      signed_at: Date | string
      valid_until: Date | string
      signed_by: string
      signer: string | null
    }>(
      `SELECT g.id::text AS id, g.action, g.scope_key, g.limits, g.status, g.signed_at, g.valid_until,
              g.signed_by::text AS signed_by, u.display_name AS signer
         FROM autopilot_grant g LEFT JOIN user_account u ON u.id = g.signed_by
        WHERE g.tenant_id = $1::uuid ORDER BY g.signed_at DESC LIMIT 50`,
      [session.tenantId],
    )
    const faq = await tx.query<{ id: string; granted_at: Date | string; granted_by: string; signer: string | null; active: boolean }>(
      `SELECT g.id::text AS id, g.granted_at, g.granted_by::text AS granted_by, u.display_name AS signer, g.standing_grant_active AS active
         FROM social_autoreply_grant g LEFT JOIN user_account u ON u.id = g.granted_by
        WHERE g.tenant_id = $1::uuid AND g.granted_at IS NOT NULL`,
      [session.tenantId],
    )

    const scopeOf: Record<string, string> = {
      'social.post': 'social_publish',
      'inquiry.auto_receipt': 'inquiry_first_reply',
      'social.reply_comment': 'comment_faq',
      'site.publish_fact_sync': 'fact_sync',
    }
    const grants = [
      ...faq.rows.map((g) => ({
        id: g.id,
        scope: 'comment_faq',
        channels: ['linkedin', 'facebook', 'instagram'],
        capsNote: t.faqCaps,
        status: g.active ? 'active' : 'revoked',
        signerId: g.granted_by,
        signerName: g.signer ?? t.signer,
        signedAt: iso(g.granted_at),
        expiresAt: null,
        scopeTitle: t.faqGrant,
        capSummary: t.faqCaps,
        signer: g.signer ?? t.signer,
        validUntil: null,
      })),
      ...signed.rows.map((g) => {
        const daily = typeof g.limits.dailyLimit === 'number' ? g.limits.dailyLimit : null
        const budget = typeof g.limits.monthlyBudgetUsd === 'number' ? g.limits.monthlyBudgetUsd : null
        const caps = daily !== null && budget !== null ? null : JSON.stringify(g.limits) === '{}' ? t.noCaps : JSON.stringify(g.limits)
        const platform = g.scope_key.toLowerCase()
        return {
          id: g.id,
          scope: scopeOf[g.action] ?? 'social_publish',
          channels: [platform],
          ...(daily !== null ? { dailyLimit: daily } : {}),
          ...(budget !== null ? { monthlyBudgetUsd: budget } : {}),
          capsNote: caps,
          status: g.status.toLowerCase(),
          signerId: g.signed_by,
          signerName: g.signer ?? t.signer,
          signedAt: iso(g.signed_at),
          expiresAt: iso(g.valid_until),
          scopeTitle: `${g.action} · ${g.scope_key}`,
          capSummary: caps ?? `${daily} / ${budget} USD`,
          signer: g.signer ?? t.signer,
          validUntil: iso(g.valid_until),
        }
      }),
    ]

    const manage = access.manage_grants
    const faqActive = faq.rows.some((g) => g.active)
    // L2 only while something may run without a person: a live authorization that no stop switch covers.
    const live = await tx.query<{ auto: boolean }>(
      `SELECT ($2::boolean AND app_automation_paused_by($1::uuid, 'social.reply_comment') IS NULL)
           OR EXISTS (SELECT 1 FROM autopilot_grant g
                       WHERE g.tenant_id = $1::uuid AND g.status = 'ACTIVE' AND now() BETWEEN g.valid_from AND g.valid_until
                         AND app_automation_paused_by($1::uuid, g.action) IS NULL) AS auto`,
      [session.tenantId, faqActive],
    )
    // A person's decisions: replies approved in the queue or the inbox, and approval requests; rejections reset the run.
    const counts = await tx.query<{ passes: number; minutes: number | null }>(
      `WITH rejected AS (
         SELECT created_at AS at FROM audit_log WHERE tenant_id = $1::uuid AND action = 'social.reply.rejected'
         UNION ALL SELECT decided_at FROM approval_request WHERE tenant_id = $1::uuid AND status = 'REJECTED'
       ), approved AS (
         SELECT approved_at AS at, received_at AS asked FROM social_interaction
          WHERE tenant_id = $1::uuid AND approved_at IS NOT NULL AND NOT auto_replied
         UNION ALL SELECT decided_at, created_at FROM approval_request WHERE tenant_id = $1::uuid AND status = 'APPROVED'
       )
       SELECT (SELECT count(*)::int FROM approved WHERE at > coalesce((SELECT max(at) FROM rejected), '-infinity')) AS passes,
              (SELECT round(avg(extract(epoch FROM at - asked)) / 60)::int FROM approved) AS minutes`,
      [session.tenantId],
    )
    const level = live.rows[0]?.auto === true ? 'L2' : 'L1'
    return {
      access: {
        actorRole: access.role === 'OWNER' ? 'owner' : access.role === 'ADMIN' ? 'admin' : access.role === 'VIEWER' ? 'viewer' : 'member',
        canManageGrants: manage,
        canApproveWorkflows: manage,
      },
      // The general form cannot be signed: no service enforces its channels, caps or validity.
      signingAvailable: false,
      faqSignable: manage && !faqActive,
      stepUpRequired: factor.rows.length > 0,
      grants,
      autonomy: {
        currentTier: level,
        currentLevel: level,
        recommendedLevel: null,
        recommendationAvailable: false,
        // Zero: there is no undo window to advertise
        firstReplyUndoWindowMinutes: 0,
        metrics: {
          consecutivePassCount: counts.rows[0]?.passes ?? 0,
          zeroBlockDays: null,
          avgReviewMinutes: counts.rows[0]?.minutes ?? null,
        },
      },
      // No automated first reply is produced, so there is never a buffered one to withdraw.
      firstReplyWindow: { enabled: false, items: [] },
    }
  })
}

/** The tenant's one FAQ authorization approved these; without it they wait for a person again. */
export async function returnUndeliveredFaqReplies(tx: Tx, tenantId: string): Promise<void> {
  await tx.query(
    `UPDATE social_interaction SET status = 'DRAFTED', approved_at = NULL, approved_by = NULL, auto_replied = false, updated_at = now()
      WHERE tenant_id = $1::uuid AND status = 'APPROVED' AND auto_replied AND delivered_at IS NULL`,
    [tenantId],
  )
}

/** Revoking stops the automation at once, including what it queued but has not delivered. */
export async function revokeStandingGrant(db: Db, session: AdminSession, id: string): Promise<{ outcome: ApprovalOutcome; receiptId?: string }> {
  return db.asTenant(memberCtx(session), async (tx) => {
    if (!(await readAccess(tx, session)).manage_grants) return { outcome: 'forbidden' }
    const signed = (
      await tx.query<{ status: string }>('SELECT status FROM autopilot_grant WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE', [session.tenantId, id])
    ).rows[0]
    if (signed) {
      if (signed.status !== 'ACTIVE') return { outcome: 'conflict' }
      await tx.query(`UPDATE autopilot_grant SET status = 'REVOKED', revoked_at = now(), revoked_by = $3::uuid WHERE tenant_id = $1::uuid AND id = $2::uuid`, [
        session.tenantId,
        id,
        session.userId,
      ])
      await tx.query(
        `UPDATE social_post SET status = 'CANCELLED', cancel_reason = 'GRANT_ENDED'
          WHERE tenant_id = $1::uuid AND autopilot_grant_id = $2::uuid AND status IN ('GATE_PASSED', 'SCHEDULED')`,
        [session.tenantId, id],
      )
      return { outcome: 'ok', receiptId: await audit(tx, session, 'automation.grant_revoked', 'autopilot_grant', id, {}) }
    }

    const faq = (
      await tx.query<{ active: boolean }>(
        'SELECT standing_grant_active AS active FROM social_autoreply_grant WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE',
        [session.tenantId, id],
      )
    ).rows[0]
    if (!faq) return { outcome: 'not_found' }
    if (!faq.active) return { outcome: 'conflict' }
    await tx.query('UPDATE social_autoreply_grant SET standing_grant_active = false, updated_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid', [
      session.tenantId,
      id,
    ])
    await returnUndeliveredFaqReplies(tx, session.tenantId)
    return { outcome: 'ok', receiptId: await audit(tx, session, 'social.autoreply_grant.revoke', 'social_autoreply_grant', id, {}) }
  })
}
