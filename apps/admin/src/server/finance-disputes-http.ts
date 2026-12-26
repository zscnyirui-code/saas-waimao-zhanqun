// Thin handlers shared by the routes of the two finance workbenches.
import { isAppError } from '@platform/core'
import type { Db } from '@platform/db'
import type { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from './api-http'
import { getDb } from './db'
import { StepUpRefused, stepUpResponse } from './refund-step-up'
import type { AdminSession } from './session'

const failure = (error: unknown): Response => {
  if (error instanceof StepUpRefused) return stepUpResponse(error)
  // The write-off form words this one.
  if (isAppError(error) && error.message === 'over_due') return jsonFailure('conflict', 409, { reason: error.message })
  return mapRouteError(error)
}

export async function handleRead(run: (db: Db, session: AdminSession) => Promise<unknown>): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk(await run(await getDb(), session))
  } catch (error) {
    return failure(error)
  }
}

export async function handleWrite<S extends z.ZodType>(
  request: Request,
  schema: S,
  run: (db: Db, session: AdminSession, input: z.infer<S>, stepUpCode: string | null) => Promise<unknown>,
  status = 200,
): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = schema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk(await run(await getDb(), auth.session, parsed.data, request.headers.get('x-step-up-code')), status)
  } catch (error) {
    return failure(error)
  }
}
