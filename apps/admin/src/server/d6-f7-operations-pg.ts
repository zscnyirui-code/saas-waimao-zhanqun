import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { SiteLocale } from '@platform/core'
import { detectMessageLanguage } from '@platform/crm-inquiries/inquiry-insight'
import { extractEmailDomain, inferCompanyDomain } from '@platform/crm-inquiries/spam-and-intake'
import type { Db, Tx } from '@platform/db'
import { coreRegistry, normalizeStoredPage, type PageData } from '@platform/sitespec'
import { toPuckData } from '@/editor/puck-data'
import { visibleInquirySql } from '@/server/own-inquiry-sql'
import { publishBlockedParams } from '../app/marketing/publish-blocked-params'
import { sellerNameInTx } from './buyer-seller-name'
import { isCardImage, isGoogleVisionConfigured, readCardLinesWithVision } from './card-ocr'
import { cardWasRead, parseCard, toE164 } from './card-ocr-parse'
import { getDb } from './db'
import { createSitePageInTx, replaceSitePageDraftInTx } from './editor-lifecycle'
import { runPublishRelease } from './editor-publish'
import { markLiveArticlesPublished } from './marketing-evidence'
import { FOOTER_WORDS } from './outreach-footer-text'
import { splitSubject } from './outreach-subject'
import { displayFactValue } from './pages'
import { replySenderInTx } from './reply-dispatch'
import type { AdminSession } from './session'
import { fireAndForgetTenantWebhookEvent } from './tenant-webhooks'
import { isUnsubscribeLanguage, type UnsubscribeLanguage } from './unsubscribe-page-text'

// ============================================================================
// 1. ISO/IEC 18004 Self-Contained Byte-Mode QR Matrix & SVG Generator (V1..V9, ECC-L)
// ============================================================================

interface QrVersionSpec {
  readonly version: number
  readonly totalDataCodewords: number
  readonly ecCodewordsPerBlock: number
  readonly blocks: number
  readonly alignmentCoords: readonly number[]
}

const QR_LEVEL_L_SPECS: readonly QrVersionSpec[] = [
  { version: 1, totalDataCodewords: 19, ecCodewordsPerBlock: 7, blocks: 1, alignmentCoords: [] },
  { version: 2, totalDataCodewords: 34, ecCodewordsPerBlock: 10, blocks: 1, alignmentCoords: [6, 18] },
  { version: 3, totalDataCodewords: 55, ecCodewordsPerBlock: 15, blocks: 1, alignmentCoords: [6, 22] },
  { version: 4, totalDataCodewords: 80, ecCodewordsPerBlock: 20, blocks: 1, alignmentCoords: [6, 26] },
  { version: 5, totalDataCodewords: 108, ecCodewordsPerBlock: 26, blocks: 1, alignmentCoords: [6, 30] },
  { version: 6, totalDataCodewords: 136, ecCodewordsPerBlock: 18, blocks: 2, alignmentCoords: [6, 34] },
  { version: 7, totalDataCodewords: 156, ecCodewordsPerBlock: 20, blocks: 2, alignmentCoords: [6, 22, 38] },
  { version: 8, totalDataCodewords: 194, ecCodewordsPerBlock: 24, blocks: 2, alignmentCoords: [6, 24, 42] },
  { version: 9, totalDataCodewords: 232, ecCodewordsPerBlock: 30, blocks: 2, alignmentCoords: [6, 26, 46] },
]

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
;(() => {
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255] ?? 0
  }
})()

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[(GF_LOG[a] ?? 0) + (GF_LOG[b] ?? 0)] ?? 0
}

function rsGeneratorPoly(degree: number): Uint8Array {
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

function rsComputeRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount)
  const rem = new Uint8Array(ecCount)
  for (let i = 0; i < data.length; i++) {
    const factor = (data[i] ?? 0) ^ (rem[0] ?? 0)
    rem.copyWithin(0, 1)
    rem[ecCount - 1] = 0
    for (let j = 0; j < ecCount; j++) {
      rem[j] = (rem[j] ?? 0) ^ gfMul(gen[j + 1] ?? 0, factor)
    }
  }
  return rem
}

function computeFormatBitsLevelL(mask: number): number {
  const data = (0b01 << 3) | (mask & 0b111)
  let rem = data << 10
  for (let bit = 14; bit >= 10; bit--) {
    if ((rem >> bit) & 1) {
      rem ^= 0x537 << (bit - 10)
    }
  }
  return ((data << 10) | rem) ^ 0x5412
}

function computeVersionBits(version: number): number {
  let rem = version << 12
  for (let bit = 17; bit >= 12; bit--) {
    if ((rem >> bit) & 1) {
      rem ^= 0x1f25 << (bit - 12)
    }
  }
  return (version << 12) | rem
}

function qrMaskBit(mask: number, r: number, c: number): boolean {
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
  for (let r = 0; r < size; r++) {
    let runLen = 1
    for (let c = 1; c < size; c++) {
      if (grid[r]?.[c] === grid[r]?.[c - 1]) {
        runLen++
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5)
        runLen = 1
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5)
  }
  for (let c = 0; c < size; c++) {
    let runLen = 1
    for (let r = 1; r < size; r++) {
      if (grid[r]?.[c] === grid[r - 1]?.[c]) {
        runLen++
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5)
        runLen = 1
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5)
  }
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = Boolean(grid[r]?.[c])
      if (Boolean(grid[r]?.[c + 1]) === v && Boolean(grid[r + 1]?.[c]) === v && Boolean(grid[r + 1]?.[c + 1]) === v) {
        penalty += 3
      }
    }
  }
  return penalty
}

export interface EncodedQrMatrix {
  readonly version: number
  readonly size: number
  readonly modules: readonly (readonly boolean[])[]
}

export function encodeQrCodeMatrix(payloadText: string): EncodedQrMatrix {
  const utf8 = Buffer.from(payloadText, 'utf8')
  const spec = QR_LEVEL_L_SPECS.find((s) => utf8.length + 2 <= s.totalDataCodewords)
  if (!spec) {
    throw new Error(`QR payload exceeds Version 9-L byte capacity (${utf8.length} bytes)`)
  }

  const bits: number[] = []
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1)
  }
  pushBits(0b0100, 4)
  pushBits(utf8.length, 8)
  for (const byte of utf8) pushBits(byte, 8)

  const maxDataBits = spec.totalDataCodewords * 8
  const terminatorLen = Math.min(4, maxDataBits - bits.length)
  pushBits(0, terminatorLen)
  while (bits.length % 8 !== 0) bits.push(0)

  const dataBytes = new Uint8Array(spec.totalDataCodewords)
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0
    for (let j = 0; j < 8; j++) b = (b << 1) | (bits[i * 8 + j] ?? 0)
    dataBytes[i] = b
  }
  const padBytes = [0xec, 0x11] as const
  for (let i = bits.length / 8, p = 0; i < spec.totalDataCodewords; i++, p++) {
    dataBytes[i] = padBytes[p % 2] ?? 0xec
  }

  const blockDataLen = spec.totalDataCodewords / spec.blocks
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  for (let b = 0; b < spec.blocks; b++) {
    const slice = dataBytes.subarray(b * blockDataLen, (b + 1) * blockDataLen)
    dataBlocks.push(slice)
    ecBlocks.push(rsComputeRemainder(slice, spec.ecCodewordsPerBlock))
  }

  const interleaved: number[] = []
  for (let i = 0; i < blockDataLen; i++) {
    for (let b = 0; b < spec.blocks; b++) interleaved.push(dataBlocks[b]?.[i] ?? 0)
  }
  for (let i = 0; i < spec.ecCodewordsPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) interleaved.push(ecBlocks[b]?.[i] ?? 0)
  }

  const allBits: number[] = []
  for (const cw of interleaved) {
    for (let i = 7; i >= 0; i--) allBits.push((cw >> i) & 1)
  }

  const size = 17 + 4 * spec.version
  const modules: boolean[][] = Array.from({ length: size }, () => Array.from({ length: size }, () => false))
  const isFunction: boolean[][] = Array.from({ length: size }, () => Array.from({ length: size }, () => false))

  const setFunctionModule = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return
    const rowMod = modules[r]
    const rowFn = isFunction[r]
    if (rowMod && rowFn) {
      rowMod[c] = dark
      rowFn[c] = true
    }
  }

  const placeFinder = (topR: number, leftC: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        setFunctionModule(topR + dr, leftC + dc, inOuter && (onBorder || inCenter))
      }
    }
  }

  placeFinder(0, 0)
  placeFinder(0, size - 7)
  placeFinder(size - 7, 0)

  for (let i = 8; i < size - 8; i++) {
    setFunctionModule(6, i, i % 2 === 0)
    setFunctionModule(i, 6, i % 2 === 0)
  }

  const coords = spec.alignmentCoords
  for (let i = 0; i < coords.length; i++) {
    for (let j = 0; j < coords.length; j++) {
      const isFinderCorner = (i === 0 && j === 0) || (i === 0 && j === coords.length - 1) || (i === coords.length - 1 && j === 0)
      if (isFinderCorner) continue
      const cr = coords[i] ?? 0
      const cc = coords[j] ?? 0
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
          setFunctionModule(cr + dr, cc + dc, dark)
        }
      }
    }
  }

  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunctionModule(8, i, false)
      setFunctionModule(i, 8, false)
    }
  }
  for (let i = 0; i < 8; i++) setFunctionModule(8, size - 1 - i, false)
  for (let i = 0; i < 7; i++) setFunctionModule(size - 1 - i, 8, false)
  setFunctionModule(size - 8, 8, true)

  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version)
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = size - 11 + (i % 3)
      setFunctionModule(a, b, dark)
      setFunctionModule(b, a, dark)
    }
  }

  let bitIdx = 0
  let upward = true
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    const colBase = rightCol === 6 ? 5 : rightCol
    if (rightCol === 6) rightCol = 5
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (let dc = 0; dc < 2; dc++) {
        const c = colBase - dc
        if (!isFunction[r]?.[c]) {
          const rowMod = modules[r]
          if (rowMod) {
            rowMod[c] = bitIdx < allBits.length ? (allBits[bitIdx] ?? 0) === 1 : false
          }
          bitIdx++
        }
      }
    }
    upward = !upward
  }

  const writeFormatInfo = (grid: boolean[][], mask: number) => {
    const fmt = computeFormatBitsLevelL(mask)
    const setCell = (r: number, c: number, val: boolean) => {
      const row = grid[r]
      if (row) row[c] = val
    }
    const tlCols = [0, 1, 2, 3, 4, 5, 7, 8]
    for (let idx = 0; idx < tlCols.length; idx++) {
      setCell(8, tlCols[idx] ?? 0, ((fmt >> (14 - idx)) & 1) === 1)
    }
    const tlRows = [7, 5, 4, 3, 2, 1, 0]
    for (let idx = 0; idx < tlRows.length; idx++) {
      setCell(tlRows[idx] ?? 0, 8, ((fmt >> (6 - idx)) & 1) === 1)
    }
    for (let idx = 0; idx < 7; idx++) {
      setCell(size - 1 - idx, 8, ((fmt >> (14 - idx)) & 1) === 1)
    }
    setCell(size - 8, 8, true)
    for (let idx = 0; idx < 8; idx++) {
      setCell(8, size - 8 + idx, ((fmt >> (7 - idx)) & 1) === 1)
    }
  }

  let bestGrid: boolean[][] = modules
  let bestScore = Number.POSITIVE_INFINITY
  for (let mask = 0; mask < 8; mask++) {
    const candidate = modules.map((row, r) => row.map((cell, c) => (!isFunction[r]?.[c] && qrMaskBit(mask, r, c) ? !cell : cell)))
    writeFormatInfo(candidate, mask)
    const score = scoreQrPenalty(candidate, size)
    if (score < bestScore) {
      bestScore = score
      bestGrid = candidate
    }
  }

  return { version: spec.version, size, modules: bestGrid }
}

export function buildQrSvgGeometry(payloadUrl: string, quietZone = 4): { readonly viewBoxSize: number; readonly svgPath: string } {
  const qr = encodeQrCodeMatrix(payloadUrl)
  const viewBoxSize = qr.size + quietZone * 2
  const segments: string[] = []
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.modules[r]?.[c]) {
        segments.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`)
      }
    }
  }
  return { viewBoxSize, svgPath: segments.join('') }
}

function escapeXmlAttr(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export function renderBoothQrSvg(payloadUrl: string, label: string): string {
  const { viewBoxSize, svgPath } = buildQrSvgGeometry(payloadUrl, 4)
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewBoxSize} ${viewBoxSize}" width="320" height="320" shape-rendering="crispEdges" role="img" aria-label="${escapeXmlAttr(`Booth QR: ${label}`)}"><rect width="${viewBoxSize}" height="${viewBoxSize}" fill="#ffffff"/><path d="${svgPath}" fill="#111827"/></svg>`
}

// ============================================================================
// 2. Date Validation, Storefront URL & Live Static Site Publish (D6-01 & D6-02)
// ============================================================================

export function isValidIsoCalendarDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false
  const parts = raw.split('-').map((n) => Number(n))
  const year = parts[0] ?? 0
  const month = parts[1] ?? 0
  const day = parts[2] ?? 0
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false
  const dt = new Date(Date.UTC(year, month - 1, day))
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day
}

