// E3 外部支付回调验签网关（仅接受 webhookApiDomain 上的 POST /webhooks/payment，先验签与反卡号检查再幂等入账）。

import { AppError } from '@platform/core'
import type { PlatformBackendRuntime } from '@platform/orchestration'
import { dispatchTenantWebhooksForEvent } from '../../../packages/db-repositories/src/tenant-webhook-dispatch.ts'
import { jsonResponse, readBoundedBody, sha256Hex } from './http.ts'
import type { StorefrontPgEdgeConfig } from './types.ts'

type IngestableStatus = 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'DISPUTED'
const INGESTABLE_STATUSES = new Set<IngestableStatus>(['PROCESSING', 'SUCCEEDED', 'FAILED', 'DISPUTED'])

const runtimePgEdgeRegistry = new WeakMap<PlatformBackendRuntime, StorefrontPgEdgeConfig>()

export function registerRuntimePgEdge(runtime: PlatformBackendRuntime, pgEdge: StorefrontPgEdgeConfig): void {
  runtimePgEdgeRegistry.set(runtime, pgEdge)
}

export function lookupRuntimePgEdge(runtime: PlatformBackendRuntime): StorefrontPgEdgeConfig | undefined {
  return runtimePgEdgeRegistry.get(runtime)
}

function resolveReportedStatus(parsed: Record<string, unknown>, fallbackStatus: string): IngestableStatus | null {
  if (typeof parsed.reportedStatus === 'string' && INGESTABLE_STATUSES.has(parsed.reportedStatus as IngestableStatus)) {
    return parsed.reportedStatus as IngestableStatus
  }
  if (INGESTABLE_STATUSES.has(fallbackStatus as IngestableStatus)) {
    return fallbackStatus as IngestableStatus
  }
  return null
}

