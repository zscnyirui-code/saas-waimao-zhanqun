// 纯同构两步验证（TOTP）与一次性恢复码领域模型及本地确定性 ISO/IEC 18004 SVG 二维码矩阵编码器。
// 严禁声明客户端指令或引入 Node 专属模块，确保前后端与测试环境行为一致。

export type TwoFactorLocale = 'zh-CN' | 'en'

export type TwoFactorStatusKind = 'disabled' | 'enabled' | 'load_error' | 'forbidden' | 'unconnected'

export type TwoFactorRefPrefix = 'ACT' | 'ORG' | 'SCP' | 'REF'

export interface TwoFactorAccountSummary {
  readonly workspaceShortRef: string
  readonly accountShortRef: string
  readonly scopeKey: string
}

export interface TwoFactorStatusSnapshot {
  readonly status: TwoFactorStatusKind
  readonly boundAtIso: string | null
  readonly recoveryCodesRemaining: number | null
  readonly accountLabel: string | null
}

export interface TotpEnrollmentPayload {
  readonly otpauthUri: string
  readonly manualKey: string
  readonly formattedManualKey: string
  readonly issuer: string
  readonly accountName: string
}

export interface QrCodeMatrix {
  readonly version: number
  readonly size: number
  readonly quietZone: number
  readonly viewBoxSize: number
  readonly modules: readonly (readonly boolean[])[]
  readonly svgPath: string
}

export type TotpCodeValidationResult = { readonly ok: true; readonly code: string } | { readonly ok: false; readonly reason: 'REQUIRED' | 'INVALID_SIX_DIGITS' }

export const TWO_FACTOR_API_ENDPOINTS = {
  status: '/api/account/2fa',
  enroll: '/api/account/2fa/totp/enroll',
  confirm: '/api/account/2fa/totp/confirm',
  recoveryCodes: '/api/account/2fa/recovery-codes',
  disable: '/api/account/2fa',
} as const

export const MAX_TOTP_ATTEMPTS = 5
export const RECOVERY_CODE_TOTAL = 10

const UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const BASE32_KEY_RE = /^[A-Z2-7]{16,128}$/
const RECOVERY_CODE_HYPHEN_RE = /^[a-z0-9]{4}-[a-z0-9]{4}$/
const RECOVERY_CODE_COMPACT_RE = /^[a-z0-9]{8}$/

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function fnv1aHex8(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).toUpperCase().padStart(8, '0')
}

export function containsRawUuid(value: string): boolean {
  return UUID_SINGLE_RE.test(value)
}

export function toShortTwoFactorRef(rawId: string, prefix: TwoFactorRefPrefix = 'ACT'): string {
  const trimmed = String(rawId ?? '').trim()
  if (!trimmed) return `${prefix}-00000000`
  const exactUuid = trimmed.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  if (exactUuid) {
    const head = trimmed.slice(0, 4).toUpperCase()
    const tail = trimmed.slice(-4).toUpperCase()
    return `${prefix}-${head}${tail}`
  }
  const cleaned = trimmed.replace(UUID_GLOBAL_RE, (m) => fnv1aHex8(m))
  const alphaNum = cleaned.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  if (alphaNum.length >= 6 && alphaNum.length <= 12) {
    return `${prefix}-${alphaNum}`
  }
  return `${prefix}-${fnv1aHex8(trimmed)}`
}

export function redactRawUuids(value: string, prefix: TwoFactorRefPrefix = 'REF'): string {
  if (!value) return ''
  return value.replace(UUID_GLOBAL_RE, (matched) => toShortTwoFactorRef(matched, prefix))
}

export function buildTwoFactorAccountSummary(input: {
  readonly rawTenantId: string
  readonly rawUserId: string
  readonly locale?: string
}): TwoFactorAccountSummary {
  const workspaceShortRef = toShortTwoFactorRef(input.rawTenantId, 'ORG')
  const accountShortRef = toShortTwoFactorRef(input.rawUserId, 'ACT')
  const safeLocale = input.locale === 'en' ? 'en' : 'zh-CN'
  return {
    workspaceShortRef,
    accountShortRef,
    scopeKey: `${workspaceShortRef}:${accountShortRef}:${safeLocale}`,
  }
}

function sanitizeIsoTimestamp(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const parsed = Date.parse(raw.trim())
  if (!Number.isFinite(parsed)) return null
  return new Date(parsed).toISOString()
}

