// The one path of a metered text task (A5-03, A5-08, A5-09, A5-10, A5-12, H1-16): resolve the model, reserve credits under
// the request key, call once, record and bill every answer at its real usage, release the hold when nothing was billed.
// Extracted from the editor AI edit, which uses it too. There is no second charging path.
import { randomUUID } from 'node:crypto'
import { redactPiiPayload, restorePiiPayload } from '@platform/ai-gateway/pii'
import { AppError, type DataLevel, type ModelGateway, type ModelRequest, type ModelResponse, type Permission } from '@platform/core'
import type { Db } from '@platform/db'
import type { RoutingTaskKey } from '@/app/settings/model/routing/task-routing-matrix-model'
import type { AiFallbackReason, MeteredTextStatus } from '@/lib/ai-types'
import {
  type BilledCall,
  type CostConfirmation,
  chargeModelCall,
  checkModelCall,
  listCostMicros,
  type ModelCharge,
  readTextPrice,
  releaseModelCall,
  reserveModelCall,
  type Shortfall,
  type Tokens,
  workspaceSuspended,
} from './ai-credits.ts'
import type { PageSession } from './pages.ts'
import { type CallableModel, type Env, type ResolvedModels, resolveModels } from './platform-model-routing.ts'
import { readCandidatePrice } from './task-price.ts'

export type { AiFallbackReason, MeteredTextStatus }

/** A provider answer that reported token usage, so it is billed whether or not it can be used (A5-12) */
export type Answered = Pick<ModelResponse, 'endpointKey' | 'usage' | 'costMicrosUsd' | 'promptVersion' | 'callId' | 'usedFallback'>

export interface PromptSpec {
  readonly systemPrompt: string
  readonly schemaName: string
  readonly promptVersion: string
}

export interface MeteredTextTask extends PromptSpec {
  /** the page states "up to" before the click: never charge more than was reserved */
  readonly chargeWithinStated?: boolean
  /** stored on the model call and on the charge */
  readonly code: string
  /** which of the merchant's model choices answers */
  readonly route: RoutingTaskKey
  readonly dataLevel: DataLevel
  /** the member needs write access to this */
  readonly permission: Permission
  readonly auditAction: string
  readonly targetType: string
}

// A placeholder the model altered or made up: none may reach the page, unless the merchant's own text already reads like that
const PLACEHOLDER_REMNANT_RE = /PII[\s_-]*(?:EMAIL|PHONE|WECHAT|PERSON)[\s_-]*\d*|\[\[\s*(?:EMAIL|PHONE|WECHAT|PERSON)[\s_-]*\d+/gi

/** OpenAI-compatible structured output client for the resolved models; the next one is tried when a call fails. */
export function createModelGateway(
  { baseUrl, apiKey, candidates }: Extract<ResolvedModels, { ok: true }>,
  onRejected: ((answer: Answered) => void) | undefined,
  prompt: PromptSpec,
): ModelGateway {
  const url = `${baseUrl}/chat/completions`
  async function call<T>(request: ModelRequest, { model, endpointKey }: CallableModel, usedFallback: boolean): Promise<ModelResponse<T>> {
    // H1-14: personal data goes out as placeholders only; the map lives in this call and is never stored or logged
    const { sanitized, map } = redactPiiPayload(request.variables)
    const body = {
      model,
      temperature: 0.2,
      max_tokens: request.maxOutputTokens ?? 1200,
      response_format: request.outputSchema
        ? { type: 'json_schema', json_schema: { name: prompt.schemaName, strict: true, schema: request.outputSchema } }
        : { type: 'json_object' },
      messages: [
        { role: 'system', content: prompt.systemPrompt },
        { role: 'user', content: JSON.stringify(sanitized) },
      ],
    }
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      // A provider that never answers would otherwise keep the request, and the credits reserved for it, open; two in a row stay under the 120 s of the proxy
      signal: AbortSignal.timeout(Number(process.env.AI_GATEWAY_TIMEOUT_MS) || 45_000),
    })
    if (!res.ok) {
      throw new AppError('external_unavailable', `ai-gateway HTTP ${res.status}`)
    }
    const payload = (await res.json()) as {
      id?: string
      choices?: { message?: { content?: string } }[]
      usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } }
    }
    const inputTokens = Math.max(0, Math.trunc(payload.usage?.prompt_tokens ?? 0))
    const outputTokens = Math.max(0, Math.trunc(payload.usage?.completion_tokens ?? 0))
    const cachedTokens = Math.max(0, Math.trunc(payload.usage?.prompt_tokens_details?.cached_tokens ?? 0))
    // 默认按公开保守费率估算（若上游未返账单），真实网关实例可覆盖 costMicrosUsd
    const costMicrosUsd = Math.max(0, Math.ceil((inputTokens * 500_000 + outputTokens * 1_500_000) / 1_000_000))
    const answered: Answered = {
      endpointKey,
      usedFallback,
      usage: { inputTokens, outputTokens, cachedTokens },
      costMicrosUsd,
      promptVersion: prompt.promptVersion,
      callId: payload.id && /^[0-9a-f-]{36}$/i.test(payload.id) ? payload.id : randomUUID(),
    }
    try {
      const content = payload.choices?.[0]?.message?.content
      if (typeof content !== 'string') throw new AppError('validation_failed', 'empty model response')
      const output = restorePiiPayload(JSON.parse(content) as unknown, map)
      const typed = JSON.stringify(request.variables)
      if (
        JSON.stringify(output)
          .match(PLACEHOLDER_REMNANT_RE)
          ?.some((remnant) => !typed.includes(remnant))
      ) {
        throw new AppError('validation_failed', 'model output altered a placeholder')
      }
      return { ...answered, output: output as T }
    } catch (error) {
      if (inputTokens + outputTokens > 0) onRejected?.(answered)
      throw error instanceof SyntaxError ? new AppError('validation_failed', 'model output was not valid JSON') : error
    }
  }
  return {
    async invoke<T = unknown>(request: ModelRequest): Promise<ModelResponse<T>> {
      let failure: unknown
      for (const [i, candidate] of candidates.entries()) {
        try {
          return await call<T>(request, candidate, i > 0)
        } catch (error) {
          failure = error
        }
      }
      throw failure
    },
  }
}

