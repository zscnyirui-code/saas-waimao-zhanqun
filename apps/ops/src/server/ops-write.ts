// Shared guard for the automation-control and enforcement writes: same-origin JSON, staff session, writer role.
import { AppError, isAppError } from '@platform/core'
import { mapOpsRouteError, opsJsonFailure, opsJsonOk, requireOpsJsonMutation } from '@/server/ops-api-http'

export const OPS_WRITER_ROLES: ReadonlySet<string> = new Set(['PLATFORM_ADMIN', 'OPERATIONS'])

/** A narrower resume was asked for while a platform-wide or industry pause is on. */
export const PLATFORM_PAUSE_FIRST = 'platform_pause_first'

/** A platform or industry resume did not name every tenant the pause holds. */
export const RESUME_ALL_HELD = 'resume_all_held'

export type OpsWriteContext = Exclude<Awaited<ReturnType<typeof requireOpsJsonMutation>>, Response>

export async function handleOpsWrite(request: Request, reason: string, run: (ctx: OpsWriteContext) => Promise<Record<string, unknown>>): Promise<Response> {
  try {
    const auth = await requireOpsJsonMutation(request, { reason })
    if (auth instanceof Response) return auth
    if (!OPS_WRITER_ROLES.has(auth.staff.staffRole)) return opsJsonFailure('forbidden')
    return opsJsonOk({ ok: true, ...(await run(auth)) })
  } catch (error) {
    if (isAppError(error) && (error.message === PLATFORM_PAUSE_FIRST || error.message === RESUME_ALL_HELD)) {
      return opsJsonFailure('conflict', 409, { reason: error.message })
    }
    return mapOpsRouteError(error)
  }
}

export function textField(body: Readonly<Record<string, unknown>>, key: string, min: number, max: number): string {
  const value = typeof body[key] === 'string' ? (body[key] as string).trim() : ''
  if (value.length < min || value.length > max) throw new AppError('invalid_input', `${key} must be ${min}-${max} characters`)
  return value
}

/** Short refs are one-way hashes: recompute them over the candidates. */
export function findByRef<T extends { readonly id: string }>(rows: readonly T[], ref: unknown, toRef: (id: string) => string): T {
  const found = rows.find((row) => toRef(row.id) === ref)
  if (!found) throw new AppError('not_found', 'Unknown reference')
  return found
}