function normalizeRecoveryRemaining(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
  const clamped = Math.max(0, Math.min(RECOVERY_CODE_TOTAL, Math.trunc(raw)))
  return clamped
}

function sanitizeAccountLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  return redactRawUuids(trimmed, 'ACT').slice(0, 120)
}

export function resolveTwoFactorStatusFromHttp(httpStatus: number, payload: unknown): TwoFactorStatusSnapshot {
  if (httpStatus === 403) {
    return { status: 'forbidden', boundAtIso: null, recoveryCodesRemaining: null, accountLabel: null }
  }
  if (httpStatus === 404 || httpStatus === 501) {
    return { status: 'unconnected', boundAtIso: null, recoveryCodesRemaining: null, accountLabel: null }
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return { status: 'load_error', boundAtIso: null, recoveryCodesRemaining: null, accountLabel: null }
  }
  if (!isRecord(payload)) {
    return { status: 'load_error', boundAtIso: null, recoveryCodesRemaining: null, accountLabel: null }
  }

  if (payload.status === 'forbidden') {
    return { status: 'forbidden', boundAtIso: null, recoveryCodesRemaining: null, accountLabel: null }
  }
  if (payload.status === 'unconnected' || payload.unconnected === true) {
    return { status: 'unconnected', boundAtIso: null, recoveryCodesRemaining: null, accountLabel: null }
  }
  if (payload.status === 'load_error') {
    return { status: 'load_error', boundAtIso: null, recoveryCodesRemaining: null, accountLabel: null }
  }

  const accountLabel = sanitizeAccountLabel(payload.accountEmail ?? payload.accountLabel)
  const isEnabled = payload.enabled === true || payload.status === 'enabled'
  if (isEnabled) {
    return {
      status: 'enabled',
      boundAtIso: sanitizeIsoTimestamp(payload.boundAt ?? payload.boundAtIso ?? payload.enabledAt),
      recoveryCodesRemaining: normalizeRecoveryRemaining(payload.recoveryCodesRemaining ?? payload.remainingRecoveryCodes ?? payload.recoveryCodesCount) ?? 0,
      accountLabel,
    }
  }

  return {
    status: 'disabled',
    boundAtIso: null,
    recoveryCodesRemaining: null,
    accountLabel,
  }
}

export function formatBase32ManualKey(cleanKey: string): string {
  const chunks: string[] = []
  for (let i = 0; i < cleanKey.length; i += 4) {
    chunks.push(cleanKey.slice(i, i + 4))
  }
  return chunks.join(' ')
}

function parseOtpauthMetadata(uri: string): {
  readonly secretFromUri: string | null
  readonly issuer: string
  readonly accountName: string
} {
  const withoutScheme = uri.slice('otpauth://totp/'.length)
  const qIdx = withoutScheme.indexOf('?')
  const rawLabel = qIdx >= 0 ? withoutScheme.slice(0, qIdx) : withoutScheme
  const rawQuery = qIdx >= 0 ? withoutScheme.slice(qIdx + 1) : ''

  let decodedLabel = rawLabel
  try {
    decodedLabel = decodeURIComponent(rawLabel)
  } catch {
    decodedLabel = rawLabel
  }

  const colonIdx = decodedLabel.indexOf(':')
  const labelIssuer = colonIdx >= 0 ? decodedLabel.slice(0, colonIdx).trim() : ''
  const labelAccount = colonIdx >= 0 ? decodedLabel.slice(colonIdx + 1).trim() : decodedLabel.trim()

  const params = new URLSearchParams(rawQuery)
  const secretParam = params.get('secret')
  const issuerParam = (params.get('issuer') ?? '').trim()

  return {
    secretFromUri: secretParam ? secretParam.trim() : null,
    issuer: redactRawUuids(issuerParam || labelIssuer || 'TradePlatform', 'ORG'),
    accountName: redactRawUuids(labelAccount || 'Account', 'ACT'),
  }
}

