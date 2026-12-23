import { publicUrl } from '@platform/access-gate'
import { AppError, ERROR_CODES, isAppError } from '@platform/core'
import { parseIncotermsEdit, readIncoterms, setIncoterms } from '@/server/company-incoterms'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const bodyLimit = 2048

function failure(
  code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'conflict' | 'external_unavailable',
  status: number = ERROR_CODES[code],
) {
  return Response.json({ error: code }, { status, headers })
}
function fromError(e: unknown) {
  if (
    isAppError(e) &&
    (e.code === 'unauthenticated' || e.code === 'forbidden' || e.code === 'invalid_input' || e.code === 'not_found' || e.code === 'conflict')
  )
    return failure(e.code)
  if (e instanceof Error && e.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
  return failure('external_unavailable')
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    if (new URL(request.url).search) return failure('invalid_input')
    return Response.json(await readIncoterms(await getDb(), session), { headers })
  } catch (e) {
    return fromError(e)
  }
}

// 不信任 Content-Length。仅复制实际到达、限额以内的字节；异常或错误正文均不记录。
async function readBody(request: Request): Promise<unknown> {
  if (!request.body) throw new AppError('invalid_input', '缺少正文')
  const reader = request.body.getReader()
  const bytes = new Uint8Array(bodyLimit)
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength > bodyLimit - size) {
        void reader.cancel().catch(() => {})
        throw new AppError('invalid_input', '正文超出上限')
      }
      bytes.set(value, size)
      size += value.byteLength
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)))
  } catch {
    throw new AppError('invalid_input', '正文无效')
  } finally {
    reader.releaseLock()
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    if (url.search) return failure('invalid_input')
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return failure('invalid_input', 415)
    const edit = parseIncotermsEdit(await readBody(request))
    return Response.json(await setIncoterms(await getDb(), session, edit), { headers })
  } catch (e) {
    return fromError(e)
  }
}