function toIsoDateString(val: unknown): string {
  if (val instanceof Date) return val.toISOString().slice(0, 10)
  const str = String(val ?? '').trim()
  return /^\d{4}-\d{2}-\d{2}/.test(str) ? str.slice(0, 10) : new Date().toISOString().slice(0, 10)
}

function sanitizePlainText(raw: string, maxLen: number): string {
  const cleaned = raw.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim()
  return (cleaned || 'Exhibition').slice(0, maxLen)
}

export function buildCheckinSlug(showName: string): string {
  const slugBase = showName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 32)
    .replace(/-+$/g, '')
  const suffix = randomBytes(2).toString('hex')
  return `${slugBase || 'booth'}-${suffix}`
}

export async function resolveTenantStorefrontHostnameInTx(tx: Pick<Tx, 'query'>, tenantId: string): Promise<string> {
  const res = await tx.query<{ slug: string; active_hostname: string | null }>(
    `SELECT t.slug,
            (SELECT d.hostname FROM site_domain d
              WHERE d.tenant_id = t.id AND d.status = 'ACTIVE'
              ORDER BY d.is_primary DESC, d.created_at ASC LIMIT 1) AS active_hostname
       FROM tenant t
      WHERE t.id = $1::uuid`,
    [tenantId],
  )
  const row = res.rows[0]
  const activeHost = (row?.active_hostname ?? '').trim().toLowerCase()
  if (activeHost && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(activeHost)) {
    return activeHost
  }
  const slug = (row?.slug ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
  const rootDomain =
    (process.env.PLATFORM_SITE_ROOT_DOMAIN ?? '')
      .trim()
      .toLowerCase()
      .replace(/^\.+|\.+$/g, '') || 'sites.neutral-host.test'
  return `${slug || 'merchant-site'}.${rootDomain}`
}

export function buildBoothLandingUrl(hostname: string, checkinSlug: string): string {
  return `https://${hostname}/checkin/${checkinSlug}?utm_source=booth_qr&utm_campaign=${encodeURIComponent(checkinSlug)}`
}

function buildBoothLandingPageData(show: {
  readonly showName: string
  readonly cityCountry: string
  readonly boothNo: string
  readonly startsOn: string
  readonly endsOn: string
}): PageData {
  const safeName = sanitizePlainText(show.showName, 76)
  const safeVenue = sanitizePlainText(show.cityCountry, 80)
  const safeBooth = sanitizePlainText(show.boothNo, 50)
  return {
    root: {
      props: {
        title: sanitizePlainText(`${safeName} · Booth ${safeBooth}`, 115),
        description: sanitizePlainText(`Visit us at ${safeName} (${show.startsOn} to ${show.endsOn}) in ${safeVenue}, Booth ${safeBooth}.`, 300),
      },
    },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'booth-hero',
          _v: 1,
          eyebrow: sanitizePlainText(`${show.startsOn} – ${show.endsOn} · ${safeVenue}`, 58),
          headline: safeName,
          subheadline: sanitizePlainText(`Meet our engineering export team at Booth ${safeBooth} (${safeVenue}) or leave your RFQ below.`, 210),
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'RichText',
        props: {
          id: 'booth-schedule-info',
          _v: 1,
          width: 'normal',
          content: {
            blocks: [
              { type: 'h', level: 2, children: [{ text: 'Exhibition & Booth Schedule' }] },
              {
                type: 'ul',
                items: [
                  [{ text: `Exhibition: ${safeName}` }],
                  [{ text: `Dates: ${show.startsOn} to ${show.endsOn}` }],
                  [{ text: `Venue: ${safeVenue} · Booth ${safeBooth}` }],
                ],
              },
            ],
          },
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'booth-inquiry-form',
          _v: 1,
          title: sanitizePlainText(`Booth ${safeBooth} Check-In & Catalog Request`, 78),
          intro: sanitizePlainText(`Submit your requirements from ${safeName} and receive tailored technical specifications.`, 230),
          extraFields: ['company', 'country', 'phone'],
          submitLabel: 'Submit Booth Inquiry',
          successMessage: 'Thank you for visiting our booth. Our team has logged your inquiry.',
          consentText: 'By submitting this booth check-in form, you agree that we process your contact details to respond to your inquiry.',
        },
      },
    ],
  } as unknown as PageData
}

interface SyncableShowRow {
  readonly id: string
  readonly show_name: string
  readonly city_country: string
  readonly booth_no: string
  readonly checkin_slug: string
  readonly starts_on: Date | string
  readonly ends_on: Date | string
  readonly booth_page_id: string | null
}

function buildExhibitionShowcaseBlock(shows: readonly SyncableShowRow[]) {
  const items = shows.slice(0, 20).map((s) => {
    const line = sanitizePlainText(
      `${s.show_name} (${toIsoDateString(s.starts_on)} to ${toIsoDateString(s.ends_on)}) — ${s.city_country} · Booth ${s.booth_no}`,
      400,
    )
    const nodes: Record<string, unknown>[] = [{ text: line }]
    if (s.booth_page_id) {
      nodes.push({ text: ' · ' })
      nodes.push({ text: 'Booth Check-In Page', link: { kind: 'page', pageId: s.booth_page_id } })
    }
    return nodes
  })

  return {
    type: 'RichText',
    props: {
      id: 'd6-exhibitions-showcase',
      _v: 1,
      width: 'normal',
      content: {
        blocks: [
          { type: 'h', level: 2, children: [{ text: 'Trade Shows & Exhibition Schedule' }] },
          {
            type: 'ul',
            items: items.length > 0 ? items : [[{ text: 'Exhibition schedule updated.' }]],
          },
        ],
      },
    },
  }
}

function mergeShowcaseBlockIntoPage(existing: PageData | undefined, fallbackTitle: string, showcaseBlock: Record<string, unknown>): PageData {
  const heroDefaults = structuredClone((coreRegistry.get('Hero')?.defaults ?? {}) as Record<string, unknown>)
  const formDefaults = structuredClone((coreRegistry.get('InquiryForm')?.defaults ?? {}) as Record<string, unknown>)
  const base: PageData = existing
    ? structuredClone(existing)
    : ({
        root: { props: { title: sanitizePlainText(fallbackTitle, 115) } },
        content: [
          { type: 'Hero', props: { ...heroDefaults, id: 'exhibitions-hero', _v: 1, headline: sanitizePlainText(fallbackTitle, 85) } },
          { type: 'InquiryForm', props: { ...formDefaults, id: 'exhibitions-form', _v: 1 } },
        ],
      } as unknown as PageData)

  const content = [...base.content]
  const existingIdx = content.findIndex((b) => b.props.id === 'd6-exhibitions-showcase')
  if (existingIdx >= 0) {
    content[existingIdx] = showcaseBlock as unknown as PageData['content'][number]
  } else {
    const formIdx = content.findIndex((b) => b.type === 'InquiryForm')
    if (formIdx >= 0) {
      content.splice(formIdx, 0, showcaseBlock as unknown as PageData['content'][number])
    } else {
      content.push(showcaseBlock as unknown as PageData['content'][number])
    }
  }
  return {
    ...base,
    content,
  }
}

export interface SyncShowDraftOutcome {
  readonly draftSaved: boolean
  readonly reason?: string
  readonly siteId: string | null
  readonly locale: SiteLocale | null
  readonly boothPageId: string | null
  readonly boothRoute: string | null
  readonly targetShowcaseRoute: string | null
  readonly homePageId: string | null
  readonly homePageData: PageData | null
  readonly homeDraftVersion: number | null
}

export async function syncShowToTenantSiteInTx(tx: Tx, session: AdminSession, showId: string): Promise<SyncShowDraftOutcome> {
  const empty: SyncShowDraftOutcome = {
    draftSaved: false,
    siteId: null,
    locale: null,
    boothPageId: null,
    boothRoute: null,
    targetShowcaseRoute: null,
    homePageId: null,
    homePageData: null,
    homeDraftVersion: null,
  }
  const canEdit = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [session.tenantId])
  if (canEdit.rows[0]?.allowed !== true) {
    return { ...empty, reason: 'forbidden_page_edit' }
  }

  const siteRes = await tx.query<{ id: string; default_locale: string; locales: string[] }>(
    `SELECT id::text AS id, default_locale, locales FROM site WHERE tenant_id = $1::uuid ORDER BY created_at ASC LIMIT 1`,
    [session.tenantId],
  )
  const site = siteRes.rows[0]
  if (!site) {
    return { ...empty, reason: 'site_not_provisioned' }
  }
  const locale = (site.default_locale || site.locales[0] || 'en') as SiteLocale

  const showRes = await tx.query<SyncableShowRow>(
    `SELECT id::text AS id, show_name, city_country, booth_no, checkin_slug, starts_on, ends_on, booth_page_id::text AS booth_page_id
       FROM trade_show_event
      WHERE tenant_id = $1::uuid AND id = $2::uuid
      FOR UPDATE`,
    [session.tenantId, showId],
  )
  const show = showRes.rows[0]
  if (!show) {
    return { ...empty, reason: 'show_not_found' }
  }

  const boothRoute = `/checkin/${show.checkin_slug}`
  const boothPageData = buildBoothLandingPageData({
    showName: show.show_name,
    cityCountry: show.city_country,
    boothNo: show.booth_no,
    startsOn: toIsoDateString(show.starts_on),
    endsOn: toIsoDateString(show.ends_on),
  })

  // (a) Create or update dedicated booth landing page /checkin/<checkin_slug>
  const existingBoothRes = await tx.query<{ id: string }>(
    `SELECT id::text AS id FROM page WHERE tenant_id = $1::uuid AND site_id = $2::uuid AND route = $3 LIMIT 1`,
    [session.tenantId, site.id, boothRoute],
  )
  let boothPageId = existingBoothRes.rows[0]?.id ?? null
  if (boothPageId) {
    const boothLock = await tx.query<{ locked_other: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM edit_lock l
          WHERE l.tenant_id = $1::uuid AND l.page_id = $2::uuid AND l.expires_at > now() AND l.holder_user_id <> $3::uuid
       ) AS locked_other`,
      [session.tenantId, boothPageId, session.userId],
    )
    if (!boothLock.rows[0]?.locked_other) {
      await replaceSitePageDraftInTx(tx, session, { pageId: boothPageId, locale, page: boothPageData })
    }
  } else {
    const created = await createSitePageInTx(tx, session, {
      route: boothRoute,
      pageType: 'CUSTOM',
      locale,
      title: sanitizePlainText(`${show.show_name} · Booth ${show.booth_no}`, 115),
      templatePage: boothPageData,
    })
    boothPageId = created.pageId
  }

  // Keep synced_to_site_at = NULL until live static release publish succeeds via runPublishRelease!
  await tx.query(
    `UPDATE trade_show_event
        SET booth_page_id = $3::uuid,
            synced_to_site_at = NULL
      WHERE tenant_id = $1::uuid AND id = $2::uuid`,
    [session.tenantId, showId, boothPageId],
  )

  // (b) Sync exhibition showcase block onto HOME page draft (or /exhibitions fallback if HOME is locked or absent)
  const allShowsRes = await tx.query<SyncableShowRow>(
    `SELECT id::text AS id, show_name, city_country, booth_no, checkin_slug, starts_on, ends_on, booth_page_id::text AS booth_page_id
       FROM trade_show_event
      WHERE tenant_id = $1::uuid
      ORDER BY starts_on DESC, created_at DESC
      LIMIT 25`,
    [session.tenantId],
  )
  const showcaseBlock = buildExhibitionShowcaseBlock(allShowsRes.rows)

  const homeRes = await tx.query<{ id: string; route: string; draft_data: { locales?: Record<string, PageData> } }>(
    `SELECT id::text AS id, route, draft_data
       FROM page
      WHERE tenant_id = $1::uuid AND site_id = $2::uuid AND page_type = 'HOME'
      LIMIT 1`,
    [session.tenantId, site.id],
  )
  const homePage = homeRes.rows[0]
  let useHome = false
  if (homePage) {
    const homeLock = await tx.query<{ locked_other: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM edit_lock l
          WHERE l.tenant_id = $1::uuid AND l.page_id = $2::uuid AND l.expires_at > now() AND l.holder_user_id <> $3::uuid
       ) AS locked_other`,
      [session.tenantId, homePage.id, session.userId],
    )
    useHome = !homeLock.rows[0]?.locked_other
  }

  let targetShowcaseRoute = '/'
  let homePageId: string | null = null
  let homePageData: PageData | null = null
  let homeDraftVersion: number | null = null

  if (useHome && homePage) {
    const updatedHome = mergeShowcaseBlockIntoPage(normalizeStoredPage(homePage.draft_data?.locales?.[locale]), 'Export Home', showcaseBlock)
    await replaceSitePageDraftInTx(tx, session, { pageId: homePage.id, locale, page: updatedHome })
    const homeVerRes = await tx.query<{ draft_version: number; draft_data: { locales?: Record<string, PageData> } }>(
      'SELECT draft_version, draft_data FROM page WHERE tenant_id = $1::uuid AND id = $2::uuid',
      [session.tenantId, homePage.id],
    )
    targetShowcaseRoute = homePage.route
    homePageId = homePage.id
    homePageData = homeVerRes.rows[0]?.draft_data?.locales?.[locale] ?? updatedHome
    homeDraftVersion = Number(homeVerRes.rows[0]?.draft_version ?? 1)
  } else {
    targetShowcaseRoute = '/exhibitions'
    const exhRes = await tx.query<{ id: string; draft_data: { locales?: Record<string, PageData> } }>(
      `SELECT id::text AS id, draft_data
         FROM page
        WHERE tenant_id = $1::uuid AND site_id = $2::uuid AND route = '/exhibitions'
        LIMIT 1`,
      [session.tenantId, site.id],
    )
    const exhPage = exhRes.rows[0]
    const updatedExh = mergeShowcaseBlockIntoPage(normalizeStoredPage(exhPage?.draft_data?.locales?.[locale]), 'Trade Shows & Exhibitions', showcaseBlock)
    if (exhPage) {
      await replaceSitePageDraftInTx(tx, session, { pageId: exhPage.id, locale, page: updatedExh })
    } else {
      await createSitePageInTx(tx, session, {
        route: '/exhibitions',
        pageType: 'CUSTOM',
        locale,
        title: 'Trade Shows & Exhibitions',
        templatePage: updatedExh,
      })
    }
  }

  return {
    draftSaved: true,
    siteId: site.id,
    locale,
    boothPageId,
    boothRoute,
    targetShowcaseRoute,
    homePageId,
    homePageData,
    homeDraftVersion,
  }
}