export function normalizeTotpEnrollment(payload: unknown): TotpEnrollmentPayload | null {
  if (!isRecord(payload)) return null
  const rawUri = typeof payload.otpauthUri === 'string' ? payload.otpauthUri.trim() : ''
  if (!rawUri.startsWith('otpauth://totp/') || rawUri.length > 360) {
    return null
  }

  const parsedMeta = parseOtpauthMetadata(rawUri)
  const candidateSecret =
    typeof payload.manualKey === 'string'
      ? payload.manualKey
      : typeof payload.base32Key === 'string'
        ? payload.base32Key
        : typeof payload.secret === 'string'
          ? payload.secret
          : (parsedMeta.secretFromUri ?? '')

  const cleanKey = candidateSecret.replace(/=+$/g, '').replace(/\s+/g, '').toUpperCase()
  if (!BASE32_KEY_RE.test(cleanKey)) {
    return null
  }

  const sanitizedUri = redactRawUuids(rawUri, 'ACT')

  return {
    otpauthUri: sanitizedUri,
    manualKey: cleanKey,
    formattedManualKey: formatBase32ManualKey(cleanKey),
    issuer: parsedMeta.issuer,
    accountName: parsedMeta.accountName,
  }
}

export function validateSixDigitTotpCode(raw: string): TotpCodeValidationResult {
  const trimmed = String(raw ?? '').trim()
  if (trimmed.length === 0) {
    return { ok: false, reason: 'REQUIRED' }
  }
  if (!/^\d{6}$/.test(trimmed)) {
    return { ok: false, reason: 'INVALID_SIX_DIGITS' }
  }
  return { ok: true, code: trimmed }
}

/** Confirming a security change also takes an unused recovery code (xxxx-xxxx), for when the phone is gone. */
export function validateStepUpCode(raw: string): TotpCodeValidationResult {
  const trimmed = String(raw ?? '').trim()
  return /^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/.test(trimmed) ? { ok: true, code: trimmed } : validateSixDigitTotpCode(trimmed)
}

export function evaluateAttemptLockout(failedAttempts: number, httpStatus?: number): { readonly locked: boolean; readonly remainingAttempts: number } {
  const safeCount = Math.max(0, Math.trunc(failedAttempts))
  const remainingAttempts = Math.max(0, MAX_TOTP_ATTEMPTS - safeCount)
  const locked = httpStatus === 429 || safeCount >= MAX_TOTP_ATTEMPTS
  return { locked, remainingAttempts }
}

export function normalizeOneTimeRecoveryCodes(rawCodes: unknown): readonly string[] | null {
  if (!Array.isArray(rawCodes) || rawCodes.length !== RECOVERY_CODE_TOTAL) {
    return null
  }
  const normalized: string[] = []
  for (const item of rawCodes) {
    if (typeof item !== 'string') return null
    const lower = item.trim().toLowerCase()
    if (RECOVERY_CODE_HYPHEN_RE.test(lower)) {
      normalized.push(lower)
    } else if (RECOVERY_CODE_COMPACT_RE.test(lower)) {
      normalized.push(`${lower.slice(0, 4)}-${lower.slice(4)}`)
    } else {
      return null
    }
  }
  return Object.freeze(normalized)
}

export function formatRecoveryCodesTxtContent(params: {
  readonly codes: readonly string[]
  readonly locale: TwoFactorLocale
  readonly accountShortRef: string
  readonly generatedAtIso: string
}): string {
  const safeRef = redactRawUuids(params.accountShortRef, 'ACT')
  const safeDate = sanitizeIsoTimestamp(params.generatedAtIso) ?? params.generatedAtIso
  const numbered = params.codes.map((code, idx) => `${String(idx + 1).padStart(2, '0')}. ${code}`).join('\n')

  if (params.locale === 'en') {
    return [
      'Two-Factor Authentication One-Time Recovery Codes',
      `Account Reference: ${safeRef}`,
      `Generated At (UTC): ${safeDate}`,
      '',
      numbered,
      '',
      'Each code can be used only once. Store this file offline in a secure password vault.',
    ].join('\n')
  }

  return [
    '账号两步验证一次性应急恢复码',
    `账号短标识：${safeRef}`,
    `生成时间（UTC）：${safeDate}`,
    '',
    numbered,
    '',
    '每个恢复码仅可使用一次，请将本备份妥善保存在离线安全位置。',
  ].join('\n')
}

export function formatBoundTimestamp(boundAtIso: string | null, locale: TwoFactorLocale): string | null {
  if (!boundAtIso) return null
  const ms = Date.parse(boundAtIso)
  if (!Number.isFinite(ms)) return null
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'UTC',
      hour12: false,
    }).format(new Date(ms))
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
  }
}

// ============================================================================
// 纯本地确定性 ISO/IEC 18004 标准二维码矩阵编码器（Byte 模式 · 纠错等级 L · 版本 1–12）
// 零第三方依赖、零外部请求、零 Canvas/DOM 依赖，任何标准验证器扫码均可精确识别。
// ============================================================================

