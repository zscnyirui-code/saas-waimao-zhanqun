import type { Actor, FactRecord, ResolvableFact, TenantContext } from '@platform/core'
import { createPlatformBackendRuntime, type PlatformBackendRuntime } from '@platform/orchestration'

export const BENCHMARK_TODAY = '2026-11-28'
export const BENCHMARK_NOW_ISO = '2026-11-28T09:00:00.000Z'

export function deterministicUuid(seed: number): string {
  const hex = seed.toString(16).padStart(12, '0')
  return `00000000-0000-4000-8000-${hex}`
}

export function createDeterministicRuntime(initialIso = BENCHMARK_NOW_ISO): {
  readonly runtime: PlatformBackendRuntime
  readonly advanceMs: (ms: number) => void
  readonly nowIso: () => string
  readonly nowMs: () => number
} {
  let currentMs = Date.parse(initialIso)
  const runtime = createPlatformBackendRuntime({
    now: () => new Date(currentMs),
  })
  return {
    runtime,
    advanceMs: (ms: number) => {
      currentMs += ms
    },
    nowIso: () => new Date(currentMs).toISOString(),
    nowMs: () => currentMs,
  }
}

export async function registerMerchantTenant(
  runtime: PlatformBackendRuntime,
  opts: {
    readonly email: string
    readonly userId: string
    readonly tenantName: string
    readonly tenantSlug: string
    readonly ip?: string
  },
): Promise<{
  readonly tenantId: string
  readonly ownerUserId: string
  readonly ownerCtx: TenantContext
  readonly trustLevel: 'T0' | 'T1' | 'T2'
}> {
  const ip = opts.ip ?? '203.0.113.10'
  const otp = await runtime.tenancy.requestLoginOtp({ email: opts.email, ip })
  const otpValue = otp.codeForLocalDevOnly ?? ''
  const reg = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otpValue,
    userId: opts.userId,
    tenantName: opts.tenantName,
    tenantSlug: opts.tenantSlug,
    idempotencyKey: `launch-reg-${opts.tenantSlug}-${opts.userId}`,
    ip,
  })
  const ownerCtx = runtime.tenancy.switchTenantContext({
    userId: opts.userId,
    targetTenantId: reg.tenant.id,
    requestId: `launch-ctx-${opts.userId}`,
  })
  return {
    tenantId: reg.tenant.id,
    ownerUserId: reg.owner.userId,
    ownerCtx,
    trustLevel: reg.tenant.trustLevel,
  }
}

export async function confirmFactRecord(
  runtime: PlatformBackendRuntime,
  input: {
    readonly tenantId: string
    readonly userId: string
    readonly subjectType: FactRecord['subjectType']
    readonly subjectId: string | null
    readonly attributeKey: string
    readonly value: FactRecord['value']
    readonly confirmedAtIso: string
    readonly riskLevel?: FactRecord['riskLevel']
    readonly validUntil?: string | null
  },
): Promise<FactRecord> {
  const aiActor: Actor = { type: 'AI', id: 'intake.extract' }
  const humanActor: Actor = { type: 'USER', id: input.userId }
  const draft = await runtime.catalogFacts.createCandidateFact({
    tenantId: input.tenantId,
    actor: aiActor,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    attributeKey: input.attributeKey,
    value: input.value,
    riskLevel: input.riskLevel ?? 'LOW',
    sourceKind: 'MERCHANT_INPUT',
    validUntil: input.validUntil ?? null,
  })
  const { confirmed } = await runtime.catalogFacts.confirmFact({
    tenantId: input.tenantId,
    actor: humanActor,
    factId: draft.id,
    confirmedAtIso: input.confirmedAtIso,
  })
  return confirmed
}

export function toResolvableFactMap(facts: ReadonlyMap<string, FactRecord>): Map<string, ResolvableFact> {
  const out = new Map<string, ResolvableFact>()
  for (const [id, rec] of facts) {
    out.set(id, {
      status: rec.status,
      valid_until: rec.validUntil,
      value: rec.value,
    })
  }
  return out
}
