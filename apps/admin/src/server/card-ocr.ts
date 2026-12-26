// D4-07 名片识别适配器：调用 Google Cloud Vision REST API（DOCUMENT_TEXT_DETECTION）按块/段落还原多栏名片文字行，不落盘图片。
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const CARD_IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const VISION_TIMEOUT_MS = 10_000
export const CARD_OCR_PROOF_TTL_MS = 30 * 60 * 1000

const VISION_ANNOTATE_ENDPOINT = 'https://vision.googleapis.com/v1/images:annotate'
const PROOF_TOKEN_RE = /^v2\.(\d{1,15})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/

export type VisionOcrResult =
  | { readonly ok: false; readonly reason: 'unconfigured' }
  | { readonly ok: false; readonly reason: 'timeout' }
  | { readonly ok: false; readonly reason: 'upstream_error'; readonly status?: number }
  | { readonly ok: true; readonly lines: string[]; readonly feature: 'DOCUMENT_TEXT_DETECTION' }

interface VisionDetectedBreak {
  readonly type?: string
}

interface VisionSymbol {
  readonly text?: string
  readonly property?: { readonly detectedBreak?: VisionDetectedBreak }
}

interface VisionWord {
  readonly symbols?: readonly VisionSymbol[]
}

interface VisionParagraph {
  readonly words?: readonly VisionWord[]
}

interface VisionBlock {
  readonly paragraphs?: readonly VisionParagraph[]
}

interface VisionPage {
  readonly blocks?: readonly VisionBlock[]
}

interface VisionAnnotateResponseItem {
  readonly error?: { readonly code?: number; readonly message?: string }
  readonly textAnnotations?: readonly { readonly description?: string }[]
  readonly fullTextAnnotation?: {
    readonly text?: string
    readonly pages?: readonly VisionPage[]
  }
}

interface VisionAnnotateBatchResponse {
  readonly responses?: readonly VisionAnnotateResponseItem[]
}

export function isCardImage(bytes: Uint8Array): boolean {
  const starts = (offset: number, ...sig: number[]) => sig.every((b, i) => bytes[offset + i] === b)
  return starts(0, 0xff, 0xd8, 0xff) || starts(0, 0x89, 0x50, 0x4e, 0x47) || (starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50))
}

export function getGoogleVisionApiKey(env: NodeJS.ProcessEnv = process.env): string {
  return env.GOOGLE_VISION_API_KEY?.trim() ?? ''
}

export function isGoogleVisionConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return getGoogleVisionApiKey(env).length > 0
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return true
  const code = (error as { code?: unknown }).code
  return code === 'ABORT_ERR' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT'
}

function extractLinesFromVisionItem(item: VisionAnnotateResponseItem | undefined): string[] {
  const lines: string[] = []
  const pages = item?.fullTextAnnotation?.pages ?? []

  for (const page of pages) {
    for (const block of page.blocks ?? []) {
      for (const paragraph of block.paragraphs ?? []) {
        let current = ''
        const words = paragraph.words ?? []
        for (let wi = 0; wi < words.length; wi += 1) {
          const symbols = words[wi]?.symbols ?? []
          for (let si = 0; si < symbols.length; si += 1) {
            const sym = symbols[si]
            current += sym?.text ?? ''
            const breakType = sym?.property?.detectedBreak?.type
            if (breakType === 'EOL_SURE_SPACE' || breakType === 'LINE_BREAK') {
              const trimmed = current.trim()
              if (trimmed) lines.push(trimmed)
              current = ''
            } else if (breakType === 'HYPHEN') {
              const trimmed = `${current}-`.trim()
              if (trimmed) lines.push(trimmed)
              current = ''
            } else if (breakType === 'SPACE' || breakType === 'SURE_SPACE') {
              current += ' '
            } else if (!breakType && si === symbols.length - 1 && wi < words.length - 1) {
              current += ' '
            }
          }
        }
        const trailing = current.trim()
        if (trailing) lines.push(trailing)
      }
    }
  }

  if (lines.length === 0) {
    const fallback = item?.fullTextAnnotation?.text ?? item?.textAnnotations?.[0]?.description ?? ''
    if (typeof fallback === 'string' && fallback.trim()) {
      for (const raw of fallback.split(/\r?\n/)) {
        const trimmed = raw.trim()
        if (trimmed) lines.push(trimmed)
      }
    }
  }

  return lines
}