interface QrVersionSpec {
  readonly version: number
  readonly dataCodewords: number
  readonly ecPerBlock: number
  readonly blockDataSizes: readonly number[]
  readonly alignment: readonly number[]
}

const QR_VERSION_SPECS_L: readonly QrVersionSpec[] = [
  { version: 1, dataCodewords: 19, ecPerBlock: 7, blockDataSizes: [19], alignment: [] },
  { version: 2, dataCodewords: 34, ecPerBlock: 10, blockDataSizes: [34], alignment: [6, 18] },
  { version: 3, dataCodewords: 55, ecPerBlock: 15, blockDataSizes: [55], alignment: [6, 22] },
  { version: 4, dataCodewords: 80, ecPerBlock: 20, blockDataSizes: [80], alignment: [6, 26] },
  { version: 5, dataCodewords: 108, ecPerBlock: 26, blockDataSizes: [108], alignment: [6, 30] },
  { version: 6, dataCodewords: 136, ecPerBlock: 18, blockDataSizes: [68, 68], alignment: [6, 34] },
  { version: 7, dataCodewords: 156, ecPerBlock: 20, blockDataSizes: [78, 78], alignment: [6, 22, 38] },
  { version: 8, dataCodewords: 194, ecPerBlock: 24, blockDataSizes: [97, 97], alignment: [6, 24, 42] },
  { version: 9, dataCodewords: 232, ecPerBlock: 30, blockDataSizes: [116, 116], alignment: [6, 26, 46] },
  { version: 10, dataCodewords: 274, ecPerBlock: 18, blockDataSizes: [68, 68, 69, 69], alignment: [6, 28, 50] },
  { version: 11, dataCodewords: 324, ecPerBlock: 20, blockDataSizes: [81, 81, 81, 81], alignment: [6, 30, 54] },
  { version: 12, dataCodewords: 370, ecPerBlock: 24, blockDataSizes: [92, 92, 93, 93], alignment: [6, 32, 58] },
]

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)

;(() => {
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if ((x & 0x100) !== 0) {
      x ^= 0x11d
    }
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255] ?? 0
  }
})()

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  const logA = GF_LOG[a] ?? 0
  const logB = GF_LOG[b] ?? 0
  return GF_EXP[logA + logB] ?? 0
}

function buildRsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i] ?? 1
    for (let j = 0; j < poly.length; j++) {
      const coeff = poly[j] ?? 0
      next[j] = (next[j] ?? 0) ^ coeff
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(coeff, root)
    }
    poly = next
  }
  return poly
}

function computeRsRemainder(dataBlock: Uint8Array, generator: Uint8Array, degree: number): Uint8Array {
  const rem = new Uint8Array(degree)
  for (const byte of dataBlock) {
    const factor = byte ^ (rem[0] ?? 0)
    for (let i = 0; i < degree - 1; i++) {
      rem[i] = rem[i + 1] ?? 0
    }
    rem[degree - 1] = 0
    for (let i = 0; i < degree; i++) {
      rem[i] = (rem[i] ?? 0) ^ gfMul(generator[i + 1] ?? 0, factor)
    }
  }
  return rem
}

function selectQrVersion(byteLen: number): QrVersionSpec {
  for (const spec of QR_VERSION_SPECS_L) {
    const countBits = spec.version <= 9 ? 8 : 16
    const maxBytes = Math.floor((spec.dataCodewords * 8 - (4 + countBits)) / 8)
    if (byteLen <= maxBytes) return spec
  }
  return QR_VERSION_SPECS_L[QR_VERSION_SPECS_L.length - 1] as QrVersionSpec
}

function encodeDataCodewords(utf8Bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const countBits = spec.version <= 9 ? 8 : 16
  const maxBytes = Math.floor((spec.dataCodewords * 8 - (4 + countBits)) / 8)
  const payload = utf8Bytes.length > maxBytes ? utf8Bytes.subarray(0, maxBytes) : utf8Bytes

  const bits: number[] = []
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1)
    }
  }

  // Byte mode indicator: 0100
  pushBits(0b0100, 4)
  pushBits(payload.length, countBits)
  for (const b of payload) {
    pushBits(b, 8)
  }

  const totalDataBits = spec.dataCodewords * 8
  const terminatorLen = Math.min(4, totalDataBits - bits.length)
  pushBits(0, terminatorLen)

  while (bits.length % 8 !== 0) {
    bits.push(0)
  }

  const out = new Uint8Array(spec.dataCodewords)
  const byteCount = bits.length >>> 3
  for (let i = 0; i < byteCount; i++) {
    let acc = 0
    for (let b = 0; b < 8; b++) {
      acc = (acc << 1) | (bits[i * 8 + b] ?? 0)
    }
    out[i] = acc
  }

  const padBytes = [0xec, 0x11] as const
  for (let i = byteCount; i < spec.dataCodewords; i++) {
    out[i] = padBytes[(i - byteCount) % 2] ?? 0xec
  }
  return out
}

