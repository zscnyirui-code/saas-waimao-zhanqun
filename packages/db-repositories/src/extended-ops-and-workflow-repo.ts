// PKG-34 子模块 2：询盘事件与幂等通知（inquiry_event / notification_binding / notification）、
// 运营交付台（onboarding_project / checklist_item / time_entry）、工作流与人工审批（workflow_run / workflow_step / approval_request）、
// 模型网关准入策略与用量订阅（model_endpoint / model_policy / model_call / usage_record / subscription）。

import { AppError, NOTIFIABLE_EVENTS } from '@platform/core'
import type { Db } from '@platform/db'
import type { ExtendedPgRepositories, PgWorkflowRunRow } from './extended-sql-repos.ts'
import { assertNonEmptyText, assertUuidInput, insertAuditLog, isValidUuid, toJsonbParam } from './helpers.ts'

type OpsAndWorkflowSlice = Pick<
  ExtendedPgRepositories,
  | 'appendInquiryEventInDb'
  | 'listInquiryEventsFromDb'
  | 'upsertNotificationBindingInDb'
  | 'enqueueNotificationInDb'
  | 'upsertOnboardingAndChecklistByPlatform'
  | 'getTenantOnboardingFromDb'
  | 'startWorkflowRunInDb'
  | 'recordWorkflowStepAndApprovalInDb'
  | 'registerModelEndpointByPlatform'
  | 'registerModelPolicyByPlatform'
  | 'recordModelCallInDb'
  | 'incrementUsageAndUpsertSubscriptionByPlatform'
  | 'listTenantUsageRecordsFromDb'
>

interface SqlWorkflowRunRow {
  readonly id: string
  readonly tenant_id: string
  readonly workflow_key: PgWorkflowRunRow['workflowKey']
  readonly status: PgWorkflowRunRow['status']
  readonly cost_micros: number | string
  readonly budget_micros: number | string
  readonly idempotency_key: string | null
}

function mapWorkflowRunRow(row: SqlWorkflowRunRow): PgWorkflowRunRow {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    workflowKey: row.workflow_key,
    status: row.status,
    costMicros: Number(row.cost_micros),
    budgetMicros: Number(row.budget_micros),
    idempotencyKey: row.idempotency_key,
  }
}

function parseJsonbRecord(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    const parsed = JSON.parse(raw) as unknown
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  }
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  return {}
}

function inferActivityFromStage(
  stage: 'COLLECTING' | 'EXTRACTING' | 'CONFIRMING' | 'BUILDING' | 'QA' | 'LAUNCHED',
): 'MATERIAL_COLLECTION' | 'FACT_CONFIRMATION' | 'SITE_REVIEW' | 'QA' | 'SUPPORT' {
  switch (stage) {
    case 'COLLECTING':
      return 'MATERIAL_COLLECTION'
    case 'EXTRACTING':
    case 'CONFIRMING':
      return 'FACT_CONFIRMATION'
    case 'BUILDING':
      return 'SITE_REVIEW'
    case 'QA':
      return 'QA'
    case 'LAUNCHED':
      return 'SUPPORT'
  }
}

