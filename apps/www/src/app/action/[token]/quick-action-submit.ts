export interface QuickActionConsumeRequestPayload {
  readonly token: string
  readonly confirm: true
  readonly idempotencyKey: string
  readonly locale?: string
}

export type QuickActionConsumeClientOutcome =
  | {
      readonly kind: 'executed'
      readonly receiptId: string
      readonly consumedAtIso: string
      readonly actionKind?: string
      readonly targetSummary?: string
    }
  | {
      readonly kind: 'already_used'
    }
  | {
      readonly kind: 'expired'
    }
  | {
      readonly kind: 'unavailable'
    }

interface RawConsumeApiResponse {
  readonly ok?: boolean
  readonly status?: string
  readonly code?: string
  readonly executed?: boolean
  readonly receiptId?: string
  readonly consumedAtIso?: string
  readonly actionKind?: string
  readonly targetSummary?: string
  readonly receipt?: {
    readonly receiptId?: string
    readonly consumedAtIso?: string
    readonly actionKind?: string
    readonly targetSummary?: string
  }
}

export async function submitQuickActionConsume(
  payload: QuickActionConsumeRequestPayload,
  endpoint = '/api/quick-actions/consume',
): Promise<QuickActionConsumeClientOutcome> {
  try {
    const response = await globalThis.fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      cache: 'no-store',
      body: JSON.stringify(payload),
    })

    const data = (await response.json().catch(() => null)) as RawConsumeApiResponse | null
    if (response.ok && data?.ok === true && data.executed === true) {
      const receiptId = data.receipt?.receiptId ?? data.receiptId ?? ''
      const consumedAtIso = data.receipt?.consumedAtIso ?? data.consumedAtIso ?? ''
      if (receiptId && consumedAtIso) {
        return {
          kind: 'executed',
          receiptId,
          consumedAtIso,
          actionKind: data.receipt?.actionKind ?? data.actionKind,
          targetSummary: data.receipt?.targetSummary ?? data.targetSummary,
        }
      }
    }

    const code = data?.code ?? data?.status ?? ''
    if (response.status === 409 || code === 'already_used') {
      return { kind: 'already_used' }
    }

    if (response.status === 410 || response.status === 400 || code === 'expired' || code === 'invalid_signature') {
      return { kind: 'expired' }
    }

    return { kind: 'unavailable' }
  } catch {
    return { kind: 'unavailable' }
  }
}