function buildFullCodewordStream(dataCodewords: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const generator = buildRsGenerator(spec.ecPerBlock)
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []

  let offset = 0
  let maxBlockLen = 0
  for (const blockSize of spec.blockDataSizes) {
    const slice = dataCodewords.subarray(offset, offset + blockSize)
    offset += blockSize
    if (blockSize > maxBlockLen) maxBlockLen = blockSize
    dataBlocks.push(slice)
    ecBlocks.push(computeRsRemainder(slice, generator, spec.ecPerBlock))
  }

  const interleaved: number[] = []
  for (let col = 0; col < maxBlockLen; col++) {
    for (const block of dataBlocks) {
      if (col < block.length) {
        interleaved.push(block[col] ?? 0)
      }
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col++) {
    for (const ec of ecBlocks) {
      interleaved.push(ec[col] ?? 0)
    }
  }

  return Uint8Array.from(interleaved)
}

function computeFormatBitsLevelL(mask: number): number {
  // Level L format indicator = 01
  const data5 = (0b01 << 3) | (mask & 0b111)
  let rem = data5 << 10
  for (let bit = 14; bit >= 10; bit--) {
    if (((rem >>> bit) & 1) !== 0) {
      rem ^= 0x537 << (bit - 10)
    }
  }
  return ((data5 << 10) | rem) ^ 0x5412
}

function computeVersionBits(version: number): number {
  let rem = version << 12
  for (let bit = 17; bit >= 12; bit--) {
    if (((rem >>> bit) & 1) !== 0) {
      rem ^= 0x1f25 << (bit - 12)
    }
  }
  return (version << 12) | rem
}

function writeFormatModules(grid: boolean[][], size: number, mask: number): void {
  const bits = computeFormatBitsLevelL(mask)
  const bitAt = (idx: number) => ((bits >>> idx) & 1) === 1

  for (let i = 0; i <= 5; i++) {
    const row8 = grid[8]
    if (row8) row8[i] = bitAt(14 - i)
  }
  const r8 = grid[8]
  if (r8) {
    r8[7] = bitAt(8)
    r8[8] = bitAt(7)
  }
  const r7 = grid[7]
  if (r7) r7[8] = bitAt(6)
  for (let i = 0; i <= 5; i++) {
    const row = grid[5 - i]
    if (row) row[8] = bitAt(5 - i)
  }

  for (let i = 0; i < 7; i++) {
    const row = grid[size - 1 - i]
    if (row) row[8] = bitAt(14 - i)
  }
  for (let i = 0; i < 8; i++) {
    const row = grid[8]
    if (row) row[size - 8 + i] = bitAt(7 - i)
  }
}

function shouldFlipForMask(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0
    case 1:
      return r % 2 === 0
    case 2:
      return c % 3 === 0
    case 3:
      return (r + c) % 3 === 0
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  }
}

function scoreQrPenalty(grid: readonly (readonly boolean[])[], size: number): number {
  let penalty = 0

  // Rule 1: 5+ consecutive same-color modules in rows/cols
  for (let r = 0; r < size; r++) {
    let runColor = grid[r]?.[0] ?? false
    let runLen = 1
    for (let c = 1; c < size; c++) {
      const cur = grid[r]?.[c] ?? false
      if (cur === runColor) {
        runLen++
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5)
        runColor = cur
        runLen = 1
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5)
  }

  for (let c = 0; c < size; c++) {
    let runColor = grid[0]?.[c] ?? false
    let runLen = 1
    for (let r = 1; r < size; r++) {
      const cur = grid[r]?.[c] ?? false
      if (cur === runColor) {
        runLen++
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5)
        runColor = cur
        runLen = 1
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5)
  }

  // Rule 2: 2x2 same-color blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r]?.[c] ?? false
      if (v === (grid[r]?.[c + 1] ?? false) && v === (grid[r + 1]?.[c] ?? false) && v === (grid[r + 1]?.[c + 1] ?? false)) {
        penalty += 3
      }
    }
  }

  // Rule 4: dark/light balance
  let darkCount = 0
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (grid[r]?.[c]) darkCount++
    }
  }
  const total = size * size
  const k = Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1
  if (k > 0) penalty += k * 10

  return penalty
}