export interface LiveShowPublishOutcome {
  readonly publishedLive: boolean
  readonly releaseId: string | null
  readonly blockedCode: string | null
  readonly issues: readonly string[]
  /** Why it did not go live, for the page the form returns to */
  readonly params?: Readonly<Record<string, string>>
}

/**
 * Publishes BOTH the updated HOME showcase block AND all non-home authored pages (including `/checkin/<checkinSlug>`)
 * to `STOREFRONT_STATIC_ROOT` via `runPublishRelease`. Stamps `synced_to_site_at = now()` ONLY after `runPublishRelease` succeeds.
 */
export async function publishSyncedShowToLiveStorefront(
  db: Db,
  session: AdminSession,
  showId: string,
  draftOutcome: SyncShowDraftOutcome,
): Promise<LiveShowPublishOutcome> {
  if (!draftOutcome.draftSaved || !draftOutcome.siteId || !draftOutcome.locale) {
    return {
      publishedLive: false,
      releaseId: null,
      blockedCode: draftOutcome.reason ?? 'site_not_provisioned',
      issues: [],
    }
  }
  if (!draftOutcome.homePageId || !draftOutcome.homePageData || draftOutcome.homeDraftVersion === null) {
    return {
      publishedLive: false,
      releaseId: null,
      blockedCode: 'home_locked_or_missing',
      issues: ['Home page is currently locked or not created yet; exhibition draft pages were saved for next release.'],
    }
  }

  const published = await runPublishRelease(toPuckData(draftOutcome.homePageData), draftOutcome.locale, {
    hasExplicitTarget: true,
    target: {
      siteId: draftOutcome.siteId,
      pageId: draftOutcome.homePageId,
      expectedDraftVersion: draftOutcome.homeDraftVersion,
    },
  })

  if (!published.ok) {
    return {
      publishedLive: false,
      releaseId: null,
      blockedCode: published.code,
      issues: 'issues' in published ? published.issues : [published.message],
      params: publishBlockedParams(published),
    }
  }

  await markLiveArticlesPublished(db, session)
  fireAndForgetTenantWebhookEvent({ db, session, eventType: 'site.published', payload: { releaseId: published.releaseId, versionNumber: published.version } })

  await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    await tx.query(
      `UPDATE trade_show_event
          SET synced_to_site_at = now()
        WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [session.tenantId, showId],
    )
  })

  return {
    publishedLive: true,
    releaseId: published.releaseId,
    blockedCode: null,
    issues: [],
  }
}

// ============================================================================
// 3. Multi-Card Batch Recognition with Real Google Cloud Vision (D6-03)
// ============================================================================

export interface ParsedBusinessCardCandidate {
  readonly sourceLabel: string
  readonly fromVisionPhoto: boolean
  readonly buyerName: string
  readonly buyerCompany: string
  readonly buyerJobTitle: string | null
  readonly buyerWebsite: string | null
  readonly buyerEmail: string
  readonly buyerPhone: string | null
  readonly buyerCountryIso: string | null
  readonly note: string | null
}

export interface RejectedCardSummary {
  readonly sourceLabel: string
  readonly reason: string
}

export type BatchCardParseOutcome =
  | { readonly kind: 'ocr_unconfigured' }
  | { readonly kind: 'ocr_timeout' }
  | { readonly kind: 'ocr_upstream_error'; readonly status?: number }
  | {
      readonly kind: 'ok'
      readonly recognized: readonly ParsedBusinessCardCandidate[]
      readonly rejected: readonly RejectedCardSummary[]
    }

const EMAIL_FINDER_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/
const PHONE_FINDER_RE = /\+\d[\d\s().-]{6,22}\d/

function parseVcardBlock(block: string, sourceLabel: string): ParsedBusinessCardCandidate | RejectedCardSummary {
  const lines = block
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  let fn = ''
  let org = ''
  let email = ''
  let phone = ''
  let title = ''
  let website = ''
  let note = ''
  let country = ''

  for (const line of lines) {
    const colonIdx = line.indexOf(':')
    if (colonIdx <= 0) continue
    const rawKey = line.slice(0, colonIdx).toUpperCase()
    const propName = rawKey.split(';')[0] ?? ''
    const value = line.slice(colonIdx + 1).trim()
    if (!value) continue

    if (propName === 'FN') fn = value
    else if (propName === 'N' && !fn) {
      const parts = value
        .split(';')
        .map((p) => p.trim())
        .filter(Boolean)
      fn = parts.reverse().join(' ')
    } else if (propName === 'ORG') org = value.replace(/;+/g, ' ').trim()
    else if (propName === 'EMAIL' && !email) email = value.toLowerCase()
    else if (propName === 'TEL' && !phone) phone = value
    else if (propName === 'TITLE') title = value
    else if (propName === 'URL' && !website) website = value
    else if (propName === 'NOTE') note = value
    else if (propName === 'X-COUNTRY' && /^[A-Z]{2}$/i.test(value)) country = value.toUpperCase()
    else if (propName === 'ADR' && !country) {
      const adrParts = value.split(';')
      const lastPart = (adrParts[adrParts.length - 1] ?? '').trim().toUpperCase()
      if (/^[A-Z]{2}$/.test(lastPart)) country = lastPart
    }
  }

  if (!email || !EMAIL_FINDER_RE.test(email)) {
    return { sourceLabel, reason: 'missing_or_invalid_email' }
  }
  const combinedNote = [title, note].filter(Boolean).join(' · ') || null
  const fallbackName = email.split('@')[0]?.replace(/[._-]+/g, ' ') || 'Booth Contact'
  return {
    sourceLabel,
    fromVisionPhoto: false,
    buyerName: (fn || fallbackName).slice(0, 200),
    buyerCompany: (org || 'Exhibition Contact').slice(0, 300),
    buyerJobTitle: title ? title.slice(0, 200) : null,
    buyerWebsite: website ? website.slice(0, 500) : null,
    buyerEmail: email.slice(0, 320),
    buyerPhone: phone ? phone.slice(0, 50) : null,
    buyerCountryIso: /^[A-Z]{2}$/.test(country) ? country : null,
    note: combinedNote ? combinedNote.slice(0, 500) : null,
  }
}

export function splitCsvRow(line: string, delimiter = ','): string[] {
  const cells: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"'
        i++
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(cur.trim())
      cur = ''
    } else {
      cur += ch ?? ''
    }
  }
  cells.push(cur.trim())
  return cells
}

function parseCsvText(
  csvText: string,
  sourceLabel: string,
): { readonly recognized: readonly ParsedBusinessCardCandidate[]; readonly rejected: readonly RejectedCardSummary[] } {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length === 0) {
    return { recognized: [], rejected: [{ sourceLabel, reason: 'empty_csv' }] }
  }

  const firstCells = splitCsvRow(lines[0] ?? '').map((c) => c.toLowerCase())
  const hasHeader = !firstCells.some((c) => EMAIL_FINDER_RE.test(c)) && firstCells.some((c) => /email|mail|name|company/.test(c))
  const headerMap = {
    name: firstCells.findIndex((c) => /name|contact|buyer/.test(c)),
    company: firstCells.findIndex((c) => /company|org|firm/.test(c)),
    email: firstCells.findIndex((c) => /email|mail/.test(c)),
    country: firstCells.findIndex((c) => /country|iso/.test(c)),
    phone: firstCells.findIndex((c) => /phone|tel|mobile/.test(c)),
    note: firstCells.findIndex((c) => /note|interest|remark|title/.test(c)),
  }

  const recognized: ParsedBusinessCardCandidate[] = []
  const rejected: RejectedCardSummary[] = []
  const startRow = hasHeader ? 1 : 0

  for (let i = startRow; i < lines.length; i++) {
    const rowLabel = `${sourceLabel}#row${i + 1}`
    const cells = splitCsvRow(lines[i] ?? '')
    const emailIdx = hasHeader && headerMap.email >= 0 ? headerMap.email : cells.findIndex((c) => EMAIL_FINDER_RE.test(c))
    const rawEmail = (emailIdx >= 0 ? cells[emailIdx] : '')?.trim().toLowerCase() ?? ''
    const emailMatch = EMAIL_FINDER_RE.exec(rawEmail)
    if (!emailMatch) {
      rejected.push({ sourceLabel: rowLabel, reason: 'missing_or_invalid_email' })
      continue
    }
    const email = emailMatch[0].toLowerCase()
    const nameVal =
      (hasHeader && headerMap.name >= 0 ? cells[headerMap.name] : cells.find((c, idx) => idx !== emailIdx && c.length > 1 && !/^[A-Z]{2}$/.test(c))) ?? ''
    const companyVal =
      (hasHeader && headerMap.company >= 0
        ? cells[headerMap.company]
        : cells.find((c, idx) => idx !== emailIdx && c !== nameVal && c.length > 1 && !/^[A-Z]{2}$/.test(c))) ?? ''
    const rawCountry =
      (hasHeader && headerMap.country >= 0 ? cells[headerMap.country] : cells.find((c) => /^[A-Za-z]{2}$/.test(c.trim())))?.trim().toUpperCase() ?? ''
    const phoneVal = (hasHeader && headerMap.phone >= 0 ? cells[headerMap.phone] : cells.find((c) => PHONE_FINDER_RE.test(c)))?.trim() ?? ''
    const noteVal = (hasHeader && headerMap.note >= 0 ? cells[headerMap.note] : '')?.trim() ?? ''

    recognized.push({
      sourceLabel: rowLabel,
      fromVisionPhoto: false,
      buyerName: (nameVal.trim() || email.split('@')[0] || 'Card Contact').slice(0, 200),
      buyerCompany: (companyVal.trim() || 'Card Company').slice(0, 300),
      buyerJobTitle: null,
      buyerWebsite: null,
      buyerEmail: email.slice(0, 320),
      buyerPhone: phoneVal ? phoneVal.slice(0, 50) : null,
      buyerCountryIso: /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : null,
      note: noteVal ? noteVal.slice(0, 500) : null,
    })
  }
  return { recognized, rejected }
}

function parseFreeformCardSegment(segment: string, sourceLabel: string): ParsedBusinessCardCandidate | RejectedCardSummary {
  const emailMatch = EMAIL_FINDER_RE.exec(segment)
  if (!emailMatch) {
    return { sourceLabel, reason: 'missing_or_invalid_email' }
  }
  const email = emailMatch[0].toLowerCase()
  const tokens = segment
    .split(/\r?\n|\s*\|\s*/)
    .map((t) => t.trim())
    .filter(Boolean)

  let name = ''
  let company = ''
  let phone = ''
  let title = ''
  let country = ''
  const notes: string[] = []

  for (const tok of tokens) {
    const kv = /^(name|contact|company|org|organization|email|mail|phone|tel|mobile|country|iso|title|role|note|interest)\s*[:=]\s*(.+)$/i.exec(tok)
    if (kv) {
      const k = (kv[1] ?? '').toLowerCase()
      const v = (kv[2] ?? '').trim()
      if ((k === 'name' || k === 'contact') && !name) name = v
      else if ((k === 'company' || k === 'org' || k === 'organization') && !company) company = v
      else if ((k === 'phone' || k === 'tel' || k === 'mobile') && !phone) phone = v
      else if ((k === 'country' || k === 'iso') && /^[A-Za-z]{2}$/.test(v)) country = v.toUpperCase()
      else if ((k === 'title' || k === 'role') && !title) title = v
      else if (k === 'note' || k === 'interest') notes.push(v)
      continue
    }

    if (tok.toLowerCase().includes(email)) continue
    if (!country && /^[A-Z]{2}$/.test(tok)) {
      country = tok
      continue
    }
    const phoneHit = PHONE_FINDER_RE.exec(tok)
    if (phoneHit && !phone) {
      phone = phoneHit[0]
      continue
    }
    if (!company && /\b(GmbH|Ltd|Inc|Corp|LLC|PLC|AB|BV|SAS|AG|KK|Co\.|Company|Systems|Controls|Industrial)\b|公司|集团/i.test(tok)) {
      company = tok
      continue
    }
    if (!name) {
      name = tok
      continue
    }
    if (!company) {
      company = tok
      continue
    }
    notes.push(tok)
  }

  const combinedNotes = [title, ...notes].filter(Boolean).join(' · ')
  return {
    sourceLabel,
    fromVisionPhoto: false,
    buyerName: (name || email.split('@')[0]?.replace(/[._-]+/g, ' ') || 'Booth Contact').slice(0, 200),
    buyerCompany: (company || 'Exhibition Visitor').slice(0, 300),
    buyerJobTitle: title ? title.slice(0, 200) : null,
    buyerWebsite: null,
    buyerEmail: email.slice(0, 320),
    buyerPhone: phone ? phone.slice(0, 50) : null,
    buyerCountryIso: /^[A-Z]{2}$/.test(country) ? country : null,
    note: combinedNotes ? combinedNotes.slice(0, 500) : null,
  }
}

