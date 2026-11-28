// E3 外部支付回调验签网关（仅接受 webhookApiDomain 上的 POST /webhooks/payment，先验签与反卡号检查再幂等入账）。

import { AppError } from '@platform/core'
import type { PlatformBackendRuntime } from '@platform/orchestration'
import { jsonResponse, readBoundedBody, sha256Hex } from './http.ts'

type IngestableStatus = 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'DISPUTED'
const INGESTABLE_STATUSES = new Set<IngestableStatus>(['PROCESSING', 'SUCCEEDED', 'FAILED', 'DISPUTED'])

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

  // 先过适配器 HMAC-SHA256 验签与零卡号/CVV/PAN 扫描
  const adapterResult = await runtime.adapters.payment.handleWebhook({
    rawBody,
    signature,
  })

  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(rawBody) as Record<string, unknown>
  } catch {
    throw new AppError('invalid_input', 'Webhook payload must be a valid JSON object')
  }

  const eventId = typeof parsed.eventId === 'string' && parsed.eventId.trim().length > 0 ? parsed.eventId.trim() : await sha256Hex(rawBody)

  const paymentRequestId =
    typeof parsed.paymentRequestId === 'string' && parsed.paymentRequestId.trim().length > 0 ? parsed.paymentRequestId.trim() : adapterResult.requestId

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

  const pspFeeMinor = typeof parsed.pspFeeMinor === 'number' ? parsed.pspFeeMinor : undefined

  const ingestResult = await runtime.tradePayments.ingestPaymentEvent({
    eventId,
    tenantId: adapterResult.tenantId,
    paymentRequestId,
    reportedStatus,
    ...(pspFeeMinor !== undefined ? { pspFeeMinor } : {}),
  })

  return jsonResponse(
    200,
    {
      ok: true,
      accepted: true,
      deduplicated: ingestResult.deduplicated || adapterResult.deduplicated,
      currentStatus: ingestResult.currentStatus,
    },
    { noindex: true },
  )
}
