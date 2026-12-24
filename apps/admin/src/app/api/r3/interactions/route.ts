import { publicUrl } from '@platform/access-gate'
import { NextResponse } from 'next/server'
import {
  AGGREGATOR_BOUNDARY_NOTE,
  AGGREGATOR_SUPPORTED_PLATFORMS,
  executeF5InteractionAction,
  loadF5InteractionsWorkspace,
  parseF5InboxFilter,
} from '@/server/f5-interactions-pg'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

function wantsJsonResponse(request: Request): boolean {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase()
  const accept = (request.headers.get('accept') ?? '').toLowerCase()
  return contentType.includes('application/json') || accept.includes('application/json')
}

function isBrowserHtmlFormRequest(request: Request, fields: ReadonlyMap<string, string>): boolean {
  if (wantsJsonResponse(request)) return false
  const accept = (request.headers.get('accept') ?? '').toLowerCase()
  return accept.includes('text/html') || fields.has('returnTo')
}

function buildReturnUrl(origin: string, safeReturn: string, errorCode?: string): URL {
  const target = new URL(safeReturn, origin)
  if (errorCode) {
    target.searchParams.set('error', errorCode)
  } else {
    target.searchParams.delete('error')
  }
  return target
}

async function extractRequestFields(request: Request): Promise<Map<string, string>> {
  const fields = new Map<string, string>()
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase()
  if (contentType.includes('application/json')) {
    const json = (await request.json().catch(() => ({}))) as Record<string, unknown>
    for (const [k, v] of Object.entries(json)) {
      if (v !== undefined && v !== null) fields.set(k, String(v))
    }
    return fields
  }
  const form = await request.formData()
  for (const [k, v] of form.entries()) {
    if (typeof v === 'string') fields.set(k, v)
  }
  return fields
}

export async function GET(request: Request): Promise<Response> {
  const session = await currentSession()
  if (!session) {
    return NextResponse.json({ code: 'unauthenticated' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } })
  }

  const url = publicUrl(request)
  const parsed = parseF5InboxFilter(url.searchParams)
  if (parsed.errorCode === 'unsupported_aggregator_platform') {
    return NextResponse.json(
      {
        code: 'unsupported_aggregator_platform',
        supportedPlatforms: AGGREGATOR_SUPPORTED_PLATFORMS,
        message: AGGREGATOR_BOUNDARY_NOTE,
      },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
    )
  }
  if (parsed.errorCode) {
    return NextResponse.json({ code: parsed.errorCode }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } })
  }

  const workspace = await loadF5InteractionsWorkspace(session, parsed.filter)
  return NextResponse.json(
    {
      ...workspace,
      interactions: workspace.items,
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}

export async function POST(request: Request): Promise<Response> {
  const url = publicUrl(request)
  const origin = request.headers.get('origin')
  if (origin && origin !== url.origin) {
    return NextResponse.json({ code: 'forbidden' }, { status: 403 })
  }

  const preferJson = wantsJsonResponse(request)
  const session = await currentSession()
  if (!session) {
    if (preferJson) {
      return NextResponse.json({ ok: false, code: 'unauthenticated' }, { status: 401 })
    }
    return NextResponse.redirect(new URL('/login', url.origin), 303)
  }

  const fields = await extractRequestFields(request)
  const returnTo = (fields.get('returnTo') ?? '/marketing/interactions').trim()
  const safeReturn = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/marketing/interactions'

  const result = await executeF5InteractionAction(session, fields)
  if (!result.ok) {
    if (preferJson) {
      return NextResponse.json({ ok: false, ...result.body }, { status: result.status })
    }
    if (isBrowserHtmlFormRequest(request, fields)) {
      const code = typeof result.body.code === 'string' ? result.body.code : 'interaction_action_failed'
      return NextResponse.redirect(buildReturnUrl(url.origin, safeReturn, code), 303)
    }
    return NextResponse.json(result.body, { status: result.status })
  }

  if (preferJson) {
    return NextResponse.json({ ok: true, ...result.data }, { status: 200, headers: { 'Cache-Control': 'private, no-store' } })
  }

  return NextResponse.redirect(buildReturnUrl(url.origin, safeReturn), 303)
}