export async function readCardLinesWithVision(
  image: Buffer,
  opts?: { apiKey?: string; fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<VisionOcrResult> {
  const configuredKey = opts?.apiKey ?? getGoogleVisionApiKey()
  const key = configuredKey.trim()
  if (!key) return { ok: false, reason: 'unconfigured' }

  const fetchImpl = opts?.fetchImpl ?? globalThis.fetch
  const timeoutMs = opts?.timeoutMs ?? VISION_TIMEOUT_MS

  let response: Response
  try {
    response = await fetchImpl(VISION_ANNOTATE_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': key,
      },
      body: JSON.stringify({
        requests: [
          {
            image: { content: image.toString('base64') },
            features: [{ type: 'DOCUMENT_TEXT_DETECTION', maxResults: 1 }],
          },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (isTimeoutError(error)) return { ok: false, reason: 'timeout' }
    return { ok: false, reason: 'upstream_error' }
  }

  if (!response.ok) {
    return { ok: false, reason: 'upstream_error', status: response.status }
  }

  let payload: VisionAnnotateBatchResponse
  try {
    payload = (await response.json()) as VisionAnnotateBatchResponse
  } catch {
    return { ok: false, reason: 'upstream_error', status: response.status }
  }

  if (!Array.isArray(payload?.responses)) {
    return { ok: false, reason: 'upstream_error', status: response.status }
  }

  const first = payload.responses[0]
  if (first?.error) {
    // Vision gRPC status 3 (INVALID_ARGUMENT) denotes unreadable/corrupt image data rather than service outage.
    if (first.error.code === 3) {
      return { ok: true, lines: [], feature: 'DOCUMENT_TEXT_DETECTION' }
    }
    return {
      ok: false,
      reason: 'upstream_error',
      status: typeof first.error.code === 'number' ? first.error.code : response.status,
    }
  }

  return {
    ok: true,
    lines: extractLinesFromVisionItem(first),
    feature: 'DOCUMENT_TEXT_DETECTION',
  }
}

function getProofSecret(env: NodeJS.ProcessEnv): string {
  return env.SESSION_SECRET?.trim() || env.GOOGLE_VISION_API_KEY?.trim() || ''
}

export function signCardOcrProof(claims: { tenantId: string; userId: string; nowMs?: number }, env: NodeJS.ProcessEnv = process.env): string {
  const secret = getProofSecret(env)
  if (!secret || !claims.tenantId || !claims.userId) {
    throw new Error('card_ocr_proof_secret_unconfigured')
  }
  const issuedAt = Math.trunc(claims.nowMs ?? Date.now())
  // Every successful scan gets its own receipt, including scans in the same millisecond.
  const nonce = randomBytes(16).toString('base64url')
  const mac = createHmac('sha256', secret).update(`card-ocr-v2:${claims.tenantId}:${claims.userId}:${issuedAt}:${nonce}`).digest('base64url')
  return `v2.${issuedAt}.${nonce}.${mac}`
}

export function verifyCardOcrProof(
  token: unknown,
  claims: { tenantId: string; userId: string; nowMs?: number },
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (typeof token !== 'string' || !claims.tenantId || !claims.userId) return false
  const secret = getProofSecret(env)
  if (!secret) return false

  const match = PROOF_TOKEN_RE.exec(token)
  if (!match?.[1] || !match[2] || !match[3] || match[0] !== token) return false

  const issuedAt = Number(match[1])
  const currentMs = Math.trunc(claims.nowMs ?? Date.now())
  if (String(issuedAt) !== match[1] || !Number.isFinite(issuedAt) || currentMs < issuedAt - 5_000 || currentMs - issuedAt > CARD_OCR_PROOF_TTL_MS) {
    return false
  }

  const expected = createHmac('sha256', secret).update(`card-ocr-v2:${claims.tenantId}:${claims.userId}:${issuedAt}:${match[2]}`).digest()
  const actual = Buffer.from(match[3], 'base64url')
  // The raw signed token is the durable receipt key. Accept only its canonical
  // wire representation: base64url decoders accept unused final-bit aliases.
  return actual.toString('base64url') === match[3] && actual.byteLength === expected.byteLength && timingSafeEqual(actual, expected)
}