/** Records and bills every answer of one request: the rejected ones and, if there is one, the accepted last one */
async function recordTenantAiCall(
  db: Db,
  session: PageSession,
  task: MeteredTextTask,
  targetId: string,
  info: {
    answers: readonly Answered[]
    accepted: boolean
    /** the accepted answer was then refused by review */
    refused?: boolean
    latencyMs: number
    idempotencyKey: string
    holdId: string | undefined
    /** the member confirmed the server's estimate, which the charge then stays within */
    confirmed?: boolean
    auditMetadata?: Readonly<Record<string, string>> | undefined
  },
  bill: boolean,
): Promise<{ modelCallId: string | null; capped: boolean; charge: ModelCharge | null }> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const billed: BilledCall[] = []
    for (const [i, answer] of info.answers.entries()) {
      const ok = info.accepted && i === info.answers.length - 1
      const idempotencyKey = i === 0 ? info.idempotencyKey : `${info.idempotencyKey}#${i + 1}`
      const ep = await tx.query<{ id: string }>(`SELECT id FROM model_endpoint WHERE key = $1 LIMIT 1`, [answer.endpointKey])
      const endpointId = ep.rows[0]?.id
      // The published supplier price is the cost of record; the gateway's figure is only an estimate
      const listed = await listCostMicros(tx, session.tenantId, answer.endpointKey, answer.usage)
      const costMicros = listed === undefined ? Math.max(0, Math.trunc(answer.costMicrosUsd)) : Number(listed)
      let modelCallId: string | null = null
      if (endpointId) {
        const call = await tx.query<{ id: string }>(
          `INSERT INTO model_call (
             tenant_id, endpoint_id, task_key, data_level, prompt_version,
             input_tokens, output_tokens, cached_input_tokens, cost_micros,
             latency_ms, status, idempotency_key
           ) VALUES ($1, $2, $11, $12, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id`,
          [
            session.tenantId,
            endpointId,
            answer.promptVersion,
            Math.max(0, Math.trunc(answer.usage.inputTokens)),
            Math.max(0, Math.trunc(answer.usage.outputTokens)),
            Math.max(0, Math.trunc(answer.usage.cachedTokens)),
            costMicros,
            Math.max(0, Math.trunc(info.latencyMs)),
            ok ? (answer.usedFallback ? 'FALLBACK_OK' : 'OK') : 'ERROR',
            idempotencyKey,
            task.code,
            task.dataLevel,
          ],
        )
        modelCallId = call.rows[0]?.id ?? null
      }
      billed.push({ endpointKey: answer.endpointKey, ...answer.usage, idempotencyKey, modelCallId, taskKey: task.code, blocked: !ok || info.refused === true })
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1, 'USER', $2, $4, $5, $6::uuid, $3::jsonb)`,
        [
          session.tenantId,
          session.userId,
          JSON.stringify({
            ...info.auditMetadata,
            callId: answer.callId,
            endpointKey: answer.endpointKey,
            costMicrosUsd: costMicros,
            inputTokens: answer.usage.inputTokens,
            outputTokens: answer.usage.outputTokens,
          }),
          task.auditAction,
          task.targetType,
          targetId,
        ],
      )
    }
    const { capped, charge } = bill
      ? await chargeModelCall(tx, session, billed, info.holdId, { withinAmount: task.chargeWithinStated === true || info.confirmed === true })
      : { capped: false, charge: null }
    return { modelCallId: info.accepted ? (billed.at(-1)?.modelCallId ?? null) : null, capped, charge }
  })
}

export interface MeteredTextInput<T> {
  readonly db: Db | null
  readonly session: PageSession
  readonly task: MeteredTextTask
  /** the record the call is about, for the audit log */
  readonly targetId: string
  /** further facts about the request for the audit entry */
  readonly auditMetadata?: Readonly<Record<string, string>>
  /** the most this call can use; reserved before the provider is called */
  readonly worstCase: Tokens
  /** one key per request: a repeated key is never called or charged a second time */
  readonly idempotencyKey: string
  readonly confirmedMicros?: string
  /** the "up to" shown to the member: nothing is called or charged above it */
  readonly statedMicros?: string
  /** an injected gateway; otherwise the configured provider */
  readonly gateway?: ModelGateway | null
  readonly bill?: boolean
  readonly env?: Env
  /** builds the request, calls the gateway once and validates the answer; throwing rejects the answer */
  readonly run: (gateway: ModelGateway) => Promise<T>
  /** whether the program's review will refuse this answer, so that its charge is marked as blocked */
  readonly isBlocked?: (value: T) => boolean
}

export type MeteredTextResult<T> =
  /** nothing was called or charged */
  | { readonly status: 'unavailable'; readonly reason: AiFallbackReason; readonly confirm?: CostConfirmation; readonly shortfall?: Shortfall }
  | {
      readonly status: 'ok'
      readonly value: T
      readonly answer: Answered
      readonly modelCallId: string | null
      readonly capped: boolean
      readonly charge: ModelCharge | null
    }
  /** called, but nothing usable came back; `charge` is what the unusable answers cost */
  | { readonly status: 'failed'; readonly reason: AiFallbackReason; readonly detail: string; readonly charge: ModelCharge | null }

export async function runMeteredTextTask<T>(input: MeteredTextInput<T>): Promise<MeteredTextResult<T>> {
  const { task, idempotencyKey } = input
  let gateway = input.gateway
  const memberCtx = { tenantId: input.session.tenantId, userId: input.session.userId, actor: 'MEMBER' } as const
  let holdId: string | undefined
  let confirmed = false
  let unavailable: AiFallbackReason = 'no_credentials'
  let confirm: CostConfirmation | undefined
  let shortfall: Shortfall | undefined
  const rejected: Answered[] = []
  const onRejected = (answer: Answered) => rejected.push(answer)
  // before anything else, whether or not the call is billed
  if (input.db && (await input.db.asTenant(memberCtx, (tx) => workspaceSuspended(tx, input.session.tenantId))))
    return { status: 'unavailable', reason: 'workspace_suspended' }
  if (gateway === undefined) {
    const resolved = await resolveModels(input.db, input.session, task.route, input.env, task.dataLevel)
    gateway = resolved.ok ? createModelGateway(resolved, onRejected, task) : null
    if (!resolved.ok && resolved.reason !== 'no_credentials') unavailable = 'model_not_allowed'
    if (resolved.ok && input.bill && input.db) {
      const reserved = await input.db.asTenant(memberCtx, (tx) =>
        reserveModelCall(tx, input.session, {
          endpointKeys: resolved.candidates.map((c) => c.endpointKey),
          worstCase: input.worstCase,
          idempotencyKey,
          taskKey: task.code,
          permission: task.permission,
          ...(input.confirmedMicros ? { confirmedMicros: input.confirmedMicros } : {}),
          ...(input.statedMicros ? { statedMicros: input.statedMicros } : {}),
        }),
      )
      if ('refused' in reserved) {
        gateway = null
        unavailable = reserved.refused
        confirm = reserved.confirm
        shortfall = reserved.shortfall
      } else {
        holdId = reserved.holdId
        confirmed = reserved.confirmed
        const candidates = resolved.candidates.filter((c) => reserved.endpointKeys.includes(c.endpointKey))
        gateway = createModelGateway({ ...resolved, candidates }, onRejected, task)
      }
    }
  }
  if (!gateway) return { status: 'unavailable', reason: unavailable, ...(confirm ? { confirm } : {}), ...(shortfall ? { shortfall } : {}) }

  const startedAt = Date.now()
  let meta: Answered | null = null
  let recording = false
  const record = async (answers: readonly Answered[], accepted: boolean, refused = false) => {
    if (!input.db) return { modelCallId: null, capped: false, charge: null }
    recording = true
    return recordTenantAiCall(
      input.db,
      input.session,
      task,
      input.targetId,
      {
        answers,
        accepted,
        refused,
        latencyMs: Date.now() - startedAt,
        idempotencyKey,
        holdId,
        confirmed,
        auditMetadata: input.auditMetadata,
      },
      input.bill === true,
    )
  }
  const inner = gateway
  const watched: ModelGateway = {
    async invoke<R = unknown>(request: ModelRequest): Promise<ModelResponse<R>> {
      const response = await inner.invoke<R>(request)
      meta = response
      return response
    },
  }

  try {
    const value = await input.run(watched)
    const answer: Answered = (meta as Answered | null) ?? {
      endpointKey: 'unknown',
      costMicrosUsd: 0,
      usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 },
      promptVersion: task.promptVersion,
      callId: randomUUID(),
      usedFallback: false,
    }
    const { modelCallId, capped, charge } = await record([...rejected, answer], true, input.isBlocked?.(value) === true)
    return { status: 'ok', value, answer, modelCallId, capped, charge }
  } catch (err) {
    // Nothing usable came back, but every answer that reported usage is still billed
    const answers = meta ? [...rejected, meta as Answered] : rejected
    let charge: ModelCharge | null = null
    if (!recording && answers.length > 0 && input.db) charge = (await record(answers, false)).charge
    const reservedHold = holdId
    if (input.db && reservedHold) await input.db.asTenant(memberCtx, (tx) => releaseModelCall(tx, input.session.tenantId, reservedHold))
    const appErr = err instanceof AppError ? err : null
    // 23514: the wallet would go below zero when charging
    const reason: AiFallbackReason =
      appErr?.code === 'insufficient_balance' || appErr?.code === 'budget_exceeded' || (err as { code?: unknown }).code === '23514'
        ? 'insufficient_balance'
        : charge
          ? 'output_rejected'
          : 'gateway_error'
    return { status: 'failed', reason, detail: appErr ? appErr.message : String(err), charge }
  }
}

/** The same conditions as runMeteredTextTask, without reserving or calling anything */
/** The estimate behind "up to": the request is built again at the click, so the stated amount leaves it some room */
export const statedTokens = (tokens: Tokens): Tokens => ({ ...tokens, inputTokens: tokens.inputTokens + 500 })

export async function readMeteredTextStatus(db: Db, session: PageSession, task: MeteredTextTask, worstCase: Tokens, env?: Env): Promise<MeteredTextStatus> {
  const off = (state: MeteredTextStatus['state']): MeteredTextStatus => ({ state, upTo: null, price: null })
  const memberReadCtx = { tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true } as const
  if (await db.asTenant(memberReadCtx, (tx) => workspaceSuspended(tx, session.tenantId))) return off('workspace_suspended')
  const resolved = await resolveModels(db, session, task.route, env, task.dataLevel)
  if (!resolved.ok) return off(resolved.reason === 'no_credentials' ? 'no_model' : 'not_allowed')
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const endpointKeys = resolved.candidates.map((c) => c.endpointKey)
    const found = await readCandidatePrice(tx, endpointKeys)
    const wallet = await tx.query<{ ok: boolean }>(`SELECT app_member_can(app_tenant_id(), 'wallet.manage', 'write') AS ok`)
    const canTopUp = wallet.rows[0]?.ok === true
    const price = found ? { inputUsdMicrosPerMtok: String(found.inputUsdMicrosPerMtok), outputUsdMicrosPerMtok: String(found.outputUsdMicrosPerMtok) } : null
    const check = await checkModelCall(tx, session, { endpointKeys, worstCase, permission: task.permission })
    if ('refused' in check) {
      if (check.refused === 'read_only') return off('read_only')
      if (!price || check.refused === 'price_unavailable') return off('no_price')
      const short = check.shortfall
      const needed = short && short.neededMicros !== null ? { needed: { amountMicros: String(short.neededMicros), currency: short.currency } } : {}
      return { state: check.short === 'budget' ? 'over_budget' : 'no_credits', upTo: null, price, canTopUp, ...needed }
    }
    let backup: MeteredTextStatus['backup']
    for (const key of endpointKeys.slice(1)) {
      const other = await readTextPrice(tx, [key])
      if (!other || !found) continue
      if (other.inputUsdMicrosPerMtok > found.inputUsdMicrosPerMtok || other.outputUsdMicrosPerMtok > found.outputUsdMicrosPerMtok)
        backup = { inputUsdMicrosPerMtok: String(other.inputUsdMicrosPerMtok), outputUsdMicrosPerMtok: String(other.outputUsdMicrosPerMtok) }
    }
    return { state: 'ready', upTo: { amountMicros: String(check.worst), currency: check.currency }, price, canTopUp, ...(backup ? { backup } : {}) }
  })
}