export function createExtendedOpsAndWorkflowRepositories(db: Db): OpsAndWorkflowSlice {
  const appendInquiryEventInDb: ExtendedPgRepositories['appendInquiryEventInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const inquiryId = assertUuidInput(input.inquiryId, 'inquiryId')
    const actorId = input.actorId === undefined || input.actorId === null ? null : assertUuidInput(input.actorId, 'actorId')
    const userId = input.actorType === 'USER' && actorId !== null ? actorId : null

    return db.asTenant({ tenantId, userId, actor: userId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const res = await tx.query<{ id: string; type: string }>(
        `INSERT INTO inquiry_event (tenant_id, inquiry_id, type, actor_type, actor_id, payload, created_at)
         VALUES (
           $1::uuid,
           $2::uuid,
           $3,
           $4,
           $5::uuid,
           $6::jsonb,
           GREATEST(
             clock_timestamp(),
             COALESCE(
               (SELECT max(created_at) + interval '1 microsecond' FROM inquiry_event WHERE tenant_id = $1::uuid AND inquiry_id = $2::uuid),
               clock_timestamp()
             )
           )
         )
         RETURNING id, type`,
        [tenantId, inquiryId, input.type, input.actorType, actorId, toJsonbParam(input.payload)],
      )
      const row = res.rows[0]
      if (!row) {
        throw new AppError('internal', 'failed to insert inquiry_event')
      }
      return {
        id: row.id,
        type: row.type,
      }
    })
  }

  const listInquiryEventsFromDb: ExtendedPgRepositories['listInquiryEventsFromDb'] = async (tenantId, inquiryId) => {
    const validTenantId = assertUuidInput(tenantId, 'tenantId')
    const validInquiryId = assertUuidInput(inquiryId, 'inquiryId')

    return db.asTenant({ tenantId: validTenantId, userId: null, actor: 'SYSTEM' }, async (tx) => {
      const res = await tx.query<{ id: string; type: string; payload: unknown }>(
        `SELECT id, type, payload
         FROM inquiry_event
         WHERE inquiry_id = $1::uuid
         ORDER BY created_at ASC, id ASC`,
        [validInquiryId],
      )
      return res.rows.map((row) => ({
        id: row.id,
        type: row.type,
        payload: parseJsonbRecord(row.payload),
      }))
    })
  }

  const upsertNotificationBindingInDb: ExtendedPgRepositories['upsertNotificationBindingInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const userId = assertUuidInput(input.userId, 'userId')
    const address = assertNonEmptyText(input.address, 'address')

    return db.asTenant({ tenantId, userId, actor: userId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const res = await tx.query<{ id: string; channel: string; address: string; verified_at: Date | string | null }>(
        `INSERT INTO notification_binding (tenant_id, user_id, channel, address)
         VALUES ($1::uuid, $2::uuid, $3, $4)
         ON CONFLICT (tenant_id, user_id, channel) DO UPDATE
           SET address = EXCLUDED.address,
               verified_at = CASE
                 WHEN notification_binding.address IS DISTINCT FROM EXCLUDED.address THEN NULL
                 ELSE notification_binding.verified_at
               END
         RETURNING id, channel, address, verified_at`,
        [tenantId, userId, input.channel, address],
      )
      const row = res.rows[0]
      if (!row) {
        throw new AppError('internal', 'failed to upsert notification_binding')
      }
      const verifiedAt =
        row.verified_at === null || row.verified_at === undefined
          ? null
          : row.verified_at instanceof Date
            ? row.verified_at.toISOString()
            : String(row.verified_at)
      return {
        id: row.id,
        channel: row.channel,
        address: row.address,
        verifiedAt,
      }
    })
  }

  const enqueueNotificationInDb: ExtendedPgRepositories['enqueueNotificationInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const userId = assertUuidInput(input.userId, 'userId')
    const templateKey = assertNonEmptyText(input.templateKey, 'templateKey')
    const dedupeKey = assertNonEmptyText(input.dedupeKey, 'dedupeKey')
    const { eventType } = input
    if (eventType !== undefined && !NOTIFIABLE_EVENTS.includes(eventType)) throw new AppError('invalid_input', '不是可通知的事件类型')

    return db.asTenant({ tenantId, userId, actor: userId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      // 0154 replaces the legacy tenant-wide unique constraint; inspect the same table this transaction writes.
      const shape = await tx.query(`SELECT 1 FROM pg_catalog.pg_constraint
        WHERE conrelid = 'notification'::regclass AND contype = 'u' AND conname = 'notification_dedupe_per_user'`)
      const perRecipient = shape.rows.length > 0
      if (perRecipient && input.channel !== 'IN_APP') {
        throw new AppError('invalid_input', 'only IN_APP notifications can be stored in the inbox')
      }

      const conflictKey = perRecipient ? 'tenant_id, user_id, dedupe_key' : 'tenant_id, dedupe_key'
      // 0154 同时新增 event_type 和按收件人去重的约束；旧库不引用新列，重投不改首条记录。
      const withEvent = perRecipient && eventType !== undefined
      const insertRes = await tx.query<{ id: string }>(
        `INSERT INTO notification (tenant_id, user_id, channel, template_key, payload, dedupe_key, status${withEvent ? ', event_type' : ''})
         VALUES ($1::uuid, $2::uuid, $3, $4, $5::jsonb, $6, ${perRecipient ? "'DELIVERED'" : 'DEFAULT'}${withEvent ? ', $7' : ''})
         ON CONFLICT (${conflictKey}) DO NOTHING
         RETURNING id`,
        [tenantId, userId, input.channel, templateKey, toJsonbParam(input.payload), dedupeKey, ...(withEvent ? [eventType] : [])],
      )
      const inserted = insertRes.rows[0]
      if (inserted) {
        return {
          notificationId: inserted.id,
          deduplicated: false,
        }
      }

      const existingRes = await tx.query<{ id: string }>(
        `SELECT id
         FROM notification
         WHERE tenant_id = $1::uuid AND dedupe_key = $2${perRecipient ? ' AND user_id = $3::uuid' : ''}`,
        perRecipient ? [tenantId, dedupeKey, userId] : [tenantId, dedupeKey],
      )
      const existing = existingRes.rows[0]
      if (!existing) {
        throw new AppError('internal', 'failed to resolve deduplicated notification row')
      }
      return {
        notificationId: existing.id,
        deduplicated: true,
      }
    })
  }

  const upsertOnboardingAndChecklistByPlatform: ExtendedPgRepositories['upsertOnboardingAndChecklistByPlatform'] = async (input) => {
    const staffId = assertUuidInput(input.staffId, 'staffId')
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const checklistKey = assertNonEmptyText(input.checklistKey, 'checklistKey')

    return db.asPlatform({ staffId, reason: input.reason, tenantId }, async (tx) => {
      const projRes = await tx.query<{ id: string; stage: string }>(
        `INSERT INTO onboarding_project (tenant_id, stage, consultant_id, launched_at)
         VALUES ($1::uuid, $2, $3::uuid, CASE WHEN $2 = 'LAUNCHED' THEN now() ELSE NULL END)
         ON CONFLICT (tenant_id) DO UPDATE
           SET stage = EXCLUDED.stage,
               consultant_id = EXCLUDED.consultant_id,
               launched_at = COALESCE(onboarding_project.launched_at, EXCLUDED.launched_at)
         RETURNING id, stage`,
        [tenantId, input.stage, staffId],
      )
      const projRow = projRes.rows[0]
      if (!projRow) {
        throw new AppError('internal', 'failed to upsert onboarding_project')
      }

      const itemRes = await tx.query<{ status: string }>(
        `INSERT INTO checklist_item (tenant_id, project_id, key, status, updated_by, updated_at)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid, now())
         ON CONFLICT (project_id, key) DO UPDATE
           SET status = EXCLUDED.status,
               updated_by = EXCLUDED.updated_by,
               updated_at = now()
         RETURNING status`,
        [tenantId, projRow.id, checklistKey, input.checklistStatus, staffId],
      )
      const itemRow = itemRes.rows[0]
      if (!itemRow) {
        throw new AppError('internal', 'failed to upsert checklist_item')
      }

      if (input.minutesWorked !== undefined) {
        await tx.query(
          `INSERT INTO time_entry (tenant_id, project_id, staff_user_id, minutes, activity, note)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4::int, $5, $6)`,
          [tenantId, projRow.id, staffId, input.minutesWorked, inferActivityFromStage(input.stage), input.reason.trim()],
        )
      }

      await insertAuditLog(tx, {
        tenantId,
        actor: { type: 'STAFF', id: staffId },
        action: 'onboarding.upsert',
        targetType: 'ONBOARDING_PROJECT',
        targetId: projRow.id,
        metadata: {
          stage: projRow.stage,
          checklistKey,
          checklistStatus: itemRow.status,
          minutesWorked: input.minutesWorked ?? null,
          reason: input.reason.trim(),
        },
      })

      return {
        projectId: projRow.id,
        stage: projRow.stage,
        checklistStatus: itemRow.status,
      }
    })
  }

  const getTenantOnboardingFromDb: ExtendedPgRepositories['getTenantOnboardingFromDb'] = async (tenantId) => {
    const validTenantId = assertUuidInput(tenantId, 'tenantId')

    return db.asTenant({ tenantId: validTenantId, userId: null, actor: 'SYSTEM' }, async (tx) => {
      const projRes = await tx.query<{ id: string; stage: string }>('SELECT id, stage FROM onboarding_project WHERE tenant_id = $1::uuid', [validTenantId])
      const projRow = projRes.rows[0]
      if (!projRow) {
        return null
      }

      const itemsRes = await tx.query<{ key: string; status: string }>(
        `SELECT key, status
         FROM checklist_item
         WHERE project_id = $1::uuid
         ORDER BY updated_at ASC, key ASC`,
        [projRow.id],
      )

      return {
        stage: projRow.stage,
        checklist: itemsRes.rows.map((row) => ({
          key: row.key,
          status: row.status,
        })),
      }
    })
  }

  const startWorkflowRunInDb: ExtendedPgRepositories['startWorkflowRunInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const workflowVersion = assertNonEmptyText(input.workflowVersion, 'workflowVersion')
    const idempotencyKey = assertNonEmptyText(input.idempotencyKey, 'idempotencyKey')
    const triggerParam = toJsonbParam(input.triggerInfo ?? {})

    return db.asTenant({ tenantId, userId: null, actor: 'SYSTEM' }, async (tx) => {
      const insertRes = await tx.query<SqlWorkflowRunRow>(
        `INSERT INTO workflow_run (tenant_id, workflow_key, workflow_version, trigger_info, budget_micros, idempotency_key)
         VALUES ($1::uuid, $2, $3, $4::jsonb, $5::bigint, $6)
         ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
         RETURNING id, tenant_id, workflow_key, status, cost_micros, budget_micros, idempotency_key`,
        [tenantId, input.workflowKey, workflowVersion, triggerParam, input.budgetMicros, idempotencyKey],
      )
      const inserted = insertRes.rows[0]
      if (inserted) {
        return {
          run: mapWorkflowRunRow(inserted),
          deduplicated: false,
        }
      }

      const existingRes = await tx.query<SqlWorkflowRunRow>(
        `SELECT id, tenant_id, workflow_key, status, cost_micros, budget_micros, idempotency_key
         FROM workflow_run
         WHERE tenant_id = $1::uuid AND idempotency_key = $2`,
        [tenantId, idempotencyKey],
      )
      const existing = existingRes.rows[0]
      if (!existing) {
        throw new AppError('internal', 'failed to resolve deduplicated workflow_run row')
      }
      return {
        run: mapWorkflowRunRow(existing),
        deduplicated: true,
      }
    })
  }

  const recordWorkflowStepAndApprovalInDb: ExtendedPgRepositories['recordWorkflowStepAndApprovalInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const runId = assertUuidInput(input.runId, 'runId')
    const stepKey = assertNonEmptyText(input.stepKey, 'stepKey')
    const userId =
      input.approval && isValidUuid(input.approval.requestedFromUserId) ? assertUuidInput(input.approval.requestedFromUserId, 'requestedFromUserId') : null

    return db.asTenant({ tenantId, userId, actor: userId ? 'MEMBER' : 'SYSTEM' }, async (tx) => {
      const stepRes = await tx.query<{ id: string }>(
        `INSERT INTO workflow_step (tenant_id, run_id, step_key, kind, status, attempt, started_at, finished_at)
         VALUES (
           $1::uuid,
           $2::uuid,
           $3,
           $4,
           $5,
           (SELECT (coalesce(max(attempt), 0) + 1)::int FROM workflow_step WHERE run_id = $2::uuid AND step_key = $3),
           now(),
           CASE WHEN $5 IN ('SUCCEEDED', 'FAILED', 'SKIPPED') THEN now() ELSE NULL END
         )
         RETURNING id`,
        [tenantId, runId, stepKey, input.kind, input.stepStatus],
      )
      const stepRow = stepRes.rows[0]
      if (!stepRow) {
        throw new AppError('internal', 'failed to insert workflow_step')
      }

      let approvalId: string | null = null
      if (input.approval) {
        const subjectId = assertUuidInput(input.approval.subjectId, 'approval.subjectId')
        const requestedFrom = assertUuidInput(input.approval.requestedFromUserId, 'approval.requestedFromUserId')
        const summaryZh = assertNonEmptyText(input.approval.summaryZh, 'approval.summaryZh')
        const expiresAtIso = assertNonEmptyText(input.approval.expiresAtIso, 'approval.expiresAtIso')

        // 0201_h2_workflow.sql 新增 step_id 列及复合外键 (tenant_id, step_id) -> workflow_step(tenant_id, id)；
        // 保留仅执行 0001–0006 基础迁移的旧库兼容，不引用不存在的列。
        const stepIdProbe = await tx.query<{ has_step_id: boolean }>(
          `SELECT EXISTS (
             SELECT 1
             FROM pg_catalog.pg_attribute
             WHERE attrelid = 'approval_request'::regclass
               AND attname = 'step_id'
               AND attnum > 0
               AND NOT attisdropped
           ) AS has_step_id`,
        )
        const hasStepId = stepIdProbe.rows[0]?.has_step_id === true

        const approvalRes = hasStepId
          ? await tx.query<{ id: string }>(
              `INSERT INTO approval_request (tenant_id, run_id, step_id, subject_type, subject_id, requested_from, channel, summary_zh, status, expires_at)
               VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::uuid, $6::uuid, $7, $8, 'PENDING', $9::timestamptz)
               RETURNING id`,
              [tenantId, runId, stepRow.id, input.approval.subjectType, subjectId, requestedFrom, input.approval.channel, summaryZh, expiresAtIso],
            )
          : await tx.query<{ id: string }>(
              `INSERT INTO approval_request (tenant_id, run_id, subject_type, subject_id, requested_from, channel, summary_zh, status, expires_at)
               VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6, $7, 'PENDING', $8::timestamptz)
               RETURNING id`,
              [tenantId, runId, input.approval.subjectType, subjectId, requestedFrom, input.approval.channel, summaryZh, expiresAtIso],
            )
        const approvalRow = approvalRes.rows[0]
        if (!approvalRow) {
          throw new AppError('internal', 'failed to insert approval_request')
        }
        approvalId = approvalRow.id

        await tx.query(
          `UPDATE workflow_run
           SET status = 'WAITING_APPROVAL'
           WHERE id = $1::uuid AND status IN ('QUEUED', 'RUNNING')`,
          [runId],
        )
      }

      return {
        stepId: stepRow.id,
        approvalId,
      }
    })
  }

  const registerModelEndpointByPlatform: ExtendedPgRepositories['registerModelEndpointByPlatform'] = async (input) => {
    const staffId = assertUuidInput(input.staffId, 'staffId')
    const endpointKey = assertNonEmptyText(input.key, 'key')
    const provider = assertNonEmptyText(input.provider, 'provider')
    const model = assertNonEmptyText(input.model, 'model')
    const baseUrl = assertNonEmptyText(input.baseUrl, 'baseUrl')
    const dataRegion = assertNonEmptyText(input.dataRegion, 'dataRegion')

    return db.asPlatform({ staffId, reason: input.reason }, async (tx) => {
      const res = await tx.query<{ id: string }>(
        `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data)
         VALUES ($1, $2, $3, $4, $5, $6, $7::boolean)
         ON CONFLICT (key) DO UPDATE
           SET provider = EXCLUDED.provider,
               model = EXCLUDED.model,
               base_url = EXCLUDED.base_url,
               hosting = EXCLUDED.hosting,
               data_region = EXCLUDED.data_region,
               allows_personal_data = EXCLUDED.allows_personal_data
         RETURNING id`,
        [endpointKey, provider, model, baseUrl, input.hosting, dataRegion, input.allowsPersonalData],
      )
      const row = res.rows[0]
      if (!row) {
        throw new AppError('internal', 'failed to register model_endpoint')
      }

      await insertAuditLog(tx, {
        tenantId: null,
        actor: { type: 'STAFF', id: staffId },
        action: 'model_endpoint.register',
        targetType: 'MODEL_ENDPOINT',
        targetId: row.id,
        metadata: {
          endpointKey,
          provider,
          dataRegion,
          allowsPersonalData: input.allowsPersonalData,
          reason: input.reason.trim(),
        },
      })

      return { endpointId: row.id }
    })
  }

  const registerModelPolicyByPlatform: ExtendedPgRepositories['registerModelPolicyByPlatform'] = async (input) => {
    const staffId = assertUuidInput(input.staffId, 'staffId')
    const taskKey = assertNonEmptyText(input.taskKey, 'taskKey')
    const primaryEndpointId = assertUuidInput(input.primaryEndpointId, 'primaryEndpointId')
    const hasFallbackArg = input.fallbackEndpointId !== undefined
    const fallbackEndpointId =
      input.fallbackEndpointId !== undefined && input.fallbackEndpointId !== null ? assertUuidInput(input.fallbackEndpointId, 'fallbackEndpointId') : null
    if (input.requiresCnConsent !== undefined && typeof input.requiresCnConsent !== 'boolean') {
      throw new AppError('invalid_input', 'requiresCnConsent must be a boolean')
    }
    if (input.requiresEligibility !== undefined && typeof input.requiresEligibility !== 'boolean') {
      throw new AppError('invalid_input', 'requiresEligibility must be a boolean')
    }
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
      throw new AppError('invalid_input', 'enabled must be a boolean')
    }
    const requiresCnConsent = input.requiresCnConsent ?? false
    const requiresEligibility = input.requiresEligibility ?? false
    const hasEnabledArg = input.enabled !== undefined
    const enabled = input.enabled ?? true

    return db.asPlatform({ staffId, reason: input.reason }, async (tx) => {
      const schemaProbe = await tx.query<{ has_route_key: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM pg_constraint
            WHERE conrelid = 'public.model_policy'::regclass
              AND contype = 'u'
              AND conname = 'model_policy_route_key'
         ) AS has_route_key`,
      )
      const hasRouteKey = schemaProbe.rows[0]?.has_route_key === true

      if (!hasRouteKey && (requiresCnConsent || requiresEligibility)) {
        throw new AppError('precondition_failed', 'model_policy conditional route columns require migration 0200')
      }

      const res = hasRouteKey
        ? await tx.query<{ id: string }>(
            `INSERT INTO model_policy (
               task_key,
               data_level,
               requires_cn_consent,
               requires_eligibility,
               primary_endpoint_id,
               fallback_endpoint_id,
               max_output_tokens,
               timeout_ms,
               enabled
             )
             VALUES ($1, $2, $3::boolean, $4::boolean, $5::uuid, $6::uuid, $7::int, $8::int, $9::boolean)
             ON CONFLICT (task_key, data_level, requires_cn_consent, requires_eligibility) DO UPDATE
               SET primary_endpoint_id = EXCLUDED.primary_endpoint_id,
                   fallback_endpoint_id = CASE WHEN $10::boolean THEN EXCLUDED.fallback_endpoint_id ELSE model_policy.fallback_endpoint_id END,
                   max_output_tokens = EXCLUDED.max_output_tokens,
                   timeout_ms = EXCLUDED.timeout_ms,
                   enabled = CASE WHEN $11::boolean THEN EXCLUDED.enabled ELSE model_policy.enabled END
             RETURNING id`,
            [
              taskKey,
              input.dataLevel,
              requiresCnConsent,
              requiresEligibility,
              primaryEndpointId,
              fallbackEndpointId,
              input.maxOutputTokens,
              input.timeoutMs,
              enabled,
              hasFallbackArg,
              hasEnabledArg,
            ],
          )
        : await tx.query<{ id: string }>(
            `INSERT INTO model_policy (
               task_key,
               data_level,
               primary_endpoint_id,
               fallback_endpoint_id,
               max_output_tokens,
               timeout_ms,
               enabled
             )
             VALUES ($1, $2, $3::uuid, $4::uuid, $5::int, $6::int, $7::boolean)
             ON CONFLICT (task_key, data_level) DO UPDATE
               SET primary_endpoint_id = EXCLUDED.primary_endpoint_id,
                   fallback_endpoint_id = CASE WHEN $8::boolean THEN EXCLUDED.fallback_endpoint_id ELSE model_policy.fallback_endpoint_id END,
                   max_output_tokens = EXCLUDED.max_output_tokens,
                   timeout_ms = EXCLUDED.timeout_ms,
                   enabled = CASE WHEN $9::boolean THEN EXCLUDED.enabled ELSE model_policy.enabled END
             RETURNING id`,
            [taskKey, input.dataLevel, primaryEndpointId, fallbackEndpointId, input.maxOutputTokens, input.timeoutMs, enabled, hasFallbackArg, hasEnabledArg],
          )

      const row = res.rows[0]
      if (!row) {
        throw new AppError('internal', 'failed to register model_policy')
      }

      await insertAuditLog(tx, {
        tenantId: null,
        actor: { type: 'STAFF', id: staffId },
        action: 'model_policy.register',
        targetType: 'MODEL_POLICY',
        targetId: row.id,
        metadata: {
          taskKey,
          dataLevel: input.dataLevel,
          primaryEndpointId,
          ...(hasFallbackArg ? { fallbackEndpointId } : {}),
          ...(hasRouteKey ? { requiresCnConsent, requiresEligibility } : {}),
          reason: input.reason.trim(),
        },
      })

      return { policyId: row.id }
    })
  }

  const recordModelCallInDb: ExtendedPgRepositories['recordModelCallInDb'] = async (input) => {
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const endpointId = assertUuidInput(input.endpointId, 'endpointId')
    const taskKey = assertNonEmptyText(input.taskKey, 'taskKey')
    const promptVersion = assertNonEmptyText(input.promptVersion, 'promptVersion')

    return db.asTenant({ tenantId, userId: null, actor: 'SYSTEM' }, async (tx) => {
      const res = await tx.query<{ id: string }>(
        `INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, input_tokens, output_tokens, cost_micros, status)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::int, $7::int, $8::bigint, $9)
         RETURNING id`,
        [tenantId, endpointId, taskKey, input.dataLevel, promptVersion, input.inputTokens, input.outputTokens, input.costMicros, input.status],
      )
      const row = res.rows[0]
      if (!row) {
        throw new AppError('internal', 'failed to record model_call')
      }
      return { callId: row.id }
    })
  }

  const incrementUsageAndUpsertSubscriptionByPlatform: ExtendedPgRepositories['incrementUsageAndUpsertSubscriptionByPlatform'] = async (input) => {
    const staffId = assertUuidInput(input.staffId, 'staffId')
    const tenantId = assertUuidInput(input.tenantId, 'tenantId')
    const periodDate = assertNonEmptyText(input.periodDate, 'periodDate')

    return db.asPlatform({ staffId, reason: input.reason, tenantId }, async (tx) => {
      if (input.subscription) {
        const plan = assertNonEmptyText(input.subscription.plan, 'subscription.plan')
        const periodStart = assertNonEmptyText(input.subscription.periodStart, 'subscription.periodStart')
        const periodEnd = assertNonEmptyText(input.subscription.periodEnd, 'subscription.periodEnd')

        await tx.query(
          `INSERT INTO subscription (tenant_id, plan, status, billing_entity, currency, setup_fee_minor, annual_fee_minor, period_start, period_end)
           VALUES ($1::uuid, $2, $3, $4, $5, 0, 0, $6::date, $7::date)
           ON CONFLICT (tenant_id) DO UPDATE
             SET plan = EXCLUDED.plan,
                 status = EXCLUDED.status,
                 billing_entity = EXCLUDED.billing_entity,
                 currency = EXCLUDED.currency,
                 period_start = EXCLUDED.period_start,
                 period_end = EXCLUDED.period_end`,
          [tenantId, plan, input.subscription.status, input.subscription.billingEntity, input.subscription.currency, periodStart, periodEnd],
        )
      }

      const usageRes = await tx.query<{ quantity: number | string }>(
        `INSERT INTO usage_record (tenant_id, meter, period_date, quantity)
         VALUES ($1::uuid, $2, $3::date, $4::bigint)
         ON CONFLICT (tenant_id, meter, period_date) DO UPDATE
           SET quantity = usage_record.quantity + EXCLUDED.quantity
         RETURNING quantity`,
        [tenantId, input.meter, periodDate, input.deltaQuantity],
      )
      const usageRow = usageRes.rows[0]
      if (!usageRow) {
        throw new AppError('internal', 'failed to increment usage_record')
      }
      const currentQuantity = Number(usageRow.quantity)

      await insertAuditLog(tx, {
        tenantId,
        actor: { type: 'STAFF', id: staffId },
        action: 'metering.increment',
        targetType: 'USAGE_RECORD',
        targetId: tenantId,
        metadata: {
          meter: input.meter,
          periodDate,
          deltaQuantity: input.deltaQuantity,
          currentQuantity,
          hasSubscriptionUpdate: Boolean(input.subscription),
          reason: input.reason.trim(),
        },
      })

      return { currentQuantity }
    })
  }

  const listTenantUsageRecordsFromDb: ExtendedPgRepositories['listTenantUsageRecordsFromDb'] = async (tenantId) => {
    const validTenantId = assertUuidInput(tenantId, 'tenantId')

    return db.asTenant({ tenantId: validTenantId, userId: null, actor: 'SYSTEM' }, async (tx) => {
      const res = await tx.query<{ meter: string; period_date: string; quantity: number | string }>(
        `SELECT meter, to_char(period_date, 'YYYY-MM-DD') AS period_date, quantity
         FROM usage_record
         ORDER BY period_date ASC, meter ASC`,
      )
      return res.rows.map((row) => ({
        meter: row.meter,
        periodDate: row.period_date,
        quantity: Number(row.quantity),
      }))
    })
  }

  return {
    appendInquiryEventInDb,
    listInquiryEventsFromDb,
    upsertNotificationBindingInDb,
    enqueueNotificationInDb,
    upsertOnboardingAndChecklistByPlatform,
    getTenantOnboardingFromDb,
    startWorkflowRunInDb,
    recordWorkflowStepAndApprovalInDb,
    registerModelEndpointByPlatform,
    registerModelPolicyByPlatform,
    recordModelCallInDb,
    incrementUsageAndUpsertSubscriptionByPlatform,
    listTenantUsageRecordsFromDb,
  }
}