export function generateQrCodeMatrix(data: string, quietZone = 2): QrCodeMatrix {
  const safeQuiet = Math.max(0, Math.min(8, Math.trunc(quietZone)))
  const textBytes = new TextEncoder().encode(data || 'otpauth://totp/empty')
  const spec = selectQrVersion(textBytes.length)
  const size = 17 + spec.version * 4

  const baseGrid: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  const isFunction: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))

  const setFunctionCell = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return
    const gRow = baseGrid[r]
    const fRow = isFunction[r]
    if (gRow && fRow) {
      gRow[c] = dark
      fRow[c] = true
    }
  }

  // 3 个 7x7 寻像图形 + 1 格空白分隔带
  const placeFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const onOuterRing = dr === 0 || dr === 6 || dc === 0 || dc === 6
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        setFunctionCell(top + dr, left + dc, inside && (onOuterRing || inCenter))
      }
    }
  }

  placeFinder(0, 0)
  placeFinder(0, size - 7)
  placeFinder(size - 7, 0)

  // 5x5 校正图形
  for (const ar of spec.alignment) {
    for (const ac of spec.alignment) {
      const overlapsTopLeft = ar <= 8 && ac <= 8
      const overlapsTopRight = ar <= 8 && ac >= size - 9
      const overlapsBottomLeft = ar >= size - 9 && ac <= 8
      if (overlapsTopLeft || overlapsTopRight || overlapsBottomLeft) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc))
          setFunctionCell(ar + dr, ac + dc, dist !== 1)
        }
      }
    }
  }

  // 定位线（第 6 行与第 6 列）
  for (let i = 8; i < size - 8; i++) {
    if (!isFunction[6]?.[i]) setFunctionCell(6, i, i % 2 === 0)
    if (!isFunction[i]?.[6]) setFunctionCell(i, 6, i % 2 === 0)
  }

  // 固定暗模块与格式信息保留位
  setFunctionCell(size - 8, 8, true)
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      if (!isFunction[8]?.[i]) setFunctionCell(8, i, false)
      if (!isFunction[i]?.[8]) setFunctionCell(i, 8, false)
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunctionCell(8, size - 8 + i, false)
    if (i < 7) setFunctionCell(size - 1 - i, 8, false)
  }

  // 版本 7+ 写入 6x3 版本信息块
  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version)
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = size - 11 + (i % 3)
      setFunctionCell(a, b, bit)
      setFunctionCell(b, a, bit)
    }
  }

  // 编码数据与纠错码字并按双列蛇形写入非功能区
  const dataWords = encodeDataCodewords(textBytes, spec)
  const fullWords = buildFullCodewordStream(dataWords, spec)
  const totalBits = fullWords.length * 8
  let bitCursor = 0

  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (let pair = 0; pair < 2; pair++) {
        const c = right - pair
        if (isFunction[r]?.[c]) continue
        let dark = false
        if (bitCursor < totalBits) {
          const word = fullWords[bitCursor >>> 3] ?? 0
          dark = ((word >>> (7 - (bitCursor & 7))) & 1) === 1
          bitCursor++
        }
        const gRow = baseGrid[r]
        if (gRow) gRow[c] = dark
      }
    }
    upward = !upward
  }

  // 评选最优掩模 0..7
  let bestGrid = baseGrid
  let bestScore = Number.POSITIVE_INFINITY

  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseGrid.map((row, r) => row.map((cell, c) => (isFunction[r]?.[c] ? cell : shouldFlipForMask(mask, r, c) ? !cell : cell)))
    writeFormatModules(candidate, size, mask)
    const score = scoreQrPenalty(candidate, size)
    if (score < bestScore) {
      bestScore = score
      bestGrid = candidate
    }
  }

  let svgPath = ''
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (bestGrid[r]?.[c]) {
        svgPath += `M${c + safeQuiet} ${r + safeQuiet}h1v1h-1z`
      }
    }
  }

  return {
    version: spec.version,
    size,
    quietZone: safeQuiet,
    viewBoxSize: size + safeQuiet * 2,
    modules: bestGrid.map((row) => Object.freeze([...row])),
    svgPath,
  }
}