function parseNonImageCardText(
  rawText: string,
  sourceLabel: string,
): { readonly recognized: readonly ParsedBusinessCardCandidate[]; readonly rejected: readonly RejectedCardSummary[] } {
  const trimmed = rawText.trim()
  if (!trimmed) {
    return { recognized: [], rejected: [{ sourceLabel, reason: 'empty_text' }] }
  }

  if (/BEGIN:VCARD/i.test(trimmed)) {
    const blocks = trimmed.split(/BEGIN:VCARD/i).slice(1)
    const recognized: ParsedBusinessCardCandidate[] = []
    const rejected: RejectedCardSummary[] = []
    blocks.forEach((blk, idx) => {
      const endSplit = blk.split(/END:VCARD/i)[0] ?? blk
      const parsed = parseVcardBlock(endSplit, `${sourceLabel}#vcard${idx + 1}`)
      if ('buyerEmail' in parsed) recognized.push(parsed)
      else rejected.push(parsed)
    })
    return { recognized, rejected }
  }

  const rawBlocks = trimmed
    .split(/\r?\n\s*(?:---+|\r?\n)+\s*/)
    .map((b) => b.trim())
    .filter(Boolean)

  const segments: string[] = []
  for (const blk of rawBlocks) {
    const lines = blk
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    const linesWithEmails = lines.filter((l) => EMAIL_FINDER_RE.test(l))
    if (lines.length >= 2 && linesWithEmails.length >= 1 && lines.every((l) => l.includes(',') && !l.includes('|'))) {
      return parseCsvText(blk, sourceLabel)
    }
    if (linesWithEmails.length > 1 && lines.every((l) => l.includes('|') || EMAIL_FINDER_RE.test(l))) {
      segments.push(...lines)
    } else {
      segments.push(blk)
    }
  }

  const recognized: ParsedBusinessCardCandidate[] = []
  const rejected: RejectedCardSummary[] = []
  segments.forEach((seg, idx) => {
    const parsed = parseFreeformCardSegment(seg, `${sourceLabel}#card${idx + 1}`)
    if ('buyerEmail' in parsed) recognized.push(parsed)
    else rejected.push(parsed)
  })
  return { recognized, rejected }
}