export async function handlePaymentWebhookRequest(ctx: {
  readonly request: Request
  readonly hostname: string
  readonly webhookApiDomain: string
  readonly runtime: PlatformBackendRuntime
  readonly maxJsonBodyBytes: number
  readonly pgEdge?: StorefrontPgEdgeConfig
}): Promise<Response> {
  const { request, hostname, webhookApiDomain, runtime, maxJsonBodyBytes } = ctx

  // E3：严格域隔离，仅在专属 webhookApiDomain 受理外部支付机构回调
  if (!webhookApiDomain || hostname !== webhookApiDomain) {
    return jsonResponse(
      403,
      {
        code: 'forbidden',
        message: 'Webhook endpoint is restricted to the webhook API domain',
      },
      { noindex: true },
    )
  }

  if (request.method.toUpperCase() !== 'POST') {
    return jsonResponse(405, { code: 'invalid_input', message: 'Method not allowed' }, { noindex: true })
  }

  const rawBody = await readBoundedBody(request, maxJsonBodyBytes)
  const signature = request.headers.get('x-webhook-signature') ?? ''

  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(rawBody) as Record<string, unknown>
  } catch {
    throw new AppError('invalid_input', 'Webhook payload must be a valid JSON object')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AppError('invalid_input', 'Webhook payload must be a valid JSON object')
  }

  // 核对金额用的 requestId 与入账用的 paymentRequestId 必须是同一张单，不一致一律拒收（不触达适配器与入账）
  if (typeof parsed.paymentRequestId === 'string' && parsed.paymentRequestId.trim() !== (typeof parsed.requestId === 'string' ? parsed.requestId.trim() : '')) {
    throw new AppError('invalid_input', 'Webhook paymentRequestId must equal requestId')
  }

  // 手续费前置校验：必须在适配器会话被推进之前拒收（否则会话 SUCCEEDED 而服务层拒收，造成“成功无流水”）。
  // 验签复用适配器同一个常量时间验签函数（与 handleWebhook 内部判定完全等价）；签名无效的回调仍交给适配器以 forbidden 拒收。
  if (runtime.adapters.payment.verifyWebhookSignature(rawBody, signature)) {
    const rawStatus = parsed.status
    const rawReported = parsed.reportedStatus
    const anySucceeded = rawStatus === 'SUCCEEDED' || rawReported === 'SUCCEEDED'
    // status=SUCCEEDED 而 reportedStatus 明确为 PROCESSING/FAILED/DISPUTED 的矛盾组合：拒收且不推进会话
    if (
      rawStatus === 'SUCCEEDED' &&
      typeof rawReported === 'string' &&
      INGESTABLE_STATUSES.has(rawReported as IngestableStatus) &&
      rawReported !== 'SUCCEEDED'
    ) {
      throw new AppError('validation_failed', 'status 与 reportedStatus 互相矛盾')
    }
    if (parsed.pspFeeMinor !== undefined) {
      const fee = parsed.pspFeeMinor
      if (typeof fee !== 'number' || !Number.isSafeInteger(fee) || fee < 0) {
        throw new AppError('validation_failed', 'pspFeeMinor 必须为非负整数')
      }
      if (anySucceeded && Number.isSafeInteger(parsed.amountMinor) && fee > (parsed.amountMinor as number)) {
        throw new AppError('validation_failed', 'pspFeeMinor 不得超过回调金额')
      }
    }
  }

  // 先过适配器 HMAC-SHA256 验签与零卡号/CVV/PAN 扫描
  const adapterResult = await runtime.adapters.payment.handleWebhook({
    rawBody,
    signature,
  })

  const eventId = typeof parsed.eventId === 'string' && parsed.eventId.trim().length > 0 ? parsed.eventId.trim() : await sha256Hex(rawBody)

  const paymentRequestId =
    typeof parsed.paymentRequestId === 'string' && parsed.paymentRequestId.trim().length > 0 ? parsed.paymentRequestId.trim() : adapterResult.requestId

  // 适配器拒绝（金额/币种不符、非法状态迁移）的回调不得入账；对 PSP 返回 200，免其重试
  if (!adapterResult.accepted && !adapterResult.deduplicated) {
    return jsonResponse(200, { ok: true, accepted: false, deduplicated: false, currentStatus: adapterResult.nextStatus }, { noindex: true })
  }

  const reportedStatus = resolveReportedStatus(parsed, adapterResult.nextStatus)
  if (!reportedStatus) {
    return jsonResponse(
      200,
      {
        ok: true,
        accepted: adapterResult.accepted,
        deduplicated: adapterResult.deduplicated,
        currentStatus: adapterResult.nextStatus,
      },
      { noindex: true },
    )
  }

  // status 报 FAILED 而 reportedStatus 报 SUCCEEDED 的组合不得入账
  if (reportedStatus === 'SUCCEEDED' && adapterResult.nextStatus !== 'SUCCEEDED') {
    return jsonResponse(200, { ok: true, accepted: false, deduplicated: false, currentStatus: adapterResult.nextStatus }, { noindex: true })
  }

  const amountMinor = typeof parsed.amountMinor === 'number' ? parsed.amountMinor : undefined
  const currency = typeof parsed.currency === 'string' ? parsed.currency : undefined
  const pspFeeMinor = typeof parsed.pspFeeMinor === 'number' ? parsed.pspFeeMinor : undefined

  const ingestResult = await runtime.tradePayments.ingestPaymentEvent({
    eventId,
    tenantId: adapterResult.tenantId,
    paymentRequestId,
    reportedStatus,
    ...(pspFeeMinor !== undefined ? { pspFeeMinor } : {}),
    ...(amountMinor !== undefined ? { amountMinor } : {}),
    ...(currency !== undefined ? { currency } : {}),
  })

  const deduplicated = ingestResult.deduplicated || adapterResult.deduplicated
  if (ingestResult.currentStatus === 'SUCCEEDED' && !deduplicated) {
    const effectivePgEdge = ctx.pgEdge ?? lookupRuntimePgEdge(runtime)
    if (effectivePgEdge) {
      void dispatchTenantWebhooksForEvent({
        db: effectivePgEdge.edgeDb,
        actorMode: 'public',
        tenantId: adapterResult.tenantId,
        eventType: 'payment.received',
        payload: {
          source: 'STOREFRONT_PSP_WEBHOOK',
          paymentRequestId,
          eventId,
          amountMinor: amountMinor ?? null,
          currency: currency ?? null,
          status: ingestResult.currentStatus,
        },
      }).catch(() => {})
    }
  }

  return jsonResponse(
    200,
    {
      ok: true,
      accepted: true,
      deduplicated,
      currentStatus: ingestResult.currentStatus,
    },
    { noindex: true },
  )
}
