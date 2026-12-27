// D1-03: the files a buyer sends with an inquiry. Type and size come from the received bytes, never from the caller, and
// one refused file refuses the whole submission so the buyer can fix it; nothing is dropped silently.
import { inspectForViruses, virusScannerConfigured } from '@platform/adapters'
import { DEFAULT_MAX_JSON_BODY_BYTES, jsonResponse, readBoundedBytes } from './http.ts'

export const MAX_INQUIRY_FILES = 3
export const MAX_INQUIRY_FILE_BYTES = 5 * 1024 * 1024
// The front proxy lets 10 MB through to the storefront (infra/deploy/server-init.sh)
const MAX_INQUIRY_TOTAL_BYTES = 9 * 1024 * 1024
/** The files plus the submission and multipart framing around them */
export const MAX_INQUIRY_FORM_BYTES = MAX_INQUIRY_TOTAL_BYTES + DEFAULT_MAX_JSON_BODY_BYTES

interface Screened {
  readonly fileName: string
  readonly mimeType: string
  readonly content: Uint8Array
}

type Upload = Exclude<ReturnType<FormData['getAll']>[number], string>

const starts = (bytes: Buffer, head: string) => bytes.subarray(0, head.length).toString('latin1') === head
const TYPES: Readonly<Record<string, readonly [string, (bytes: Buffer) => boolean]>> = {
  pdf: ['application/pdf', (b) => starts(b, '%PDF-')],
  jpg: ['image/jpeg', (b) => starts(b, '\xff\xd8\xff')],
  jpeg: ['image/jpeg', (b) => starts(b, '\xff\xd8\xff')],
  png: ['image/png', (b) => starts(b, '\x89PNG\r\n\x1a\n')],
  dwg: ['image/vnd.dwg', (b) => starts(b, 'AC10')],
  dxf: ['image/vnd.dxf', (b) => starts(b, 'AutoCAD Binary DXF') || b.subarray(0, 4096).toString('latin1').includes('SECTION')],
  step: ['model/step', (b) => starts(b, 'ISO-10303-21')],
  stp: ['model/step', (b) => starts(b, 'ISO-10303-21')],
}

const refuse = (status: number, code: string, message: string) => jsonResponse(status, { code, message }, { noindex: true })
const tooLarge = () => refuse(413, 'attachment_too_large', 'Each file may be at most 5 MB and all files together 9 MB')

/** The multipart body of the basket page: `payload` is the JSON submission, `attachments` are the files. */
export async function readInquiryWithFiles(
  request: Request,
  maxPayloadBytes: number,
): Promise<{ readonly body: Record<string, unknown>; readonly files: readonly Upload[] } | Response> {
  let form: FormData
  try {
    const bytes = await readBoundedBytes(request, MAX_INQUIRY_FORM_BYTES)
    const headers = { 'content-type': request.headers.get('content-type') ?? '' }
    form = await new Request('https://local.invalid/', { method: 'POST', headers, body: bytes }).formData()
  } catch (error) {
    return (error as { code?: unknown }).code === 'invalid_input' ? refuse(400, 'invalid_input', 'Malformed request') : tooLarge()
  }
  const files = form.getAll('attachments').filter((value) => typeof value !== 'string') as Upload[]
  if (files.length > MAX_INQUIRY_FILES) return refuse(400, 'attachment_count', 'At most 3 files can be attached')
  if (files.reduce((sum, file) => sum + file.size, 0) > MAX_INQUIRY_TOTAL_BYTES) return tooLarge()
  const payload = form.get('payload')
  let body: unknown
  try {
    body = typeof payload === 'string' && Buffer.byteLength(payload) <= maxPayloadBytes ? JSON.parse(payload) : null
  } catch {
    body = null
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return refuse(400, 'invalid_input', 'Malformed request')
  return { body: body as Record<string, unknown>, files }
}

/** Every file checked, or the refusal to answer with. A scanner that does not answer now screens the file when it is downloaded. */
export async function screenInquiryFiles(files: readonly Upload[]): Promise<readonly Screened[] | Response> {
  // Without a scanner no file could ever be downloaded, so none is taken
  if (files.length > 0 && !virusScannerConfigured()) {
    return refuse(503, 'attachment_unavailable', 'Files cannot be accepted right now. Remove them and send your inquiry without files')
  }
  const screened: Screened[] = []
  for (const file of files) {
    if (file.size > MAX_INQUIRY_FILE_BYTES) return tooLarge()
    const content = Buffer.from(await file.arrayBuffer())
    const fileName = file.name
      .replace(/^.*[\\/]/, '')
      .replace(/[\p{Cc}\p{Cf}]/gu, '')
      .trim()
      .slice(-200)
    const type = TYPES[fileName.split('.').pop()?.toLowerCase() ?? '']
    if (!type?.[1](content)) return refuse(415, 'attachment_type', 'Only PDF, DWG, DXF, STEP, JPG and PNG files are accepted')
    const { status } = await inspectForViruses(content)
    if (status === 'infected') return refuse(422, 'attachment_infected', 'A file did not pass the virus check')
    if (status === 'unscannable') return refuse(422, 'attachment_unscannable', 'A file cannot be checked: it is password-protected or too large to scan')
    screened.push({ fileName, mimeType: type[0], content })
  }
  return screened
}