export async function parseBatchBusinessCards(
  files: readonly File[],
  cardBatchText: string,
  visionOpts?: { readonly apiKey?: string; readonly fetchImpl?: typeof fetch; readonly timeoutMs?: number },
): Promise<BatchCardParseOutcome> {
  const recognized: ParsedBusinessCardCandidate[] = []
  const rejected: RejectedCardSummary[] = []

  for (const file of files) {
    if (file.size === 0 && !file.name) continue
    const label = file.name || 'uploaded-card'
    const lowerName = label.toLowerCase()
    const mime = (file.type || '').toLowerCase()
    const bytes = new Uint8Array(await file.arrayBuffer())

    if (bytes.length === 0) {
      rejected.push({ sourceLabel: label, reason: 'empty_file' })
      continue
    }

    const isImageFile = isCardImage(bytes) || mime.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(lowerName)
    if (isImageFile) {
      const visionAvailable = Boolean(visionOpts?.apiKey?.trim()) || isGoogleVisionConfigured()
      if (!visionAvailable) {
        return { kind: 'ocr_unconfigured' }
      }
      const ocr = await readCardLinesWithVision(Buffer.from(bytes), visionOpts)
      if (!ocr.ok) {
        if (ocr.reason === 'unconfigured') return { kind: 'ocr_unconfigured' }
        if (ocr.reason === 'timeout') return { kind: 'ocr_timeout' }
        return { kind: 'ocr_upstream_error', status: ocr.status }
      }

      const fields = parseCard(ocr.lines)
      const emailMatch = EMAIL_FINDER_RE.exec(fields.email.trim().toLowerCase())
      if (!cardWasRead(fields) || !emailMatch) {
        rejected.push({ sourceLabel: label, reason: 'missing_or_invalid_email' })
        continue
      }
      const normalizedEmail = emailMatch[0].toLowerCase()
      const normalizedWebsite =
        fields.website && !/\s/.test(fields.website) ? (/^https?:\/\//i.test(fields.website) ? fields.website : `https://${fields.website}`) : null

      recognized.push({
        sourceLabel: label,
        fromVisionPhoto: true,
        buyerName: (fields.name.trim() || normalizedEmail.split('@')[0]?.replace(/[._-]+/g, ' ') || 'Booth Contact').slice(0, 200),
        buyerCompany: (fields.company.trim() || 'Exhibition Contact').slice(0, 300),
        buyerJobTitle: fields.jobTitle.trim() ? fields.jobTitle.trim().slice(0, 200) : null,
        buyerWebsite: normalizedWebsite ? normalizedWebsite.slice(0, 500) : null,
        buyerEmail: normalizedEmail.slice(0, 320),
        buyerPhone: fields.phone.trim() ? fields.phone.trim().slice(0, 50) : null,
        buyerCountryIso: /^[A-Z]{2}$/.test(fields.country.trim().toUpperCase()) ? fields.country.trim().toUpperCase() : null,
        note: fields.jobTitle.trim() ? `Title: ${fields.jobTitle.trim()}`.slice(0, 500) : null,
      })
    } else if (lowerName.endsWith('.csv') || mime.includes('csv')) {
      const res = parseCsvText(Buffer.from(bytes).toString('utf8'), label)
      recognized.push(...res.recognized)
      rejected.push(...res.rejected)
    } else {
      const res = parseNonImageCardText(Buffer.from(bytes).toString('utf8'), label)
      recognized.push(...res.recognized)
      rejected.push(...res.rejected)
    }
  }

  if (cardBatchText.trim()) {
    const res = parseNonImageCardText(cardBatchText, 'batch_text')
    recognized.push(...res.recognized)
    rejected.push(...res.rejected)
  }

  return { kind: 'ok', recognized, rejected }
}

/**
 * Upserts a D4 CRM `company` + `contact` tagged with the source trade show name.
 * Only writes `source = 'CARD_OCR'` (`data_source = null`) when real Google Cloud Vision photo OCR ran (`fromVisionPhoto === true`).
 */
export async function upsertTradeShowCrmContactInTx(
  tx: Pick<Tx, 'query'>,
  session: AdminSession,
  show: { readonly showName: string; readonly boothNo: string },
  card: ParsedBusinessCardCandidate,
  verifiedCountry: string | null,
): Promise<string | null> {
  const canReply = await tx.query<{ ok: boolean }>(`SELECT app_member_can($1::uuid, 'inquiry.reply', 'write') AS ok`, [session.tenantId])
  if (canReply.rows[0]?.ok !== true) return null

  const showTag = show.showName.replace(/,/g, ' ').trim().slice(0, 80) || 'Trade Show'
  const crmSource = card.fromVisionPhoto ? 'CARD_OCR' : 'IMPORT'
  const crmDataSource = card.fromVisionPhoto ? null : `Trade Show: ${show.showName} (${show.boothNo})`.slice(0, 290)
  const e164Phone = card.buyerPhone ? toE164(card.buyerPhone) : null

  let companyId: string | null = null
  if (card.buyerCompany) {
    const domain = inferCompanyDomain(extractEmailDomain(card.buyerEmail), undefined)
    const findCompany = async () =>
      (
        await tx.query<{ id: string }>(
          `SELECT id::text AS id FROM company
            WHERE tenant_id = $1::uuid AND (email_domain = $2 OR lower(name) = lower($3))
            ORDER BY (email_domain = $2) DESC NULLS LAST, created_at ASC LIMIT 1`,
          [session.tenantId, domain, card.buyerCompany],
        )
      ).rows[0]?.id ?? null

    companyId = await findCompany()
    if (!companyId) {
      const insComp = await tx.query<{ id: string }>(
        `INSERT INTO company (tenant_id, name, email_domain, website, country, tags, source, data_source, created_by)
         VALUES ($1::uuid, $2, $3, $4, $5, ARRAY[$6]::text[], $7, $8, $9::uuid)
         ON CONFLICT (tenant_id, email_domain) DO NOTHING
         RETURNING id::text AS id`,
        [session.tenantId, card.buyerCompany, domain, card.buyerWebsite, verifiedCountry, showTag, crmSource, crmDataSource, session.userId],
      )
      companyId = insComp.rows[0]?.id ?? (await findCompany())
    }
  }

  const existingContact = await tx.query<{ id: string; tags: string[] }>(
    `SELECT id::text AS id, tags FROM contact WHERE tenant_id = $1::uuid AND email = $2 LIMIT 1`,
    [session.tenantId, card.buyerEmail],
  )
  const found = existingContact.rows[0]
  if (found) {
    if (!found.tags.includes(showTag) && found.tags.length < 30) {
      await tx.query(`UPDATE contact SET tags = array_append(tags, $3) WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, found.id, showTag])
    }
    return found.id
  }

  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO contact (
       tenant_id, company_id, name, job_title, email, phone,
       country, tags, source, data_source, created_by
     )
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, ARRAY[$8]::text[], $9, $10, $11::uuid)
     ON CONFLICT (tenant_id, email) DO NOTHING
     RETURNING id::text AS id`,
    [
      session.tenantId,
      companyId,
      card.buyerName || null,
      card.buyerJobTitle,
      card.buyerEmail,
      e164Phone,
      verifiedCountry,
      showTag,
      crmSource,
      crmDataSource,
      session.userId,
    ],
  )
  const contactId = inserted.rows[0]?.id ?? null
  if (contactId) {
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1::uuid, 'USER', $2::uuid, $3, 'contact', $4::uuid, $5::jsonb)`,
      [
        session.tenantId,
        session.userId,
        card.fromVisionPhoto ? 'contact.card_ocr' : 'contact.import',
        contactId,
        JSON.stringify({ showName: show.showName, boothNo: show.boothNo }),
      ],
    )
  }
  return contactId
}

// ============================================================================
// 4. F7 Per-Country Statutory Disclosures, Unsubscribe Tokens & Resend Dispatch
// ============================================================================

export const STRICT_PRIOR_OPT_IN_COUNTRIES = new Set([
  'DE',
  'AT',
  'CH',
  'FR',
  'IT',
  'ES',
  'NL',
  'BE',
  'PL',
  'SE',
  'DK',
  'FI',
  'NO',
  'IE',
  'PT',
  'GB',
  'CA',
  'SG',
  'MY',
  'JP',
  'KR',
  'AU',
  'VN',
])

export const OPT_OUT_B2B_COUNTRIES = new Set(['US'])

const COUNTRY_STATUTORY_LAWS: Readonly<Record<string, string>> = {
  DE: 'EU GDPR Art. 6(1)(a) & German UWG § 7(2) No. 2 (prior express opt-in provenance & commercial sender Impressum)',
  AT: 'EU GDPR Art. 6(1)(a) & Austrian TKG 2021 § 174 (prior express consent provenance)',
  CH: 'Swiss FADP & UWG Art. 3(1)(o) (prior consent provenance & sender identity)',
  GB: 'UK GDPR Art. 6(1)(a) & UK PECR Reg. 22 (prior consent provenance & corporate registration disclosure)',
  CA: 'Canada Anti-Spam Legislation (CASL s. 6: express opt-in provenance, sender legal identity, postal address & 60-day valid unsubscribe mechanism)',
  SG: 'Singapore PDPA & Spam Control Act (Cap. 311A: prior consent provenance, clear commercial header & working unsubscribe facility)',
  MY: 'Malaysia Personal Data Protection Act 2010 (PDPA s. 43: recorded consent & right to cease direct marketing)',
  VN: 'Vietnam Decree 91/2020/ND-CP on Anti-Spam Messages (explicit prior recipient opt-in & immediate opt-out link)',
  JP: 'Japan Act on Regulation of Transmission of Specified Electronic Mail (prior opt-in record, sender identity & opt-out endpoint)',
  KR: 'Korea Information and Communications Network Act Art. 50 (prior explicit opt-in & free-of-charge opt-out notice)',
  AU: 'Australia Spam Act 2003 (express/verifiable consent, accurate sender identification & functional 5-business-day unsubscribe link)',
  US: 'United States CAN-SPAM Act (15 U.S.C. § 7704: accurate commercial sender identity, valid physical postal address & 1-click opt-out unsubscribe URL)',
}

function statutoryLawLabelFor(iso: string): string {
  return (
    COUNTRY_STATUTORY_LAWS[iso] ??
    `EU GDPR Art. 6(1)(a) & ePrivacy Directive 2002/58/EC Art. 13 (${iso} verifiable prior opt-in provenance, controller legal entity & immediate opt-out right)`
  )
}

export interface CountryOutreachRuleVerdict {
  readonly countryIso: string
  readonly regime: 'STRICT_PRIOR_OPT_IN' | 'B2B_OPT_OUT_CAN_SPAM' | 'DEFAULT_PRIOR_OPT_IN' | 'UNVERIFIED_COUNTRY'
  readonly canSend: boolean
  readonly blockedReason: string | null
  readonly statutoryLaw: string
  readonly requiredDeclaration: string
}

export function evaluateCountryOutreachRule(
  countryIso: string | null | undefined,
  hasExplicitOptIn: boolean,
  countryVerified = true,
): CountryOutreachRuleVerdict {
  const iso = (countryIso ?? '').trim().toUpperCase()
  if (!countryVerified || !/^[A-Z]{2}$/.test(iso)) {
    return {
      countryIso: 'Unknown',
      regime: 'UNVERIFIED_COUNTRY',
      canSend: false,
      blockedReason: 'Recipient country is unverified; country rule cannot be determined.',
      statutoryLaw: 'Unverified Jurisdiction',
      requiredDeclaration: 'Blocked until recipient ISO-2 country is verified from primary record.',
    }
  }

  if (STRICT_PRIOR_OPT_IN_COUNTRIES.has(iso)) {
    const law = statutoryLawLabelFor(iso)
    return {
      countryIso: iso,
      regime: 'STRICT_PRIOR_OPT_IN',
      canSend: hasExplicitOptIn,
      blockedReason: hasExplicitOptIn ? null : `${iso} requires verifiable prior opt-in before commercial outreach (${law}).`,
      statutoryLaw: law,
      requiredDeclaration: hasExplicitOptIn
        ? `[${iso} GDPR/CASL/PDPA Statutory Disclosure] Governed by ${law}. Sent solely on recorded prior opt-in provenance with sender legal entity, physical postal address, and 1-click unsubscribe URL.`
        : `[${iso} GDPR/CASL/PDPA Compliance Notice] Governed by ${law}. Commercial outreach requires verifiable prior opt-in; prior marketing consent is not recorded for this contact.`,
    }
  }

  if (OPT_OUT_B2B_COUNTRIES.has(iso)) {
    const law = statutoryLawLabelFor(iso)
    return {
      countryIso: iso,
      regime: 'B2B_OPT_OUT_CAN_SPAM',
      canSend: true,
      blockedReason: null,
      statutoryLaw: law,
      requiredDeclaration: hasExplicitOptIn
        ? `[${iso} CAN-SPAM Statutory Notice] Governed by ${law}. Commercial B2B outreach sent with recorded prior marketing opt-in, displaying verified sender legal identity, physical postal address, and 1-click unsubscribe URL.`
        : `[${iso} CAN-SPAM Statutory Notice] Governed by ${law}. Commercial B2B outreach under opt-out rules (prior marketing consent not recorded), displaying verified sender legal identity, physical postal address, and 1-click unsubscribe URL.`,
    }
  }

  return {
    countryIso: iso,
    regime: 'DEFAULT_PRIOR_OPT_IN',
    canSend: hasExplicitOptIn,
    blockedReason: hasExplicitOptIn ? null : `${iso} defaults to strict prior opt-in requirement under platform outreach policy.`,
    statutoryLaw: `${iso} Direct Marketing Prior-Consent Standard`,
    requiredDeclaration: hasExplicitOptIn
      ? `[${iso} Prior-Consent Statutory Disclosure] Sent based on recorded prior opt-in provenance with sender legal entity, physical postal address, and 1-click unsubscribe URL.`
      : `[${iso} Prior-Consent Compliance Notice] Commercial outreach requires verifiable prior opt-in under platform policy; prior marketing consent is not recorded for this contact.`,
  }
}

export interface OutreachUnsubscribeClaims {
  readonly tenantId: string
  readonly sequenceId: string | null
  readonly email: string
  /** the language of the mail that carries the link; left out when it cannot be told */
  readonly language?: UnsubscribeLanguage
}

/** The language a mail body is written in, as far as the unsubscribe page speaks it */
function mailLanguage(text: string): UnsubscribeLanguage | undefined {
  const detected = detectMessageLanguage(text)
  // Han script alone does not say which Chinese: words written differently in the two do
  if (detected === 'zh') return /[們這個與請價聯絡產歡]/.test(text) ? 'zh-TW' : 'zh-CN'
  return isUnsubscribeLanguage(detected) ? detected : undefined
}

/** The language an outreach mail is named in: the draft's, English when it cannot be told */
export function outreachLocale(draft: string | null | undefined): string {
  return mailLanguage(splitSubject(draft).body) ?? 'en'
}

const UUID_CHECK_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SIMPLE_EMAIL_CHECK_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

function readUnsubscribeMacMaterial(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.SESSION_SECRET?.trim() ?? ''
  if (configured) return configured
  if ((env.APP_PROFILE ?? '').trim() === 'local' || env.NODE_ENV === 'test') {
    return 'local-dev-f7-unsubscribe-hmac-material'
  }
  return ''
}

export function signOutreachUnsubscribeToken(claims: OutreachUnsubscribeClaims, env: NodeJS.ProcessEnv = process.env): string {
  const signingMaterial = readUnsubscribeMacMaterial(env)
  if (!signingMaterial) {
    throw new Error('unsubscribe_hmac_secret_unconfigured')
  }
  const normalizedEmail = claims.email.trim().toLowerCase()
  if (!UUID_CHECK_RE.test(claims.tenantId) || !SIMPLE_EMAIL_CHECK_RE.test(normalizedEmail)) {
    throw new Error('invalid_unsubscribe_token_claims')
  }
  const seqId = claims.sequenceId && UUID_CHECK_RE.test(claims.sequenceId) ? claims.sequenceId.toLowerCase() : null
  const payloadB64 = Buffer.from(
    JSON.stringify({
      v: 1,
      t: claims.tenantId.toLowerCase(),
      s: seqId,
      e: normalizedEmail,
      ...(claims.language ? { l: claims.language } : {}),
    }),
    'utf8',
  ).toString('base64url')
  const mac = createHmac('sha256', signingMaterial).update(`f7-unsub-v1.${payloadB64}`, 'utf8').digest('base64url')
  return `u1.${payloadB64}.${mac}`
}

export function verifyOutreachUnsubscribeToken(rawParam: unknown, env: NodeJS.ProcessEnv = process.env): OutreachUnsubscribeClaims | null {
  if (typeof rawParam !== 'string') return null
  const signingMaterial = readUnsubscribeMacMaterial(env)
  if (!signingMaterial) return null

  const parts = rawParam.trim().split('.')
  if (parts.length !== 3 || parts[0] !== 'u1') return null
  const payloadB64 = parts[1] ?? ''
  const providedMac = parts[2] ?? ''
  if (!payloadB64 || !providedMac) return null

  const expectedMac = createHmac('sha256', signingMaterial).update(`f7-unsub-v1.${payloadB64}`, 'utf8').digest('base64url')
  const a = Buffer.from(providedMac, 'utf8')
  const b = Buffer.from(expectedMac, 'utf8')
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      v?: unknown
      t?: unknown
      s?: unknown
      e?: unknown
      l?: unknown
    }
    if (parsed.v !== 1 || typeof parsed.t !== 'string' || typeof parsed.e !== 'string') return null
    const tenantId = parsed.t.trim().toLowerCase()
    const email = parsed.e.trim().toLowerCase()
    const sequenceId = typeof parsed.s === 'string' && UUID_CHECK_RE.test(parsed.s) ? parsed.s.toLowerCase() : null
    if (!UUID_CHECK_RE.test(tenantId) || !SIMPLE_EMAIL_CHECK_RE.test(email) || email.length > 320) return null
    return { tenantId, sequenceId, email, ...(isUnsubscribeLanguage(parsed.l) ? { language: parsed.l } : {}) }
  } catch {
    return null
  }
}

export function derivePublicOriginFromHeaders(headers: Pick<Headers, 'get'>): string | null {
  const rawHost = (headers.get('x-forwarded-host') ?? headers.get('host') ?? '').split(',')[0]?.trim() ?? ''
  if (!rawHost || rawHost.startsWith('0.0.0.0')) return null
  const rawProto = (headers.get('x-forwarded-proto') ?? '').split(',')[0]?.trim().toLowerCase() ?? ''
  const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : 'https'
  return `${proto}://${rawHost}`
}

function normalizeResolvableOutreachOrigin(rawCandidate: string | null | undefined, env: NodeJS.ProcessEnv, allowSyntheticTestHost: boolean): string | null {
  const trimmed = (rawCandidate ?? '').trim().replace(/\/+$/, '')
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  if (parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username || parsed.password) return null

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!host.includes('.')) return null
  if (host === 'localhost' || host.endsWith('.localhost')) return null
  if (host === '0.0.0.0' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host)) return null
  if (host === 'invalid' || host.endsWith('.invalid')) return null
  if (host === 'example' || host.endsWith('.example') || host === 'example.com' || host === 'example.org' || host === 'example.net') return null

  if (host === 'test' || host.endsWith('.test')) {
    const profile = (env.APP_PROFILE ?? '').trim().toLowerCase()
    const isRealDeployment = profile === 'production' || profile === 'staging' || env.NODE_ENV === 'production'
    if (isRealDeployment || !allowSyntheticTestHost || env.NODE_ENV !== 'test') {
      return null
    }
  }

  return parsed.origin
}

export function resolvePublicAdminOrigin(explicitOrigin?: string | null, env: NodeJS.ProcessEnv = process.env): string {
  const envOriginCandidates = [env.ADMIN_PUBLIC_ORIGIN, env.PUBLIC_ADMIN_ORIGIN, env.NEXT_PUBLIC_ADMIN_ORIGIN, env.NEXT_PUBLIC_APP_URL, env.APP_BASE_URL]
  for (const rawEnvOrigin of envOriginCandidates) {
    const validEnvOrigin = normalizeResolvableOutreachOrigin(rawEnvOrigin, env, false)
    if (validEnvOrigin) return validEnvOrigin
  }
  const domain = (env.ADMIN_CONTROL_PLANE_DOMAIN ?? '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
  if (domain) {
    const validDomainOrigin = normalizeResolvableOutreachOrigin(`https://${domain}`, env, false)
    if (validDomainOrigin) return validDomainOrigin
  }

  const validExplicit = normalizeResolvableOutreachOrigin(explicitOrigin, env, true)
  if (validExplicit) return validExplicit

  return ''
}

export function buildPublicUnsubscribeUrl(publicOrigin: string, claims: OutreachUnsubscribeClaims, env: NodeJS.ProcessEnv = process.env): string {
  const origin = resolvePublicAdminOrigin(publicOrigin, env)
  if (!origin) {
    throw new Error('unsubscribe_public_origin_unconfigured')
  }
  const signedValue = signOutreachUnsubscribeToken(claims, env)
  return `${origin}/api/public/unsubscribe/${encodeURIComponent(signedValue)}`
}

const PLACEHOLDER_POSTAL_ADDRESS_RE =
  /^(?:n\/?a|none|null|undefined|tbd|tba|todo|pending|unknown|unset|placeholder|test|address|company\s+address|registered\s+address|not\s+added\b.*|[-_./\s]+)$/i

export function isRealPhysicalPostalAddress(raw: string | null | undefined): boolean {
  const stripped = (raw ?? '')
    .trim()
    .replace(/\s*\([A-Z]{2}\)\s*$/i, '')
    .trim()
  if (stripped.length < 6) return false
  if (/^[A-Z]{2,3}$/i.test(stripped)) return false
  if (PLACEHOLDER_POSTAL_ADDRESS_RE.test(stripped)) return false
  if (!/[A-Za-z\u4e00-\u9fff]/.test(stripped)) return false
  return /\d/.test(stripped) || stripped.length >= 10 || /[\u4e00-\u9fff]{4,}/.test(stripped)
}

export interface BuiltCompliantOutreachEmail {
  readonly canSend: boolean
  readonly countryIso: string
  readonly regime: CountryOutreachRuleVerdict['regime']
  readonly statutoryDisclosure: string
  readonly textBody: string
  readonly headers: Readonly<Record<string, string>>
}

export function buildRecipientCompliantOutreachEmail(input: {
  readonly recipientCountryCode: string
  readonly hasExplicitOptIn?: boolean
  readonly countryVerified?: boolean
  readonly tenantLegalName: string
  readonly tenantAddressOrCountry: string
  readonly unsubscribeUrl: string
  readonly draftText: string
  readonly contactProvenance?: string | null
}): BuiltCompliantOutreachEmail {
  const hasOptIn = input.hasExplicitOptIn ?? true
  const verdict = evaluateCountryOutreachRule(input.recipientCountryCode, hasOptIn, input.countryVerified ?? true)
  const hasValidPostalAddress = isRealPhysicalPostalAddress(input.tenantAddressOrCountry)
  // the subject line at the head of a draft is not part of the body
  const body = splitSubject(input.draftText).body || '(Draft body pending human authoring)'
  const cleanUrl = input.unsubscribeUrl.trim()
  const statutoryDisclosure = verdict.requiredDeclaration
  const cleanProvenance = (input.contactProvenance ?? '').trim()
  // the labels follow the draft's language; the statutory declaration stays as it is written
  const words = FOOTER_WORDS[mailLanguage(body) ?? 'en']
  const provenanceLine = cleanProvenance ? `${words.provenance}: ${cleanProvenance} (${hasOptIn ? words.optIn : words.noOptIn})` : null
  const textBody = [
    body,
    '',
    '---',
    `${words.sender}: ${input.tenantLegalName}`,
    `${words.address}: ${input.tenantAddressOrCountry}`,
    ...(provenanceLine ? [provenanceLine] : []),
    `${words.disclosure} (${verdict.countryIso}): ${statutoryDisclosure}`,
    `${words.unsubscribe}: ${cleanUrl}`,
  ].join('\n')

  return {
    canSend: verdict.canSend && hasValidPostalAddress,
    countryIso: verdict.countryIso,
    regime: verdict.regime,
    statutoryDisclosure,
    textBody,
    headers: {
      'List-Unsubscribe': `<${cleanUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  }
}

const WARMUP_STAGE_CAPS: Readonly<Record<number, number>> = {
  1: 20,
  2: 50,
  3: 100,
  4: 200,
}

export function computeWarmupDailyCap(warmupStage: number): number {
  const stage = Math.max(1, Math.min(4, Math.trunc(warmupStage || 1)))
  return WARMUP_STAGE_CAPS[stage] ?? 20
}

export function computeEffectiveDailyCap(dailySendCap: number, warmupStage: number): number {
  return Math.max(1, Math.min(dailySendCap, computeWarmupDailyCap(warmupStage)))
}

export function isOutreachResendConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.RESEND_API_KEY?.trim())
}

export interface EligibleOutreachRecipient {
  readonly email: string
  readonly country: string
  readonly hasOptIn: boolean
  readonly contactProvenance?: string | null
}

interface RawCandidateContact {
  readonly email: string
  readonly country: string | null
  readonly countryVerified: boolean
  readonly hasOptIn: boolean
  readonly contactProvenance: string | null
  readonly inTradeShowAudience: boolean
  readonly inExistingBuyersAudience: boolean
  readonly inWhitepaperAudience: boolean
  readonly suppressed: boolean
}

async function loadTenantUnifiedCandidateContactsInTx(tx: Pick<Tx, 'query'>, tenantId: string): Promise<readonly RawCandidateContact[]> {
  const res = await tx.query<{
    email: string
    country: string | null
    country_verified: boolean
    has_opt_in: boolean
    provenance_note: string | null
    in_trade_show: boolean
    in_existing_buyers: boolean
    in_whitepaper: boolean
    suppressed: boolean
  }>(
    `WITH raw_pool AS (
       SELECT lower(btrim(l.buyer_email)) AS email,
              CASE WHEN l.country_verified AND l.buyer_country ~ '^[A-Z]{2}$' THEN btrim(l.buyer_country) ELSE NULL END AS country,
              l.country_verified AS country_verified,
              l.outreach_consent AS has_opt_in,
              ('Trade show booth capture: ' || e.show_name || ' (' || e.booth_no || ')') AS provenance_note,
              true AS in_trade_show,
              EXISTS (
                SELECT 1 FROM inquiry i
                  JOIN quote q ON q.tenant_id = i.tenant_id AND q.inquiry_id = i.id
                 WHERE i.tenant_id = $1::uuid
                   AND lower(btrim(i.buyer_email)) = lower(btrim(l.buyer_email))
                   AND q.status IN ('SENT', 'VIEWED', 'ACCEPTED')
              ) AS in_existing_buyers,
              EXISTS (
                SELECT 1 FROM content_gated_lead_capture c
                 WHERE c.tenant_id = $1::uuid
                   AND c.buyer_email_norm = lower(btrim(l.buyer_email))
              ) AS in_whitepaper
         FROM trade_show_lead l
         JOIN trade_show_event e ON e.tenant_id = l.tenant_id AND e.id = l.show_id
        WHERE l.tenant_id = $1::uuid
       UNION ALL
       SELECT d.buyer_email_norm AS email,
              btrim(d.buyer_country) AS country,
              d.country_verified AS country_verified,
              (d.explicit_opt_in AND d.unsubscribed_at IS NULL) AS has_opt_in,
              btrim(d.source_statement) AS provenance_note,
              (d.declared_source = 'OWN_TRADE_SHOW_LIST') AS in_trade_show,
              (d.declared_source = 'OWN_PAST_CUSTOMERS') AS in_existing_buyers,
              (d.declared_source = 'OWN_WEBSITE_SUBSCRIBERS') AS in_whitepaper
         FROM outreach_declared_contact d
        WHERE d.tenant_id = $1::uuid
     )
     SELECT p.email,
            max(p.country) AS country,
            bool_or(p.country_verified AND p.country IS NOT NULL) AS country_verified,
            bool_or(p.has_opt_in) AS has_opt_in,
            max(NULLIF(p.provenance_note, '')) AS provenance_note,
            bool_or(p.in_trade_show) AS in_trade_show,
            bool_or(p.in_existing_buyers) AS in_existing_buyers,
            bool_or(p.in_whitepaper) AS in_whitepaper,
            EXISTS (SELECT 1 FROM suppression_list s WHERE s.tenant_id = $1::uuid AND s.email = p.email) AS suppressed
       FROM raw_pool p
      WHERE p.email <> ''
      GROUP BY p.email
      ORDER BY p.email ASC`,
    [tenantId],
  )
  return res.rows.map((r) => ({
    email: r.email,
    country: r.country,
    countryVerified: Boolean(r.country_verified),
    hasOptIn: Boolean(r.has_opt_in),
    contactProvenance: typeof r.provenance_note === 'string' && r.provenance_note.trim() ? r.provenance_note.trim() : null,
    inTradeShowAudience: Boolean(r.in_trade_show),
    inExistingBuyersAudience: Boolean(r.in_existing_buyers),
    inWhitepaperAudience: Boolean(r.in_whitepaper),
    suppressed: Boolean(r.suppressed),
  }))
}

function contactMatchesAudienceSource(c: RawCandidateContact, audienceSource: string): boolean {
  if (audienceSource === 'TRADE_SHOW_OPTIN') return c.inTradeShowAudience
  if (audienceSource === 'EXISTING_BUYERS') return c.inExistingBuyersAudience
  if (audienceSource === 'GATED_WHITEPAPER_LEADS') return c.inWhitepaperAudience
  return false
}

export async function listEligibleOutreachRecipientsInTx(
  tx: Pick<Tx, 'query'>,
  tenantId: string,
  audienceSource: string,
): Promise<readonly EligibleOutreachRecipient[]> {
  const pool = await loadTenantUnifiedCandidateContactsInTx(tx, tenantId)
  const eligible: EligibleOutreachRecipient[] = []
  for (const c of pool) {
    if (c.suppressed || !contactMatchesAudienceSource(c, audienceSource)) continue
    const verdict = evaluateCountryOutreachRule(c.country, c.hasOptIn, c.countryVerified)
    if (verdict.canSend && c.country) {
      eligible.push({
        email: c.email,
        country: c.country.trim().toUpperCase(),
        hasOptIn: c.hasOptIn,
        contactProvenance: c.contactProvenance,
      })
    }
  }
  return eligible
}

export async function countUnifiedEligibleContactsInTx(tx: Pick<Tx, 'query'>, tenantId: string, audienceSource: string): Promise<number> {
  // A campaign's audience is the workspace's, and the number is saved for everyone: count it as a session without a member,
  // so a restricted member's narrower view does not shrink it. Only the number leaves here.
  const me = await tx.query<{ id: string }>(`SELECT coalesce(current_setting('app.user_id', true), '') AS id`)
  await tx.query(`SELECT set_config('app.user_id', '', true)`)
  const count = (await listEligibleOutreachRecipientsInTx(tx, tenantId, audienceSource)).length
  await tx.query(`SELECT set_config('app.user_id', $1, true)`, [me.rows[0]?.id ?? ''])
  return count
}

export async function loadTenantSenderIdentityInTx(
  tx: Pick<Tx, 'query'>,
  tenantId: string,
): Promise<{ readonly legalName: string; readonly country: string; readonly postalAddress: string | null }> {
  const tenantRes = await tx.query<{ legal_name: string; country: string }>('SELECT legal_name, country FROM tenant WHERE id = $1::uuid', [tenantId])
  const legalName = tenantRes.rows[0]?.legal_name ?? 'Merchant Exporter'
  const country = (tenantRes.rows[0]?.country ?? 'SG').trim()
  const addrFactRes = await tx.query<{ value: unknown }>(
    `SELECT value
       FROM fact
      WHERE tenant_id = $1::uuid
        AND status = 'CONFIRMED'
        AND subject_type = 'COMPANY'
        AND attribute_key IN ('registered_address', 'company_address', 'factory_address', 'office_address', 'postal_address', 'mailing_address', 'address')
        AND (valid_until IS NULL OR valid_until > app_tenant_today($1::uuid))
      ORDER BY updated_at DESC
      LIMIT 5`,
    [tenantId],
  )
  let resolvedAddress = ''
  for (const row of addrFactRes.rows) {
    const candidate = displayFactValue(row.value, 'en').trim() || displayFactValue(row.value, 'zh-CN').trim()
    if (isRealPhysicalPostalAddress(candidate)) {
      resolvedAddress = candidate
      break
    }
  }
  // The confirmed address fact wins; otherwise company_profile (registered/factory/contacts) or invoice_profile.registered_address.
  if (!resolvedAddress) {
    const profileRes = await tx.query<{
      registered_address: string | null
      factory_address: string | null
      contact_addr: string | null
    }>(
      `SELECT registered_address, factory_address, contacts -> 'address' ->> 'value' AS contact_addr
         FROM company_profile
        WHERE tenant_id = $1::uuid`,
      [tenantId],
    )
    const pRow = profileRes.rows[0]
    for (const rawAddr of [pRow?.registered_address, pRow?.factory_address, pRow?.contact_addr]) {
      const candidate = (rawAddr ?? '').trim()
      if (isRealPhysicalPostalAddress(candidate)) {
        resolvedAddress = candidate
        break
      }
    }
  }
  let effectiveLegalName = legalName
  if (!resolvedAddress || !effectiveLegalName || effectiveLegalName === 'Merchant Exporter') {
    const invoiceRes = await tx.query<{ legal_name: string | null; registered_address: string | null }>(
      `SELECT legal_name, registered_address
         FROM invoice_profile
        WHERE tenant_id = $1::uuid
        ORDER BY version DESC, updated_at DESC
        LIMIT 1`,
      [tenantId],
    )
    const invRow = invoiceRes.rows[0]
    const invName = (invRow?.legal_name ?? '').trim()
    if ((!effectiveLegalName || effectiveLegalName === 'Merchant Exporter') && invName) {
      effectiveLegalName = invName
    }
    const invAddr = (invRow?.registered_address ?? '').trim()
    if (!resolvedAddress && isRealPhysicalPostalAddress(invAddr)) {
      resolvedAddress = invAddr
    }
  }
  if (!resolvedAddress) {
    return { legalName: effectiveLegalName, country, postalAddress: null }
  }
  const formatted = resolvedAddress.toUpperCase().endsWith(`(${country.toUpperCase()})`) ? resolvedAddress : `${resolvedAddress} (${country})`
  return { legalName: effectiveLegalName, country, postalAddress: formatted }
}

/** 发信台账只记收件人邮箱的摘要：audit_log 只增不改，不在里面留买家邮箱。 */
export function outreachRecipientKey(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex')
}

/**
 * F7-03：按台账算出本活动还没收过首封的人，并按最近 24 小时的实际发送量扣减日限额。
 * 预热限的是发信域，所以档位上限按租户合计，活动自设上限按本活动计。
 */
export async function planOutreachBatchInTx(
  tx: Pick<Tx, 'query'>,
  input: {
    readonly tenantId: string
    readonly sequenceId: string
    readonly recipients: readonly EligibleOutreachRecipient[]
    readonly dailySendCap: number
    readonly warmupStage: number
  },
): Promise<{ readonly pending: number; readonly batch: readonly EligibleOutreachRecipient[] }> {
  const res = await tx.query<{ sequence_id: string; recipient: string; net: number; recent_net: number }>(
    `SELECT a.target_id::text AS sequence_id, r.recipient,
            sum(CASE WHEN a.action = 'outreach.batch_reserved' THEN 1 ELSE -1 END)::int AS net,
            coalesce(sum(CASE WHEN a.action = 'outreach.batch_reserved' THEN 1 ELSE -1 END)
                       FILTER (WHERE a.created_at > now() - interval '24 hours'), 0)::int AS recent_net
       FROM audit_log a
       CROSS JOIN LATERAL jsonb_array_elements_text(a.metadata -> 'recipients') AS r(recipient)
      WHERE a.tenant_id = $1::uuid
        AND a.target_type = 'outreach_sequence'
        AND a.action IN ('outreach.batch_reserved', 'outreach.batch_undelivered')
      GROUP BY a.target_id, r.recipient`,
    [input.tenantId],
  )
  const sent = new Set<string>()
  let sequenceRecent = 0
  let tenantRecent = 0
  for (const row of res.rows) {
    const recent = Math.max(0, Number(row.recent_net))
    tenantRecent += recent
    if (row.sequence_id !== input.sequenceId) continue
    sequenceRecent += recent
    if (Number(row.net) > 0) sent.add(row.recipient)
  }
  const unsent = input.recipients.filter((r) => !sent.has(outreachRecipientKey(r.email)))
  const room = Math.min(input.dailySendCap - sequenceRecent, computeWarmupDailyCap(input.warmupStage) - tenantRecent)
  return { pending: unsent.length, batch: unsent.slice(0, Math.max(0, room)) }
}

export async function recordOutreachBatchInTx(
  tx: Pick<Tx, 'query'>,
  input: {
    readonly tenantId: string
    readonly userId: string
    readonly sequenceId: string
    readonly action: 'outreach.batch_reserved' | 'outreach.batch_undelivered'
    readonly emails: readonly string[]
  },
): Promise<void> {
  if (input.emails.length === 0) return
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ($1::uuid, 'USER', $2::uuid, $3, 'outreach_sequence', $4::uuid, $5::jsonb)`,
    [input.tenantId, input.userId, input.action, input.sequenceId, JSON.stringify({ recipients: input.emails.map(outreachRecipientKey) })],
  )
}

export async function dispatchOutreachBatchViaResend(params: {
  readonly sequenceId: string
  readonly tenantId: string
  readonly tenantLegalName: string
  /** the company's name in the mail's language, shown as the sender */
  readonly senderName?: string
  readonly replyTo?: string | null
  readonly tenantAddressOrCountry: string
  readonly draftText: string
  readonly recipients: readonly EligibleOutreachRecipient[]
  readonly effectiveDailyCap: number
  readonly publicOrigin: string
  readonly env?: NodeJS.ProcessEnv
  readonly fetchImpl?: typeof fetch
}): Promise<
  | { readonly ok: false; readonly reason: 'mail_unconfigured' }
  | { readonly ok: false; readonly reason: 'unsubscribe_public_origin_unconfigured' }
  | { readonly ok: false; readonly reason: 'sender_postal_address_required' }
  | { readonly ok: false; readonly reason: 'mail_upstream_failed'; readonly attemptedCount: number }
  | {
      readonly ok: true
      readonly deliveredCount: number
      readonly deliveredEmails: readonly string[]
      readonly attemptedCount: number
      readonly cappedCount: number
    }
> {
  const env = params.env ?? process.env
  const apiKey = env.RESEND_API_KEY?.trim() ?? ''
  if (!apiKey) {
    return { ok: false, reason: 'mail_unconfigured' }
  }
  if (!isRealPhysicalPostalAddress(params.tenantAddressOrCountry)) {
    return { ok: false, reason: 'sender_postal_address_required' }
  }
  const resolvedOrigin = resolvePublicAdminOrigin(params.publicOrigin, env)
  if (!resolvedOrigin) {
    return { ok: false, reason: 'unsubscribe_public_origin_unconfigured' }
  }
  const from = env.RESEND_FROM_EMAIL?.trim() || env.MAIL_FROM?.trim() || 'no-reply@residential-agent.com'
  const fetchImpl = params.fetchImpl ?? globalThis.fetch

  const { subject, body } = splitSubject(params.draftText)
  const language = mailLanguage(body)
  const senderName = (params.senderName || params.tenantLegalName).replace(/["<>\\\r\n]/g, '').trim()
  const fromAddress = from.match(/<([^>]+)>/)?.[1] ?? from
  const batch = params.recipients.slice(0, Math.max(1, params.effectiveDailyCap))
  const cappedCount = Math.max(0, params.recipients.length - batch.length)
  const deliveredEmails: string[] = []

  for (const recipient of batch) {
    const unsubscribeUrl = buildPublicUnsubscribeUrl(
      resolvedOrigin,
      {
        tenantId: params.tenantId,
        sequenceId: params.sequenceId,
        email: recipient.email,
        ...(language ? { language } : {}),
      },
      env,
    )
    const built = buildRecipientCompliantOutreachEmail({
      recipientCountryCode: recipient.country,
      hasExplicitOptIn: recipient.hasOptIn,
      countryVerified: true,
      tenantLegalName: params.tenantLegalName,
      tenantAddressOrCountry: params.tenantAddressOrCountry,
      unsubscribeUrl,
      draftText: params.draftText,
      contactProvenance: recipient.contactProvenance ?? null,
    })
    if (!built.canSend) continue

    try {
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: `"${senderName}" <${fromAddress}>`,
          to: [recipient.email],
          ...(params.replyTo ? { reply_to: params.replyTo } : {}),
          // the sequence's own name is the merchant's note to themselves and never goes out
          subject: subject || senderName,
          text: built.textBody,
          headers: built.headers,
        }),
        signal: AbortSignal.timeout(8000),
      })
      if (res.ok) {
        deliveredEmails.push(recipient.email)
      }
    } catch {
      // Individual network failure counted as undelivered
    }
  }

  const deliveredCount = deliveredEmails.length
  if (batch.length > 0 && deliveredCount === 0) {
    return { ok: false, reason: 'mail_upstream_failed', attemptedCount: batch.length }
  }

  return {
    ok: true,
    deliveredCount,
    deliveredEmails,
    attemptedCount: batch.length,
    cappedCount,
  }
}

export async function refreshAllSequencesEligibilityInTx(tx: Pick<Tx, 'query'>, tenantId: string): Promise<void> {
  const seqs = await tx.query<{ id: string; audience_source: string; status: string }>(
    `SELECT id::text AS id, audience_source, status FROM outreach_sequence WHERE tenant_id = $1::uuid FOR UPDATE`,
    [tenantId],
  )
  for (const seq of seqs.rows) {
    const eligible = await countUnifiedEligibleContactsInTx(tx, tenantId, seq.audience_source)
    if (seq.status === 'ACTIVE') {
      if (eligible <= 0) {
        await tx.query(
          `UPDATE outreach_sequence
              SET status = 'PAUSED', eligible_contacts_count = 0, enrolled_count = 0
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [tenantId, seq.id],
        )
      } else {
        await tx.query(
          `UPDATE outreach_sequence
              SET eligible_contacts_count = $3, enrolled_count = $3
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [tenantId, seq.id, eligible],
        )
      }
    } else {
      await tx.query(
        `UPDATE outreach_sequence
            SET eligible_contacts_count = $3, enrolled_count = 0
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [tenantId, seq.id, eligible],
      )
    }
  }
}

// ============================================================================
// 5. Workspace Read Models for /customers/trade-shows & /marketing/outreach
// ============================================================================

export interface D6ShowWorkspaceItem {
  readonly id: string
  readonly showName: string
  readonly cityCountry: string
  readonly boothNo: string
  readonly checkinSlug: string
  readonly startsOn: string
  readonly endsOn: string
  readonly boothCostMinor: number
  readonly currency: string
  readonly leadsCount: number
  readonly boothPageId: string | null
  readonly syncedToSiteAt: string | null
  readonly boothLandingUrl: string
  readonly qrViewBoxSize: number
  readonly qrSvgPath: string
  readonly boothVisitsCount: number
  readonly boothInquiriesCount: number
}

export interface D6LeadWorkspaceItem {
  readonly id: string
  readonly showId: string
  readonly showName: string
  readonly boothNo: string
  readonly buyerName: string
  readonly buyerCompany: string
  readonly buyerEmail: string
  readonly buyerCountry: string
  readonly countryVerified: boolean
  readonly outreachConsent: boolean
  readonly sourceMethod: string
  readonly interestNote: string | null
  readonly followupSent: boolean
}

export interface D6FollowupTaskItem {
  readonly id: string
  readonly showId: string
  readonly showName: string
  readonly boothNo: string
  readonly leadId: string
  readonly buyerName: string
  readonly buyerCompany: string
  readonly buyerEmail: string
  readonly dueOn: string
  readonly priority: 'HIGH' | 'NORMAL'
  readonly reminderNote: string
  readonly status: 'PENDING' | 'COMPLETED'
  readonly urgency: 'OVERDUE' | 'DUE_SOON' | 'UPCOMING' | 'COMPLETED'
  readonly completedAt: string | null
}

export interface D6ShowsOperationsWorkspace {
  readonly hasSite: boolean
  readonly visionConfigured: boolean
  readonly shows: readonly D6ShowWorkspaceItem[]
  readonly leads: readonly D6LeadWorkspaceItem[]
  readonly followupTasks: readonly D6FollowupTaskItem[]
}

export async function loadD6ShowsOperationsWorkspace(session: AdminSession): Promise<D6ShowsOperationsWorkspace> {
  const visionConfigured = isGoogleVisionConfigured()
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const hostname = await resolveTenantStorefrontHostnameInTx(tx, session.tenantId)
      const siteCheck = await tx.query<{ id: string }>('SELECT id::text AS id FROM site WHERE tenant_id = $1::uuid LIMIT 1', [session.tenantId])
      const hasSite = siteCheck.rows.length > 0

      const showsRes = await tx.query<Record<string, unknown>>(
        `SELECT e.id::text AS id,
                e.show_name,
                e.city_country,
                e.booth_no,
                e.checkin_slug,
                e.starts_on,
                e.ends_on,
                e.booth_cost_minor,
                e.currency,
                e.booth_page_id::text AS booth_page_id,
                e.synced_to_site_at,
                (SELECT count(*)::int FROM trade_show_lead l
                  WHERE l.tenant_id = e.tenant_id AND l.show_id = e.id) AS leads_cnt,
                (SELECT count(*)::int FROM analytics_event ae
                  WHERE ae.tenant_id = e.tenant_id
                    AND ae.event_type = 'PAGE_VIEW'
                    AND (
                      ae.page_path = '/checkin/' || e.checkin_slug
                      OR (ae.locale IS NOT NULL AND ae.page_path = '/' || ae.locale || '/checkin/' || e.checkin_slug)
                    )) AS booth_visits_cnt,
                (SELECT count(*)::int FROM inquiry i
                  WHERE i.tenant_id = e.tenant_id
                    AND i.is_test = false
                    AND i.status <> 'SPAM'
                    AND ${visibleInquirySql('i')}
                    AND (i.external_ref IS NULL OR i.external_ref NOT LIKE ('show:' || e.id::text || ':lead:%'))
                    AND (
                      i.utm ->> 'campaign' = e.checkin_slug
                      OR (
                        i.landing_url IS NOT NULL
                        AND (
                          i.landing_url = '/checkin/' || e.checkin_slug
                          OR i.landing_url LIKE '%/checkin/' || e.checkin_slug
                          OR i.landing_url LIKE '%/checkin/' || e.checkin_slug || '?%'
                          OR i.landing_url LIKE '%/checkin/' || e.checkin_slug || '#%'
                        )
                      )
                    )) AS web_booth_inquiries_cnt
           FROM trade_show_event e
          WHERE e.tenant_id = $1::uuid
          ORDER BY e.starts_on DESC, e.created_at DESC
          LIMIT 30`,
        [session.tenantId],
      )

      const leadsRes = await tx.query<Record<string, unknown>>(
        `SELECT l.id::text AS id,
                l.show_id::text AS show_id,
                e.show_name,
                e.booth_no,
                l.buyer_name,
                l.buyer_company,
                l.buyer_email,
                l.buyer_country,
                l.country_verified,
                l.outreach_consent,
                l.source_method,
                l.interest_note,
                l.followup_sent
           FROM trade_show_lead l
           JOIN trade_show_event e ON e.tenant_id = l.tenant_id AND e.id = l.show_id
          WHERE l.tenant_id = $1::uuid
          ORDER BY l.created_at DESC
          LIMIT 60`,
        [session.tenantId],
      )

      const tasksRes = await tx.query<Record<string, unknown>>(
        `SELECT t.id::text AS id,
                t.show_id::text AS show_id,
                e.show_name,
                e.booth_no,
                t.lead_id::text AS lead_id,
                l.buyer_name,
                l.buyer_company,
                l.buyer_email,
                t.due_on,
                t.priority,
                t.reminder_note,
                t.status,
                t.completed_at,
                app_tenant_today($1::uuid) AS today_date
           FROM trade_show_followup_task t
           JOIN trade_show_event e ON e.tenant_id = t.tenant_id AND e.id = t.show_id
           JOIN trade_show_lead l ON l.tenant_id = t.tenant_id AND l.id = t.lead_id
          WHERE t.tenant_id = $1::uuid
          ORDER BY (t.status = 'PENDING') DESC, t.due_on ASC, t.created_at DESC
          LIMIT 80`,
        [session.tenantId],
      )

      const shows: D6ShowWorkspaceItem[] = showsRes.rows.map((r) => {
        const checkinSlug = String(r.checkin_slug)
        const boothLandingUrl = buildBoothLandingUrl(hostname, checkinSlug)
        const qr = buildQrSvgGeometry(boothLandingUrl, 4)
        const leadsCount = Number(r.leads_cnt ?? 0)
        const webInquiries = Number(r.web_booth_inquiries_cnt ?? 0)
        return {
          id: String(r.id),
          showName: String(r.show_name),
          cityCountry: String(r.city_country),
          boothNo: String(r.booth_no),
          checkinSlug,
          startsOn: toIsoDateString(r.starts_on),
          endsOn: toIsoDateString(r.ends_on),
          boothCostMinor: Number(r.booth_cost_minor ?? 0),
          currency: String(r.currency ?? 'USD'),
          leadsCount,
          boothPageId: typeof r.booth_page_id === 'string' ? r.booth_page_id : null,
          syncedToSiteAt:
            r.synced_to_site_at instanceof Date ? r.synced_to_site_at.toISOString() : typeof r.synced_to_site_at === 'string' ? r.synced_to_site_at : null,
          boothLandingUrl,
          qrViewBoxSize: qr.viewBoxSize,
          qrSvgPath: qr.svgPath,
          boothVisitsCount: Number(r.booth_visits_cnt ?? 0),
          boothInquiriesCount: webInquiries,
        }
      })

      const leads: D6LeadWorkspaceItem[] = leadsRes.rows.map((r) => {
        const verified = Boolean(r.country_verified)
        const rawCountry = typeof r.buyer_country === 'string' ? r.buyer_country.trim() : ''
        return {
          id: String(r.id),
          showId: String(r.show_id),
          showName: String(r.show_name),
          boothNo: String(r.booth_no),
          buyerName: String(r.buyer_name),
          buyerCompany: String(r.buyer_company),
          buyerEmail: String(r.buyer_email),
          buyerCountry: verified && /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : 'Unknown',
          countryVerified: verified,
          outreachConsent: Boolean(r.outreach_consent),
          sourceMethod: String(r.source_method),
          interestNote: typeof r.interest_note === 'string' ? r.interest_note : null,
          followupSent: Boolean(r.followup_sent),
        }
      })

      const followupTasks: D6FollowupTaskItem[] = tasksRes.rows.map((r) => {
        const dueOn = toIsoDateString(r.due_on)
        const todayIso = toIsoDateString(r.today_date)
        const status = r.status === 'COMPLETED' ? 'COMPLETED' : 'PENDING'
        const soonDate = new Date(`${todayIso}T00:00:00.000Z`)
        soonDate.setUTCDate(soonDate.getUTCDate() + 3)
        const soonIso = soonDate.toISOString().slice(0, 10)
        const urgency = status === 'COMPLETED' ? 'COMPLETED' : dueOn < todayIso ? 'OVERDUE' : dueOn <= soonIso ? 'DUE_SOON' : 'UPCOMING'
        return {
          id: String(r.id),
          showId: String(r.show_id),
          showName: String(r.show_name),
          boothNo: String(r.booth_no),
          leadId: String(r.lead_id),
          buyerName: String(r.buyer_name),
          buyerCompany: String(r.buyer_company),
          buyerEmail: String(r.buyer_email),
          dueOn,
          priority: r.priority === 'HIGH' ? 'HIGH' : 'NORMAL',
          reminderNote: String(r.reminder_note),
          status,
          urgency,
          completedAt: r.completed_at instanceof Date ? r.completed_at.toISOString() : typeof r.completed_at === 'string' ? r.completed_at : null,
        }
      })

      return { hasSite, visionConfigured, shows, leads, followupTasks }
    })
  } catch {
    return { hasSite: false, visionConfigured, shows: [], leads: [], followupTasks: [] }
  }
}

export interface F7DeclaredContactItem {
  readonly id: string
  readonly buyerEmailNorm: string
  readonly buyerName: string
  readonly buyerCompany: string | null
  readonly buyerCountry: string
  readonly explicitOptIn: boolean
  readonly declaredSource: string
  readonly sourceStatement: string
  readonly canSendByCountryRule: boolean
  readonly countryRegime: string
  readonly suppressed: boolean
  readonly unsubscribedAt: string | null
}

export interface F7CountryComplianceRow {
  readonly country: string
  readonly regime: string
  readonly eligibleCount: number
  readonly blockedCount: number
  readonly suppressedCount: number
  readonly requiredDeclaration: string
}

export interface F7SequenceWorkspaceItem {
  readonly id: string
  readonly sequenceName: string
  readonly audienceSource: string
  readonly stepsCount: number
  readonly dailySendCap: number
  readonly warmupStage: number
  readonly warmupDailyCap: number
  readonly effectiveDailyCap: number
  readonly enrolledCount: number
  readonly eligibleContactsCount: number
  readonly queuedDispatchCount: number
  readonly sentCount: number
  readonly lastDispatchedAt: string | null
  readonly repliedCount: number
  readonly sentSampleCount: number
  readonly bounceCount: number
  readonly complaintCount: number
  readonly unsubscribedCount: number
  readonly protectionPausedReason: string | null
  readonly firstMessageDraft: string | null
  /** what the next send shows the buyer, for the merchant to read before sending */
  readonly buyerSubject: string
  readonly writtenSubject: string
  readonly draftBody: string
  readonly senderName: string
  readonly replyTo: string | null
  readonly firstMessageApprovedAt: string | null
  readonly firstEmailPreviewWithFooter: string
  readonly previewRecipientCountry: string
  readonly status: string
}

export interface F7CompliantOutreachWorkspace {
  readonly mailConfigured: boolean
  readonly sequences: readonly F7SequenceWorkspaceItem[]
  readonly declaredContacts: readonly F7DeclaredContactItem[]
  readonly countryBreakdown: readonly F7CountryComplianceRow[]
  readonly suppressedTotalCount: number
}

export async function loadF7CompliantOutreachWorkspace(session: AdminSession, publicOrigin?: string | null): Promise<F7CompliantOutreachWorkspace> {
  const mailConfigured = isOutreachResendConfigured()
  const resolvedOrigin = resolvePublicAdminOrigin(publicOrigin)
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const senderIdentity = await loadTenantSenderIdentityInTx(tx, session.tenantId)
      const pool = await loadTenantUnifiedCandidateContactsInTx(tx, session.tenantId)
      const countryMap = new Map<
        string,
        { regime: string; eligibleCount: number; blockedCount: number; suppressedCount: number; requiredDeclaration: string }
      >()

      for (const c of pool) {
        const verdict = evaluateCountryOutreachRule(c.country, c.hasOptIn, c.countryVerified)
        const key = verdict.countryIso
        const cur = countryMap.get(key) ?? {
          regime: verdict.regime,
          eligibleCount: 0,
          blockedCount: 0,
          suppressedCount: 0,
          requiredDeclaration: verdict.requiredDeclaration,
        }
        if (c.suppressed) {
          cur.suppressedCount++
        } else if (verdict.canSend) {
          cur.eligibleCount++
        } else {
          cur.blockedCount++
        }
        countryMap.set(key, cur)
      }

      const countryBreakdown: F7CountryComplianceRow[] = [...countryMap.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([country, stats]) => ({
          country,
          ...stats,
        }))

      const declaredRes = await tx.query<Record<string, unknown>>(
        `SELECT d.id::text AS id,
                d.buyer_email_norm,
                d.buyer_name,
                d.buyer_company,
                btrim(d.buyer_country) AS buyer_country,
                d.country_verified,
                d.explicit_opt_in,
                d.unsubscribed_at,
                d.declared_source,
                d.source_statement,
                EXISTS (SELECT 1 FROM suppression_list s WHERE s.tenant_id = d.tenant_id AND s.email = d.buyer_email_norm) AS suppressed
           FROM outreach_declared_contact d
          WHERE d.tenant_id = $1::uuid
          ORDER BY d.created_at DESC
          LIMIT 50`,
        [session.tenantId],
      )

      const declaredContacts: F7DeclaredContactItem[] = declaredRes.rows.map((r) => {
        const country = String(r.buyer_country ?? '')
        const unsubscribedAt =
          r.unsubscribed_at instanceof Date ? r.unsubscribed_at.toISOString() : typeof r.unsubscribed_at === 'string' ? r.unsubscribed_at : null
        const optIn = Boolean(r.explicit_opt_in) && unsubscribedAt === null
        const verdict = evaluateCountryOutreachRule(country, optIn, Boolean(r.country_verified))
        const suppressed = Boolean(r.suppressed) || unsubscribedAt !== null
        return {
          id: String(r.id),
          buyerEmailNorm: String(r.buyer_email_norm),
          buyerName: String(r.buyer_name),
          buyerCompany: typeof r.buyer_company === 'string' ? r.buyer_company : null,
          buyerCountry: country,
          explicitOptIn: optIn,
          declaredSource: String(r.declared_source),
          sourceStatement: String(r.source_statement),
          canSendByCountryRule: !suppressed && verdict.canSend,
          countryRegime: verdict.regime,
          suppressed,
          unsubscribedAt,
        }
      })

      const suppressedRes = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM suppression_list WHERE tenant_id = $1::uuid', [session.tenantId])
      const suppressedTotalCount = Number(suppressedRes.rows[0]?.n ?? 0)

      const seqRes = await tx.query<Record<string, unknown>>(
        `SELECT id::text AS id,
                sequence_name,
                audience_source,
                steps_count,
                daily_send_cap,
                warmup_stage,
                enrolled_count,
                eligible_contacts_count,
                queued_dispatch_count,
                sent_count,
                last_dispatched_at,
                replied_count,
                sent_sample_count,
                bounce_count,
                complaint_count,
                unsubscribed_count,
                protection_paused_reason,
                first_message_draft,
                first_message_approved_at,
                status
           FROM outreach_sequence
          WHERE tenant_id = $1::uuid
          ORDER BY created_at DESC
          LIMIT 30`,
        [session.tenantId],
      )

      const sequences: F7SequenceWorkspaceItem[] = []
      const replyTo = (await replySenderInTx(tx as Tx, '')).replyToEmail
      for (const r of seqRes.rows) {
        const seqId = String(r.id)
        const audienceSource = String(r.audience_source)
        const eligibleList = await listEligibleOutreachRecipientsInTx(tx, session.tenantId, audienceSource)
        const firstRecipient = eligibleList[0]
        const previewCountry = firstRecipient?.country ?? senderIdentity.country
        const previewEmail = firstRecipient?.email ?? 'preview-recipient@buyer.example'
        const previewHasOptIn = firstRecipient?.hasOptIn ?? false

        let previewUnsubUrl = resolvedOrigin ? `${resolvedOrigin}/api/public/unsubscribe/preview` : '/api/public/unsubscribe/preview'
        try {
          if (resolvedOrigin) {
            previewUnsubUrl = buildPublicUnsubscribeUrl(resolvedOrigin, {
              tenantId: session.tenantId,
              sequenceId: seqId,
              email: previewEmail,
            })
          } else {
            const signedPreviewValue = signOutreachUnsubscribeToken({
              tenantId: session.tenantId,
              sequenceId: seqId,
              email: previewEmail,
            })
            previewUnsubUrl = `/api/public/unsubscribe/${encodeURIComponent(signedPreviewValue)}`
          }
        } catch {
          // Fallback only if SESSION_SECRET is unset outside local/test
        }

        const dailyCap = Number(r.daily_send_cap ?? 40)
        const warmupStage = Number(r.warmup_stage ?? 1)
        const draft = typeof r.first_message_draft === 'string' ? r.first_message_draft : null
        const { subject, body } = splitSubject(draft)
        const senderName = (await sellerNameInTx(tx, outreachLocale(draft))).name || senderIdentity.legalName
        const preview = buildRecipientCompliantOutreachEmail({
          recipientCountryCode: previewCountry,
          hasExplicitOptIn: previewHasOptIn,
          countryVerified: true,
          tenantLegalName: senderIdentity.legalName,
          tenantAddressOrCountry: senderIdentity.postalAddress ?? 'Not added yet. Sending is refused until a company address is saved.',
          unsubscribeUrl: previewUnsubUrl,
          draftText: draft ?? '',
          contactProvenance: firstRecipient?.contactProvenance ?? null,
        })

        sequences.push({
          id: seqId,
          sequenceName: String(r.sequence_name),
          audienceSource,
          stepsCount: Number(r.steps_count ?? 3),
          dailySendCap: dailyCap,
          warmupStage,
          warmupDailyCap: computeWarmupDailyCap(warmupStage),
          effectiveDailyCap: computeEffectiveDailyCap(dailyCap, warmupStage),
          enrolledCount: Number(r.enrolled_count ?? 0),
          eligibleContactsCount: await countUnifiedEligibleContactsInTx(tx, session.tenantId, audienceSource),
          queuedDispatchCount: Number(r.queued_dispatch_count ?? 0),
          sentCount: Number(r.sent_count ?? 0),
          lastDispatchedAt:
            r.last_dispatched_at instanceof Date ? r.last_dispatched_at.toISOString() : typeof r.last_dispatched_at === 'string' ? r.last_dispatched_at : null,
          repliedCount: Number(r.replied_count ?? 0),
          sentSampleCount: Number(r.sent_sample_count ?? 0),
          bounceCount: Number(r.bounce_count ?? 0),
          complaintCount: Number(r.complaint_count ?? 0),
          unsubscribedCount: Number(r.unsubscribed_count ?? 0),
          protectionPausedReason: typeof r.protection_paused_reason === 'string' ? r.protection_paused_reason : null,
          firstMessageDraft: draft,
          buyerSubject: subject || senderName,
          writtenSubject: subject,
          draftBody: body,
          senderName,
          replyTo,
          firstMessageApprovedAt:
            r.first_message_approved_at instanceof Date
              ? r.first_message_approved_at.toISOString()
              : typeof r.first_message_approved_at === 'string'
                ? r.first_message_approved_at
                : null,
          firstEmailPreviewWithFooter: preview.textBody,
          previewRecipientCountry: previewCountry,
          status: String(r.status),
        })
      }

      return { mailConfigured, sequences, declaredContacts, countryBreakdown, suppressedTotalCount }
    })
  } catch {
    return { mailConfigured, sequences: [], declaredContacts: [], countryBreakdown: [], suppressedTotalCount: 0 }
  }
}

export function buildLeadCaptureKey(params: {
  readonly showId: string
  readonly buyerEmail: string
  readonly buyerName: string
  readonly buyerCompany: string
  readonly sourceMethod: string
  readonly verifiedCountry: string | null
  readonly outreachConsent: boolean
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        params.showId,
        params.buyerEmail,
        params.buyerName,
        params.buyerCompany,
        params.sourceMethod,
        params.verifiedCountry,
        params.outreachConsent,
      ]),
    )
    .digest('hex')
}
