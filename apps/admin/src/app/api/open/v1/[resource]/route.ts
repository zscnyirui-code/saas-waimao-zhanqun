import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import {
  ALLOWED_EXPORT_DATASETS,
  buildDatasetCsv,
  type ExportDataset,
  exportDatasetWithOpenApiKey,
  extractOpenApiKeyFromHeaders,
  normalizeDatasetJsonItems,
  OPEN_API_ROW_LIMIT,
} from '@/server/r3r4-growth-store'

export const dynamic = 'force-dynamic'

interface RouteContext {
  readonly params: Promise<{ readonly resource: string }>
}

const READ_ONLY_HEADERS = {
  Allow: 'GET',
  'Cache-Control': 'private, no-store',
  'X-Open-API-Read-Only': 'true',
} as const

function readOnlyMethodNotAllowed(): Response {
  return NextResponse.json({ code: 'read_only_open_api', allow: 'GET' }, { status: 405, headers: READ_ONLY_HEADERS })
}

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  const { resource: rawResource } = await context.params
  const resourceInput = (rawResource ?? '').trim().toLowerCase()
  if (!(ALLOWED_EXPORT_DATASETS as readonly string[]).includes(resourceInput)) {
    return NextResponse.json(
      { code: 'unknown_open_api_resource', allowed: ALLOWED_EXPORT_DATASETS },
      { status: 404, headers: { 'Cache-Control': 'private, no-store', 'X-Open-API-Read-Only': 'true' } },
    )
  }
  const dataset = resourceInput as ExportDataset

  const url = new URL(request.url)
  const rawFormat = (url.searchParams.get('format') ?? 'json').trim().toLowerCase()
  if (rawFormat !== 'json' && rawFormat !== 'csv') {
    return NextResponse.json(
      { code: 'invalid_export_format', allowed: ['json', 'csv'] },
      { status: 400, headers: { 'Cache-Control': 'private, no-store', 'X-Open-API-Read-Only': 'true' } },
    )
  }

  // Strictly authenticate via tenant API key (X-API-Key, x-open-api-key, or Authorization: Bearer <key>); never session cookies.
  const extracted = extractOpenApiKeyFromHeaders(request.headers)
  if (extracted.kind !== 'key') {
    return NextResponse.json(
      { code: 'invalid_or_revoked_api_key' },
      { status: 401, headers: { 'Cache-Control': 'private, no-store', 'X-Open-API-Read-Only': 'true' } },
    )
  }

  const db = await getDb()
  const exported = await exportDatasetWithOpenApiKey(db, extracted.rawKey, dataset)
  if (!exported.ok) {
    return NextResponse.json(exported.body, {
      status: exported.status,
      headers: { 'Cache-Control': 'private, no-store', 'X-Open-API-Read-Only': 'true' },
    })
  }

  const truncated = exported.rows.length >= OPEN_API_ROW_LIMIT

  if (rawFormat === 'csv') {
    const csvContent = buildDatasetCsv(dataset, exported.rows)
    return new Response(csvContent, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${dataset}-export.csv"`,
        'Cache-Control': 'private, no-store',
        'X-Open-API-Read-Only': 'true',
        'X-Open-API-Truncated': String(truncated),
      },
    })
  }

  const items = normalizeDatasetJsonItems(dataset, exported.rows)
  return NextResponse.json(
    {
      ok: true,
      readOnly: true,
      resource: dataset,
      count: items.length,
      rowLimit: OPEN_API_ROW_LIMIT,
      truncated,
      items,
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'private, no-store',
        'X-Open-API-Read-Only': 'true',
      },
    },
  )
}

export async function POST(_request: Request, _context: RouteContext): Promise<Response> {
  return readOnlyMethodNotAllowed()
}

export async function PUT(_request: Request, _context: RouteContext): Promise<Response> {
  return readOnlyMethodNotAllowed()
}

export async function PATCH(_request: Request, _context: RouteContext): Promise<Response> {
  return readOnlyMethodNotAllowed()
}

export async function DELETE(_request: Request, _context: RouteContext): Promise<Response> {
  return readOnlyMethodNotAllowed()
}
