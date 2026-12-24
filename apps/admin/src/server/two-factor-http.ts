import { hasConfiguredDatabaseUrl, jsonFailure, requireJsonMutationSession } from './api-http'
import type { AdminSession } from './session'
import type { StepUpResult } from './two-factor-pg'

/** Signed-in JSON request carrying a six-digit `code` */
export async function requireCodeRequest(request: Request): Promise<{ session: AdminSession; code: string } | Response> {
  const input = await requireJsonMutationSession(request)
  if (input instanceof Response) return input
  if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
  const code = (input.body as { code?: unknown } | null)?.code
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return jsonFailure('invalid_input')
  return { session: input.session, code }
}

export function stepUpFailure(step: Exclude<StepUpResult, 'ok'>): Response {
  return step === 'locked' ? jsonFailure('unauthenticated', 429) : jsonFailure('unauthenticated')
}
