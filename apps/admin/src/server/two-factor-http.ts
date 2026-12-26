import { hasConfiguredDatabaseUrl, jsonFailure, requireJsonMutationSession } from './api-http'
import type { AdminSession } from './session'
import type { StepUpResult } from './two-factor-pg'

type CodeRequest = { session: AdminSession; code: string } | Response

/** Signed-in JSON request carrying a six-digit `code` */
export const requireCodeRequest = (request: Request): Promise<CodeRequest> => readCodeRequest(request, /^\d{6}$/)

/** Same, but an unused recovery code (xxxx-xxxx) stands in for a lost authenticator. Only for replacing codes and turning 2FA off. */
export const requireStepUpRequest = (request: Request): Promise<CodeRequest> => readCodeRequest(request, /^(\d{6}|[A-Za-z0-9]{4}-[A-Za-z0-9]{4})$/)

async function readCodeRequest(request: Request, accepted: RegExp): Promise<CodeRequest> {
  const input = await requireJsonMutationSession(request)
  if (input instanceof Response) return input
  if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
  const code = (input.body as { code?: unknown } | null)?.code
  if (typeof code !== 'string' || !accepted.test(code)) return jsonFailure('invalid_input')
  return { session: input.session, code }
}

export function stepUpFailure(step: Exclude<StepUpResult, 'ok'>): Response {
  return step === 'locked' ? jsonFailure('unauthenticated', 429) : jsonFailure('unauthenticated')
}
