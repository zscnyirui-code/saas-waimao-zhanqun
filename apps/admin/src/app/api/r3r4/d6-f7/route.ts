import { publicUrl } from '@platform/access-gate'
import { NextResponse } from 'next/server'
import {
  buildBoothLandingUrl,
  buildCheckinSlug,
  buildLeadCaptureKey,
  computeEffectiveDailyCap,
  computeWarmupDailyCap,
  countUnifiedEligibleContactsInTx,
  dispatchOutreachBatchViaResend,
  type EligibleOutreachRecipient,
  evaluateCountryOutreachRule,
  isOutreachResendConfigured,
  isValidIsoCalendarDate,
  listEligibleOutreachRecipientsInTx,
  loadTenantSenderIdentityInTx,
  parseBatchBusinessCards,
  planOutreachBatchInTx,
  publishSyncedShowToLiveStorefront,
  recordOutreachBatchInTx,
  refreshAllSequencesEligibilityInTx,
  renderBoothQrSvg,
  resolveTenantStorefrontHostnameInTx,
  type SyncShowDraftOutcome,
  syncShowToTenantSiteInTx,
  upsertTradeShowCrmContactInTx,
} from '@/server/d6-f7-operations-pg'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SIMPLE_EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
const ALLOWED_SINGLE_LEAD_SOURCES = ['BOOTH_QR', 'MANUAL_IMPORT'] as const
const ALLOWED_DECLARED_SOURCES = ['OWN_TRADE_SHOW_LIST', 'OWN_PAST_CUSTOMERS', 'OWN_WEBSITE_SUBSCRIBERS'] as const
const ALLOWED_AUDIENCE_SOURCES = ['EXISTING_BUYERS', 'TRADE_SHOW_OPTIN', 'GATED_WHITEPAPER_LEADS'] as const
const ALLOWED_SEQUENCE_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED'] as const

function parseTruthyFlag(raw: FormDataEntryValue | null): boolean {
  const val = String(raw ?? '')
    .trim()
    .toLowerCase()
  return val === 'true' || val === '1' || val === 'on'
}

interface DeclaredContactRowInput {
  readonly email: string
  readonly name: string
  readonly company: string | null
  readonly country: string
}

function detectCsvDelimiter(sample: string): ',' | ';' | '\t' {
  let inQuotes = false
  let commas = 0
  let semis = 0
  let tabs = 0
  for (let i = 0; i < sample.length; i++) {
    const ch = sample[i]
    if (ch === '"') {
      if (inQuotes && sample[i + 1] === '"') {
        i++
      } else {
        inQuotes = !inQuotes
      }
      continue
    }
    if (!inQuotes) {
      if (ch === ',') commas++
      else if (ch === ';') semis++
      else if (ch === '\t') tabs++
    }
  }
  if (tabs > commas && tabs >= semis && tabs > 0) return '\t'
  if (semis > commas && semis > 0) return ';'
  return ','
}

function tokenizeCsvRecords(rawText: string): readonly (readonly string[])[] {
  const cleaned = rawText.replace(/^\uFEFF/, '')
  const firstNonEmptyLine = cleaned.split(/\r?\n/).find((l) => l.trim().length > 0) ?? ''
  const delimiter = detectCsvDelimiter(firstNonEmptyLine)

  const rows: string[][] = []
  let currentRow: string[] = []
  let currentField = ''
  let inQuotes = false

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i] ?? ''
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          currentField += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        currentField += ch
      }
      continue
    }

    if (ch === '"' && currentField.trim() === '') {
      currentField = ''
      inQuotes = true
      continue
    }
    if (ch === delimiter) {
      currentRow.push(currentField.trim())
      currentField = ''
      continue
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && cleaned[i + 1] === '\n') i++
      currentRow.push(currentField.trim())
      currentField = ''
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow)
      }
      currentRow = []
      continue
    }
    currentField += ch
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim())
    if (currentRow.some((cell) => cell.length > 0)) {
      rows.push(currentRow)
    }
  }

  return rows
}

type HeaderColumnRole = 'email' | 'company' | 'name' | 'country' | null

function classifyHeaderCell(rawHeader: string): HeaderColumnRole {
  const norm = rawHeader
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
  if (!norm) return null
  if (/e-?mail|邮箱|邮件/.test(norm)) return 'email'
  if (/company|organization|enterprise|\borg\b|\bfirm\b|公司|企业|单位/.test(norm)) return 'company'
  if (/country|iso-?2|nation|国家|国别/.test(norm)) return 'country'
  if (/^(name|full[_\s-]*name|buyer[_\s-]*name|contact[_\s-]*name|contact|first[_\s-]*name|姓名|联系人|买家姓名|名称|名字)$/.test(norm)) {
    return 'name'
  }
  return null
}

function parseDeclaredContactLines(rawText: string): {
  readonly valid: readonly DeclaredContactRowInput[]
  readonly invalidLines: number
} {
  const rows = tokenizeCsvRecords(rawText)
  if (rows.length === 0) return { valid: [], invalidLines: 0 }

  let startIdx = 0
  let emailCol = -1
  let companyCol = -1
  let nameCol = -1
  let countryCol = -1
  let hasHeader = false

  const firstRow = rows[0] ?? []
  if (!firstRow.some((cell) => SIMPLE_EMAIL_RE.test(cell.toLowerCase()))) {
    firstRow.forEach((cell, colIdx) => {
      const role = classifyHeaderCell(cell)
      if (role === 'email' && emailCol < 0) emailCol = colIdx
      else if (role === 'company' && companyCol < 0) companyCol = colIdx
      else if (role === 'name' && nameCol < 0) nameCol = colIdx
      else if (role === 'country' && countryCol < 0) countryCol = colIdx
    })
    if (emailCol >= 0 || companyCol >= 0 || nameCol >= 0 || countryCol >= 0) {
      hasHeader = true
      startIdx = 1
    }
  }

  const dedupedByEmail = new Map<string, DeclaredContactRowInput>()
  let invalidLines = 0

  for (let idx = startIdx; idx < rows.length; idx++) {
    const parts = rows[idx] ?? []

    let emailIdx = -1
    if (hasHeader && emailCol >= 0) {
      const candidate = (parts[emailCol] ?? '').toLowerCase()
      if (SIMPLE_EMAIL_RE.test(candidate)) emailIdx = emailCol
    } else {
      emailIdx = parts.findIndex((p) => SIMPLE_EMAIL_RE.test(p.toLowerCase()))
    }
    if (emailIdx < 0) {
      invalidLines++
      continue
    }
    const email = (parts[emailIdx] ?? '').toLowerCase()
    if (email.length > 320) {
      invalidLines++
      continue
    }

    let countryIdx = -1
    if (hasHeader && countryCol >= 0) {
      const candidate = parts[countryCol] ?? ''
      if (/^[A-Za-z]{2}$/.test(candidate)) {
        countryIdx = countryCol
      }
    } else {
      for (let i = parts.length - 1; i >= 0; i--) {
        if (i === emailIdx || i === nameCol || i === companyCol) continue
        const cell = parts[i] ?? ''
        if (!/^[A-Za-z]{2}$/.test(cell)) continue
        // Protect 2-letter TitleCase surnames (e.g. "Li", "Wu", "Ng") in the name slot when a later country column exists
        if (!hasHeader && parts.length >= 3 && i === emailIdx + 1 && i < parts.length - 1 && /^[A-Z][a-z]$/.test(cell)) {
          continue
        }
        countryIdx = i
        break
      }
    }

    if (countryIdx < 0) {
      invalidLines++
      continue
    }
    const country = (parts[countryIdx] ?? '').toUpperCase()

    let name = ''
    let company: string | null = null
    if (hasHeader && (nameCol >= 0 || companyCol >= 0)) {
      const rawName = nameCol >= 0 ? (parts[nameCol] ?? '') : ''
      const rawCompany = companyCol >= 0 ? (parts[companyCol] ?? '') : ''
      if (nameCol < 0) {
        const fallbackName = parts.find((p, i) => i !== emailIdx && i !== countryIdx && i !== companyCol && p.length > 0) ?? ''
        name = (fallbackName || email.split('@')[0] || 'Contact').slice(0, 200)
      } else {
        name = (rawName || email.split('@')[0] || 'Contact').slice(0, 200)
      }
      if (companyCol < 0) {
        const fallbackCompany = parts.find((p, i) => i !== emailIdx && i !== countryIdx && i !== nameCol && p.length > 0) ?? ''
        company = fallbackCompany ? fallbackCompany.slice(0, 300) : null
      } else {
        company = rawCompany ? rawCompany.slice(0, 300) : null
      }
    } else {
      const remaining = parts.filter((_, i) => i !== emailIdx && i !== countryIdx && Boolean(parts[i]))
      name = (remaining[0] || email.split('@')[0] || 'Contact').slice(0, 200)
      company = remaining[1] ? remaining[1].slice(0, 300) : null
    }

    dedupedByEmail.set(email, { email, name, company, country })
  }

  return { valid: Array.from(dedupedByEmail.values()), invalidLines }
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const qrShowId = (url.searchParams.get('qr') ?? '').trim()
  if (!UUID_RE.test(qrShowId)) {
    return NextResponse.json({ code: 'invalid_qr_show_id' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } })
  }

  const session = await currentSession()
  if (!session) {
    return NextResponse.json({ code: 'unauthenticated' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } })
  }

  const db = await getDb()
  const found = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const memberRes = await tx.query<{ status: string }>('SELECT status FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid LIMIT 1', [
      session.tenantId,
      session.userId,
    ])
    if (memberRes.rows[0]?.status !== 'ACTIVE') {
      return { kind: 'forbidden' as const }
    }
    const showRes = await tx.query<{ show_name: string; booth_no: string; checkin_slug: string }>(
      'SELECT show_name, booth_no, checkin_slug FROM trade_show_event WHERE tenant_id = $1::uuid AND id = $2::uuid LIMIT 1',
      [session.tenantId, qrShowId],
    )
    const show = showRes.rows[0]
    if (!show) return { kind: 'not_found' as const }
    const hostname = await resolveTenantStorefrontHostnameInTx(tx, session.tenantId)
    const landingUrl = buildBoothLandingUrl(hostname, show.checkin_slug)
    const svg = renderBoothQrSvg(landingUrl, `${show.show_name} (${show.booth_no})`)
    return { kind: 'ok' as const, svg, slug: show.checkin_slug }
  })

  if (found.kind === 'forbidden') {
    return NextResponse.json({ code: 'membership_inactive' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } })
  }
  if (found.kind === 'not_found') {
    return NextResponse.json({ code: 'show_not_found' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } })
  }

  return new Response(found.svg, {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Content-Disposition': `attachment; filename="booth-qr-${found.slug}.svg"`,
      'Cache-Control': 'private, no-store',
    },
  })
}

interface PendingShowPublish {
  readonly showId: string
  readonly checkinSlug?: string
  readonly startsOn?: string
  readonly endsOn?: string
  readonly draftOutcome: SyncShowDraftOutcome
}

interface PendingOutreachDispatch {
  readonly sequenceId: string
  readonly sequenceName: string
  readonly draftText: string
  readonly recipients: readonly EligibleOutreachRecipient[]
  readonly effectiveDailyCap: number
  readonly eligibleCount: number
  readonly prevSentCount: number
  readonly tenantLegalName: string
  readonly tenantAddressOrCountry: string
}

export async function POST(request: Request): Promise<Response> {
  const url = publicUrl(request)
  const origin = request.headers.get('origin')
  if (origin && origin !== url.origin) {
    return NextResponse.json({ code: 'forbidden' }, { status: 403 })
  }
  const acceptHeader = request.headers.get('accept') ?? ''
  const wantsJson = acceptHeader.includes('application/json')
  const session = await currentSession()
  if (!session) {
    if (wantsJson) {
      return NextResponse.json({ code: 'unauthenticated' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } })
    }
    return NextResponse.redirect(new URL('/login', url.origin), 303)
  }

  const form = await request.formData()
  const action = String(form.get('action') ?? '').trim()
  const returnTo = String(form.get('returnTo') ?? '/')
  const safeReturn = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/'

  const respondError = (status: number, body: Record<string, unknown>, htmlNotice?: string): Response => {
    if (wantsJson) {
      return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
    }
    const dest = new URL(safeReturn, url.origin)
    if (htmlNotice) dest.searchParams.set('notice', htmlNotice)
    else dest.searchParams.set('error', String(body.code ?? 'request_failed'))
    if (body.code === 'no_valid_declared_contacts') {
      dest.searchParams.set('outreachImported', '0')
      dest.searchParams.set('outreachRejected', String(body.invalidLines))
    }
    return NextResponse.redirect(dest, 303)
  }

  const uploadedCardFiles = action === 'batch_scan_cards' ? form.getAll('cardFiles').filter((f): f is File => f instanceof File) : []
  const cardBatchText = action === 'batch_scan_cards' ? String(form.get('cardBatchText') ?? '') : ''
  const preParsedCards = action === 'batch_scan_cards' ? await parseBatchBusinessCards(uploadedCardFiles, cardBatchText) : null

  if (preParsedCards && preParsedCards.kind !== 'ok') {
    if (preParsedCards.kind === 'ocr_unconfigured') {
      return respondError(503, { code: 'ocr_unconfigured', manualEntry: true }, 'vision_key_missing')
    }
    if (preParsedCards.kind === 'ocr_timeout') {
      return respondError(504, { code: 'ocr_timeout', manualEntry: true }, 'vision_timeout')
    }
    return respondError(502, { code: 'ocr_upstream_error', status: preParsedCards.status ?? 502, manualEntry: true }, 'vision_failed')
  }

  let uploadedContactsCsv = ''
  if (action === 'import_declared_contacts') {
    const contactsFile = form.get('contactsFile')
    if (contactsFile instanceof File && contactsFile.size > 0) {
      uploadedContactsCsv = Buffer.from(await contactsFile.arrayBuffer()).toString('utf8')
    }
  }

  const db = await getDb()
  let errorResp: { readonly status: number; readonly body: Record<string, unknown>; readonly htmlNotice?: string } | null = null
  let successPayload: Record<string, unknown> = { ok: true, action }
  let redirectParams: Record<string, string> | null = null
  let pendingShowPublish: PendingShowPublish | null = null
  let pendingOutreachDispatch: PendingOutreachDispatch | null = null

  await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const memberRes = await tx.query<{ role: string; status: string }>(
      'SELECT role, status FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid LIMIT 1',
      [session.tenantId, session.userId],
    )
    const member = memberRes.rows[0]
    if (member?.status !== 'ACTIVE') {
      errorResp = { status: 403, body: { code: 'membership_inactive' } }
      return
    }
    if (member.role === 'VIEWER') {
      errorResp = { status: 403, body: { code: 'forbidden_viewer_mutation' } }
      return
    }

    if (action === 'create_show') {
      const showName = String(form.get('showName') ?? '').trim()
      const cityCountry = String(form.get('cityCountry') ?? '').trim()
      const boothNo = String(form.get('boothNo') ?? '').trim()
      const startsOn = String(form.get('startsOn') ?? '').trim()
      const endsOn = String(form.get('endsOn') ?? '').trim()
      const rawCost = String(form.get('costUsd') ?? '0').trim()
      const costUsd = rawCost === '' ? 0 : Number(rawCost)

      if (showName.length < 2 || showName.length > 160) {
        errorResp = { status: 400, body: { code: 'invalid_show_name' } }
        return
      }
      if (cityCountry.length < 2 || cityCountry.length > 120 || boothNo.length < 1 || boothNo.length > 80) {
        errorResp = { status: 400, body: { code: 'invalid_show_venue_or_booth' } }
        return
      }
      if (!isValidIsoCalendarDate(startsOn) || !isValidIsoCalendarDate(endsOn) || endsOn < startsOn) {
        errorResp = { status: 400, body: { code: 'invalid_show_date_range', startsOn, endsOn } }
        return
      }
      if (!Number.isFinite(costUsd) || costUsd < 0) {
        errorResp = { status: 400, body: { code: 'invalid_booth_cost' } }
        return
      }

      const checkinSlug = buildCheckinSlug(showName)
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO trade_show_event (tenant_id, show_name, city_country, booth_no, checkin_slug, booth_cost_minor, starts_on, ends_on)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::date, $8::date)
         RETURNING id::text AS id`,
        [session.tenantId, showName, cityCountry, boothNo, checkinSlug, Math.round(costUsd * 100), startsOn, endsOn],
      )
      const showId = inserted.rows[0]?.id ?? ''
      const draftOutcome = await syncShowToTenantSiteInTx(tx, session, showId)
      pendingShowPublish = { showId, checkinSlug, startsOn, endsOn, draftOutcome }
    } else if (action === 'sync_show_to_site') {
      const showId = String(form.get('showId') ?? '').trim()
      if (!UUID_RE.test(showId)) {
        errorResp = { status: 400, body: { code: 'invalid_show_id' } }
        return
      }
      const draftOutcome = await syncShowToTenantSiteInTx(tx, session, showId)
      if (!draftOutcome.draftSaved) {
        if (draftOutcome.reason === 'forbidden_page_edit') {
          errorResp = { status: 403, body: { code: 'forbidden_page_edit' } }
        } else if (draftOutcome.reason === 'show_not_found') {
          errorResp = { status: 404, body: { code: 'show_not_found' } }
        } else {
          errorResp = { status: 422, body: { code: draftOutcome.reason ?? 'site_not_provisioned' } }
        }
        return
      }
      pendingShowPublish = { showId, draftOutcome }
    } else if (action === 'create_show_lead') {
      const showId = String(form.get('showId') ?? '').trim()
      const buyerName = String(form.get('buyerName') ?? '').trim()
      const buyerCompany = String(form.get('buyerCompany') ?? '').trim()
      const buyerEmail = String(form.get('buyerEmail') ?? '')
        .trim()
        .toLowerCase()
      const sourceMethod = String(form.get('sourceMethod') ?? 'MANUAL_IMPORT')
        .trim()
        .toUpperCase()
      const rawBuyerCountry = String(form.get('buyerCountry') ?? '')
        .trim()
        .toUpperCase()
      const interestNote = String(form.get('interestNote') ?? '').trim() || null
      const countryVerifiedFlag = parseTruthyFlag(form.get('countryVerified'))
      const outreachConsentFlag = parseTruthyFlag(form.get('outreachConsent'))

      if (!UUID_RE.test(showId)) {
        errorResp = { status: 400, body: { code: 'invalid_show_id' } }
        return
      }
      if (buyerName.length < 1 || buyerName.length > 200) {
        errorResp = { status: 400, body: { code: 'invalid_buyer_name' } }
        return
      }
      if (!SIMPLE_EMAIL_RE.test(buyerEmail) || buyerEmail.length > 320) {
        errorResp = { status: 400, body: { code: 'invalid_buyer_email' } }
        return
      }
      if (!(ALLOWED_SINGLE_LEAD_SOURCES as readonly string[]).includes(sourceMethod)) {
        errorResp = { status: 400, body: { code: 'invalid_source_method' } }
        return
      }
      if (rawBuyerCountry !== '' && !/^[A-Z]{2}$/.test(rawBuyerCountry)) {
        errorResp = { status: 400, body: { code: 'invalid_buyer_country_iso' } }
        return
      }

      const showRes = await tx.query<{ id: string; show_name: string; booth_no: string; checkin_slug: string }>(
        'SELECT id::text AS id, show_name, booth_no, checkin_slug FROM trade_show_event WHERE tenant_id = $1::uuid AND id = $2::uuid',
        [session.tenantId, showId],
      )
      const show = showRes.rows[0]
      if (!show) {
        errorResp = { status: 404, body: { code: 'show_not_found' } }
        return
      }

      const verifiedCountry = rawBuyerCountry !== '' && countryVerifiedFlag ? rawBuyerCountry : null
      const isCountryVerified = verifiedCountry !== null
      const companyVal = (buyerCompany || 'Booth Visitor').slice(0, 300)
      const captureKey = buildLeadCaptureKey({
        showId,
        buyerEmail,
        buyerName,
        buyerCompany: companyVal,
        sourceMethod,
        verifiedCountry,
        outreachConsent: outreachConsentFlag,
      })

      const lead = await tx.query<{ id: string }>(
        `INSERT INTO trade_show_lead (
           tenant_id, show_id, buyer_name, buyer_company, buyer_email,
           buyer_country, country_verified, outreach_consent, consent_recorded_at,
           source_method, interest_note, followup_sent, capture_key
         )
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, CASE WHEN $8 THEN now() ELSE NULL END, $9, $10, false, $11)
         ON CONFLICT (tenant_id, capture_key) WHERE capture_key IS NOT NULL DO NOTHING
         RETURNING id::text AS id`,
        [
          session.tenantId,
          showId,
          buyerName,
          companyVal,
          buyerEmail,
          verifiedCountry,
          isCountryVerified,
          outreachConsentFlag,
          sourceMethod,
          interestNote ? interestNote.slice(0, 500) : null,
          captureKey,
        ],
      )
      const leadId = lead.rows[0]?.id
      if (leadId) {
        await tx.query('UPDATE trade_show_event SET leads_count = leads_count + 1 WHERE tenant_id = $1::uuid AND id = $2::uuid', [session.tenantId, showId])
        const contactId = await upsertTradeShowCrmContactInTx(
          tx,
          session,
          { showName: show.show_name, boothNo: show.booth_no },
          {
            sourceLabel: 'manual entry',
            fromVisionPhoto: false,
            buyerName,
            buyerCompany,
            buyerJobTitle: null,
            buyerWebsite: null,
            buyerEmail,
            buyerPhone: null,
            buyerCountryIso: verifiedCountry,
            note: interestNote,
          },
          verifiedCountry,
        )
        await tx.query(
          `INSERT INTO inquiry (
             tenant_id, channel, external_ref, landing_url, buyer_name, buyer_email,
             buyer_company, buyer_country, subject, message, contact_id
           )
           VALUES ($1::uuid, 'TRADE_SHOW', $2, $3, $4, $5, $6, $7, $8, $9, $10::uuid)`,
          [
            session.tenantId,
            `show:${showId}:lead:${leadId}`,
            `/checkin/${show.checkin_slug}`,
            buyerName,
            buyerEmail,
            companyVal,
            verifiedCountry,
            `[Trade Show: ${show.show_name} · ${show.booth_no}] Booth Lead Capture`.slice(0, 500),
            interestNote
              ? `Captured at ${show.show_name} (${show.booth_no}) via ${sourceMethod}. Note: ${interestNote}`.slice(0, 2000)
              : `Captured at ${show.show_name} (${show.booth_no}) via ${sourceMethod}.`,
            contactId,
          ],
        )
        if (isCountryVerified && outreachConsentFlag) {
          await refreshAllSequencesEligibilityInTx(tx, session.tenantId)
        }
      }
      successPayload = { ok: true, action, showId, leadId: leadId ?? null, duplicate: !leadId }
    } else if (action === 'batch_scan_cards') {
      const showId = String(form.get('showId') ?? '').trim()
      const countryVerifiedFlag = parseTruthyFlag(form.get('countryVerified'))
      const outreachConsentFlag = parseTruthyFlag(form.get('outreachConsent'))

      if (!UUID_RE.test(showId)) {
        errorResp = { status: 400, body: { code: 'invalid_show_id' } }
        return
      }
      const showRes = await tx.query<{ id: string; show_name: string; booth_no: string; checkin_slug: string }>(
        'SELECT id::text AS id, show_name, booth_no, checkin_slug FROM trade_show_event WHERE tenant_id = $1::uuid AND id = $2::uuid',
        [session.tenantId, showId],
      )
      const show = showRes.rows[0]
      if (!show) {
        errorResp = { status: 404, body: { code: 'show_not_found' } }
        return
      }

      const parsed = preParsedCards && preParsedCards.kind === 'ok' ? preParsedCards : { recognized: [], rejected: [] }
      if (parsed.recognized.length === 0) {
        errorResp = {
          status: 400,
          body: {
            code: 'no_valid_cards_recognized',
            importedCount: 0,
            duplicateSkippedCount: 0,
            rejectedCount: parsed.rejected.length,
            rejected: parsed.rejected,
          },
        }
        return
      }

      let importedCount = 0
      let duplicateSkippedCount = 0
      const cardSummaries: Record<string, unknown>[] = []

      for (const card of parsed.recognized) {
        const verifiedCountry = card.buyerCountryIso && countryVerifiedFlag ? card.buyerCountryIso : null
        const isCountryVerified = verifiedCountry !== null
        const leadSourceMethod = card.fromVisionPhoto ? 'CARD_OCR' : 'MANUAL_IMPORT'
        const captureKey = buildLeadCaptureKey({
          showId,
          buyerEmail: card.buyerEmail,
          buyerName: card.buyerName,
          buyerCompany: card.buyerCompany,
          sourceMethod: leadSourceMethod,
          verifiedCountry,
          outreachConsent: outreachConsentFlag,
        })

        const lead = await tx.query<{ id: string }>(
          `INSERT INTO trade_show_lead (
             tenant_id, show_id, buyer_name, buyer_company, buyer_email,
             buyer_country, country_verified, outreach_consent, consent_recorded_at,
             source_method, interest_note, followup_sent, capture_key
           )
           VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, CASE WHEN $8 THEN now() ELSE NULL END, $9, $10, false, $11)
           ON CONFLICT (tenant_id, capture_key) WHERE capture_key IS NOT NULL DO NOTHING
           RETURNING id::text AS id`,
          [
            session.tenantId,
            showId,
            card.buyerName,
            card.buyerCompany,
            card.buyerEmail,
            verifiedCountry,
            isCountryVerified,
            outreachConsentFlag,
            leadSourceMethod,
            card.note,
            captureKey,
          ],
        )

        const contactId = await upsertTradeShowCrmContactInTx(tx, session, { showName: show.show_name, boothNo: show.booth_no }, card, verifiedCountry)

        const leadId = lead.rows[0]?.id
        if (!leadId) {
          duplicateSkippedCount++
          cardSummaries.push({ sourceLabel: card.sourceLabel, email: card.buyerEmail, contactId, status: 'duplicate_skipped' })
          continue
        }

        importedCount++
        await tx.query('UPDATE trade_show_event SET leads_count = leads_count + 1 WHERE tenant_id = $1::uuid AND id = $2::uuid', [session.tenantId, showId])
        const msgLines = [
          `Business card batch captured from exhibition: ${show.show_name} (Booth ${show.booth_no}).`,
          `Source card: ${card.sourceLabel}.`,
          card.buyerPhone ? `Phone: ${card.buyerPhone}.` : '',
          card.note ? `Card notes: ${card.note}` : '',
        ]
          .filter(Boolean)
          .join(' ')
          .slice(0, 2000)

        await tx.query(
          `INSERT INTO inquiry (
             tenant_id, channel, external_ref, landing_url, contact_id, buyer_name, buyer_email,
             buyer_phone, buyer_company, buyer_country, subject, message
           )
           VALUES ($1::uuid, 'TRADE_SHOW', $2, $3, $4::uuid, $5, $6, $7, $8, $9, $10, $11)`,
          [
            session.tenantId,
            `show:${showId}:lead:${leadId}`,
            `/checkin/${show.checkin_slug}`,
            contactId,
            card.buyerName,
            card.buyerEmail,
            card.buyerPhone,
            card.buyerCompany,
            verifiedCountry,
            `[Trade Show: ${show.show_name} · ${show.booth_no}] Business Card Capture`.slice(0, 500),
            msgLines,
          ],
        )
        cardSummaries.push({
          sourceLabel: card.sourceLabel,
          email: card.buyerEmail,
          leadId,
          contactId,
          sourceMethod: leadSourceMethod,
          status: 'imported',
        })
      }

      if (importedCount > 0 && countryVerifiedFlag && outreachConsentFlag) {
        await refreshAllSequencesEligibilityInTx(tx, session.tenantId)
      }

      successPayload = {
        ok: true,
        action,
        showId,
        showName: show.show_name,
        importedCount,
        duplicateSkippedCount,
        rejectedCount: parsed.rejected.length,
        cards: cardSummaries,
        rejected: parsed.rejected,
      }
      redirectParams = {
        batchImported: String(importedCount),
        batchDuplicates: String(duplicateSkippedCount),
        batchRejected: String(parsed.rejected.length),
      }
    } else if (action === 'generate_show_followups') {
      const showId = String(form.get('showId') ?? '').trim()
      const rawDays = String(form.get('daysAfterShow') ?? '2').trim()
      const daysAfterShow = rawDays === '' ? 2 : Number(rawDays)

      if (!UUID_RE.test(showId)) {
        errorResp = { status: 400, body: { code: 'invalid_show_id' } }
        return
      }
      if (!Number.isInteger(daysAfterShow) || daysAfterShow < 0 || daysAfterShow > 60) {
        errorResp = { status: 400, body: { code: 'invalid_followup_offset_days' } }
        return
      }

      const showRes = await tx.query<{ id: string; show_name: string; booth_no: string; checkin_slug: string; ends_on: Date | string }>(
        'SELECT id::text AS id, show_name, booth_no, checkin_slug, ends_on FROM trade_show_event WHERE tenant_id = $1::uuid AND id = $2::uuid',
        [session.tenantId, showId],
      )
      const show = showRes.rows[0]
      if (!show) {
        errorResp = { status: 404, body: { code: 'show_not_found' } }
        return
      }

      const existingLeadsMetaRes = await tx.query<{ email_norm: string; source_method: string }>(
        'SELECT lower(btrim(buyer_email)) AS email_norm, source_method FROM trade_show_lead WHERE tenant_id = $1::uuid AND show_id = $2::uuid',
        [session.tenantId, showId],
      )
      const seenEmails = new Set<string>(existingLeadsMetaRes.rows.map((r) => r.email_norm).filter(Boolean))
      const hasCardOrManualLeads = existingLeadsMetaRes.rows.some((r) => r.source_method !== 'BOOTH_QR')

      const boothInquiriesRes = hasCardOrManualLeads
        ? { rows: [] as { buyer_name: string; buyer_company: string; buyer_email: string; interest_note: string | null }[] }
        : await tx.query<{
            buyer_name: string
            buyer_company: string
            buyer_email: string
            interest_note: string | null
          }>(
            `SELECT coalesce(nullif(btrim(i.buyer_name), ''), split_part(btrim(i.buyer_email), '@', 1), 'Booth Visitor') AS buyer_name,
                coalesce(nullif(btrim(i.buyer_company), ''), 'Booth Visitor') AS buyer_company,
                lower(btrim(i.buyer_email)) AS buyer_email,
                nullif(btrim(coalesce(i.message, i.subject, '')), '') AS interest_note
           FROM inquiry i
          WHERE i.tenant_id = $1::uuid
            AND i.is_test = false
            AND i.status <> 'SPAM'
            AND i.buyer_email IS NOT NULL
            AND btrim(i.buyer_email) <> ''
            AND (i.external_ref IS NULL OR i.external_ref NOT LIKE ('show:' || $2::text || ':lead:%'))
            AND (
              i.utm ->> 'campaign' = $3
              OR (
                i.landing_url IS NOT NULL
                AND (
                  i.landing_url = '/checkin/' || $3
                  OR i.landing_url LIKE '%/checkin/' || $3
                  OR i.landing_url LIKE '%/checkin/' || $3 || '?%'
                  OR i.landing_url LIKE '%/checkin/' || $3 || '#%'
                )
              )
            )
          ORDER BY i.created_at ASC`,
            [session.tenantId, showId, show.checkin_slug],
          )

      let materializedBoothLeads = 0
      for (const inq of boothInquiriesRes.rows) {
        const emailNorm = inq.buyer_email.trim().toLowerCase()
        if (!SIMPLE_EMAIL_RE.test(emailNorm) || emailNorm.length > 320 || seenEmails.has(emailNorm)) {
          continue
        }
        seenEmails.add(emailNorm)
        const safeName = inq.buyer_name.slice(0, 200)
        const safeCompany = inq.buyer_company.slice(0, 300)
        const safeNote = inq.interest_note ? inq.interest_note.slice(0, 500) : null
        const captureKey = buildLeadCaptureKey({
          showId,
          buyerEmail: emailNorm,
          buyerName: safeName,
          buyerCompany: safeCompany,
          sourceMethod: 'BOOTH_QR',
          verifiedCountry: null,
          outreachConsent: false,
        })

        const insertedLead = await tx.query<{ id: string }>(
          `INSERT INTO trade_show_lead (
             tenant_id, show_id, buyer_name, buyer_company, buyer_email,
             buyer_country, country_verified, outreach_consent, consent_recorded_at,
             source_method, interest_note, followup_sent, capture_key
           )
           VALUES ($1::uuid, $2::uuid, $3, $4, $5, NULL, false, false, NULL, 'BOOTH_QR', $6, false, $7)
           ON CONFLICT (tenant_id, capture_key) WHERE capture_key IS NOT NULL DO NOTHING
           RETURNING id::text AS id`,
          [session.tenantId, showId, safeName, safeCompany, emailNorm, safeNote, captureKey],
        )
        if (insertedLead.rows[0]?.id) {
          materializedBoothLeads++
        }
      }
      if (materializedBoothLeads > 0) {
        await tx.query('UPDATE trade_show_event SET leads_count = leads_count + $3::int WHERE tenant_id = $1::uuid AND id = $2::uuid', [
          session.tenantId,
          showId,
          materializedBoothLeads,
        ])
      }

      const leadsRes = await tx.query<{
        id: string
        buyer_name: string
        buyer_company: string
        outreach_consent: boolean
        interest_note: string | null
      }>(
        `SELECT id::text AS id, buyer_name, buyer_company, outreach_consent, interest_note
           FROM trade_show_lead
          WHERE tenant_id = $1::uuid AND show_id = $2::uuid
          ORDER BY created_at ASC`,
        [session.tenantId, showId],
      )
      if (leadsRes.rows.length === 0) {
        errorResp = { status: 422, body: { code: 'no_show_leads_for_followup' } }
        return
      }

      let generatedCount = 0
      for (const lead of leadsRes.rows) {
        const highIntentNote = Boolean(lead.interest_note && /quote|sample|moq|price|urgent|oem|spec/i.test(lead.interest_note))
        const priority = lead.outreach_consent || highIntentNote ? 'HIGH' : 'NORMAL'
        const channelRule = lead.outreach_consent
          ? 'Consented post-show follow-up sequence or 1:1 RFQ reply'
          : '1:1 RFQ inbox reply only (no bulk marketing opt-in)'
        const reminderNote = [
          `[${show.show_name} · ${show.booth_no}] Follow up with ${lead.buyer_name} (${lead.buyer_company}) — ${channelRule}.`,
          lead.interest_note ? `Booth note: ${lead.interest_note}` : '',
        ]
          .filter(Boolean)
          .join(' ')
          .slice(0, 950)

        await tx.query(
          `INSERT INTO trade_show_followup_task (tenant_id, show_id, lead_id, due_on, priority, reminder_note, status)
           VALUES ($1::uuid, $2::uuid, $3::uuid, ($4::date + $5::int), $6, $7, 'PENDING')
           ON CONFLICT (tenant_id, lead_id) DO UPDATE
             SET due_on = CASE WHEN trade_show_followup_task.status = 'PENDING' THEN EXCLUDED.due_on ELSE trade_show_followup_task.due_on END,
                 priority = EXCLUDED.priority,
                 reminder_note = EXCLUDED.reminder_note`,
          [session.tenantId, showId, lead.id, show.ends_on, daysAfterShow, priority, reminderNote],
        )
        generatedCount++
      }

      successPayload = { ok: true, action, showId, generatedCount, materializedBoothLeads }
    } else if (action === 'complete_followup_task') {
      const taskId = String(form.get('taskId') ?? '').trim()
      if (!UUID_RE.test(taskId)) {
        errorResp = { status: 400, body: { code: 'invalid_followup_task_id' } }
        return
      }
      const updated = await tx.query<{ id: string; lead_id: string }>(
        `UPDATE trade_show_followup_task
            SET status = 'COMPLETED',
                completed_at = COALESCE(completed_at, now())
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          RETURNING id::text AS id, lead_id::text AS lead_id`,
        [session.tenantId, taskId],
      )
      const completedRow = updated.rows[0]
      if (!completedRow) {
        errorResp = { status: 404, body: { code: 'followup_task_not_found' } }
        return
      }
      await tx.query('UPDATE trade_show_lead SET followup_sent = true WHERE tenant_id = $1::uuid AND id = $2::uuid', [session.tenantId, completedRow.lead_id])
      successPayload = { ok: true, action, taskId, status: 'COMPLETED' }
    } else if (action === 'import_declared_contacts') {
      const declaredSource = String(form.get('declaredSource') ?? '')
        .trim()
        .toUpperCase()
      const sourceStatement = String(form.get('sourceStatement') ?? '').trim()
      const rawExplicitOptIn = form.get('explicitOptIn')

      if (!(ALLOWED_DECLARED_SOURCES as readonly string[]).includes(declaredSource)) {
        errorResp = {
          status: 400,
          body: {
            code: 'prohibited_unconsented_list_source',
            allowedSources: ALLOWED_DECLARED_SOURCES,
          },
        }
        return
      }
      if (sourceStatement.length < 5 || sourceStatement.length > 1000) {
        errorResp = { status: 400, body: { code: 'source_statement_required' } }
        return
      }
      if (rawExplicitOptIn === null) {
        errorResp = { status: 400, body: { code: 'explicit_opt_in_declaration_required' } }
        return
      }
      const explicitOptIn = parseTruthyFlag(rawExplicitOptIn)

      const combinedText = [uploadedContactsCsv, String(form.get('contactsText') ?? '')].filter(Boolean).join('\n')
      const parsed = parseDeclaredContactLines(combinedText)
      if (parsed.valid.length === 0) {
        errorResp = { status: 400, body: { code: 'no_valid_declared_contacts', invalidLines: parsed.invalidLines } }
        return
      }

      let importedCount = 0
      let sendableByCountryCount = 0
      let blockedByCountryRuleCount = 0

      for (const c of parsed.valid) {
        await tx.query(
          `INSERT INTO outreach_declared_contact (
             tenant_id, buyer_email_norm, buyer_name, buyer_company,
             buyer_country, country_verified, explicit_opt_in, unsubscribed_at, declared_source, source_statement
           )
           VALUES ($1::uuid, $2, $3, $4, $5, true, $6, NULL, $7, $8)
           ON CONFLICT (tenant_id, buyer_email_norm) DO UPDATE
             SET buyer_name = EXCLUDED.buyer_name,
                 buyer_company = COALESCE(EXCLUDED.buyer_company, outreach_declared_contact.buyer_company),
                 buyer_country = EXCLUDED.buyer_country,
                 explicit_opt_in = CASE WHEN outreach_declared_contact.unsubscribed_at IS NULL THEN EXCLUDED.explicit_opt_in ELSE false END,
                 declared_source = EXCLUDED.declared_source,
                 source_statement = EXCLUDED.source_statement`,
          [session.tenantId, c.email, c.name, c.company, c.country, explicitOptIn, declaredSource, sourceStatement],
        )
        importedCount++
        const verdict = evaluateCountryOutreachRule(c.country, explicitOptIn, true)
        if (verdict.canSend) sendableByCountryCount++
        else blockedByCountryRuleCount++
      }

      await refreshAllSequencesEligibilityInTx(tx, session.tenantId)
      redirectParams = { outreachImported: String(importedCount), outreachRejected: String(parsed.invalidLines) }
      successPayload = {
        ok: true,
        action,
        declaredSource,
        importedCount,
        invalidLines: parsed.invalidLines,
        sendableByCountryCount,
        blockedByCountryRuleCount,
      }
    } else if (action === 'create_sequence') {
      const sequenceName = String(form.get('sequenceName') ?? '').trim()
      const audienceSource = String(form.get('audienceSource') ?? 'TRADE_SHOW_OPTIN')
        .trim()
        .toUpperCase()
      const dailyCap = Number(String(form.get('dailySendCap') ?? '40').trim())
      const warmupStage = Number(String(form.get('warmupStage') ?? '1').trim())
      const firstMessageDraft = String(form.get('firstMessageDraft') ?? '').trim() || null

      if (sequenceName.length < 2 || sequenceName.length > 160) {
        errorResp = { status: 400, body: { code: 'invalid_sequence_name' } }
        return
      }
      if (!(ALLOWED_AUDIENCE_SOURCES as readonly string[]).includes(audienceSource)) {
        errorResp = { status: 400, body: { code: 'forbidden_unconsented_audience_source' } }
        return
      }
      if (!Number.isInteger(dailyCap) || dailyCap < 1 || dailyCap > 200) {
        errorResp = { status: 400, body: { code: 'invalid_daily_send_cap' } }
        return
      }
      if (!Number.isInteger(warmupStage) || warmupStage < 1 || warmupStage > 4) {
        errorResp = { status: 400, body: { code: 'invalid_warmup_stage' } }
        return
      }
      if (firstMessageDraft && firstMessageDraft.length > 5000) {
        errorResp = { status: 400, body: { code: 'invalid_first_message_draft' } }
        return
      }

      const eligibleNow = await countUnifiedEligibleContactsInTx(tx, session.tenantId, audienceSource)
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO outreach_sequence (
           tenant_id, sequence_name, audience_source, steps_count, daily_send_cap,
           warmup_stage, unsubscribe_guard, status, enrolled_count,
           eligible_contacts_count, queued_dispatch_count, first_message_draft
         )
         VALUES ($1::uuid, $2, $3, 3, $4, $5, true, 'DRAFT', 0, $6, 0, $7)
         RETURNING id::text AS id`,
        [session.tenantId, sequenceName, audienceSource, dailyCap, warmupStage, eligibleNow, firstMessageDraft],
      )
      const sequenceId = inserted.rows[0]?.id ?? ''
      successPayload = {
        ok: true,
        action,
        sequenceId,
        status: 'DRAFT',
        warmupStage,
        warmupDailyCap: computeWarmupDailyCap(warmupStage),
        effectiveDailyCap: computeEffectiveDailyCap(dailyCap, warmupStage),
        eligibleContactsCount: eligibleNow,
      }
    } else if (action === 'approve_sequence_first_message') {
      const sequenceId = String(form.get('sequenceId') ?? '').trim()
      const draftBody = String(form.get('firstMessageDraft') ?? '').trim()
      const confirmed = parseTruthyFlag(form.get('confirmFirstMessageApproved'))

      if (!UUID_RE.test(sequenceId)) {
        errorResp = { status: 400, body: { code: 'invalid_sequence_id' } }
        return
      }
      if (!confirmed) {
        errorResp = { status: 400, body: { code: 'first_message_approval_confirmation_required' } }
        return
      }

      const seqRes = await tx.query<{ id: string; first_message_draft: string | null }>(
        'SELECT id::text AS id, first_message_draft FROM outreach_sequence WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE',
        [session.tenantId, sequenceId],
      )
      const seq = seqRes.rows[0]
      if (!seq) {
        errorResp = { status: 404, body: { code: 'sequence_not_found' } }
        return
      }
      const effectiveDraft = draftBody || (seq.first_message_draft ?? '').trim()
      if (effectiveDraft.length < 10 || effectiveDraft.length > 5000) {
        errorResp = { status: 400, body: { code: 'first_message_draft_required' } }
        return
      }

      await tx.query(
        `UPDATE outreach_sequence
            SET first_message_draft = $3,
                first_message_approved_at = now(),
                first_message_approved_by = $4::uuid
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, sequenceId, effectiveDraft, session.userId],
      )
      successPayload = { ok: true, action, sequenceId, approved: true }
    } else if (action === 'update_first_message_draft') {
      const sequenceId = String(form.get('sequenceId') ?? '').trim()
      const nextDraft = String(form.get('firstMessageDraft') ?? '').trim()

      if (!UUID_RE.test(sequenceId)) {
        errorResp = { status: 400, body: { code: 'invalid_sequence_id' } }
        return
      }
      if (nextDraft.length < 10 || nextDraft.length > 5000) {
        errorResp = { status: 400, body: { code: 'invalid_first_message_draft' } }
        return
      }

      const seqRes = await tx.query<{ id: string; first_message_draft: string | null; status: string }>(
        'SELECT id::text AS id, first_message_draft, status FROM outreach_sequence WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE',
        [session.tenantId, sequenceId],
      )
      const seq = seqRes.rows[0]
      if (!seq) {
        errorResp = { status: 404, body: { code: 'sequence_not_found' } }
        return
      }

      const changed = nextDraft !== (seq.first_message_draft ?? '').trim()
      const nextStatus = changed && seq.status === 'ACTIVE' ? 'PAUSED' : seq.status
      await tx.query(
        `UPDATE outreach_sequence
            SET first_message_draft = $3,
                first_message_approved_at = CASE WHEN $4 THEN NULL ELSE first_message_approved_at END,
                first_message_approved_by = CASE WHEN $4 THEN NULL ELSE first_message_approved_by END,
                status = $5,
                enrolled_count = CASE WHEN $5 = 'ACTIVE' THEN enrolled_count ELSE 0 END
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, sequenceId, nextDraft, changed, nextStatus],
      )
      successPayload = { ok: true, action, sequenceId, approvalCleared: changed, status: nextStatus }
    } else if (action === 'update_warmup_stage') {
      const sequenceId = String(form.get('sequenceId') ?? '').trim()
      const warmupStage = Number(String(form.get('warmupStage') ?? '').trim())
      if (!UUID_RE.test(sequenceId) || !Number.isInteger(warmupStage) || warmupStage < 1 || warmupStage > 4) {
        errorResp = { status: 400, body: { code: 'invalid_warmup_stage_update' } }
        return
      }
      const updated = await tx.query<{ daily_send_cap: number }>(
        `UPDATE outreach_sequence
            SET warmup_stage = $3
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          RETURNING daily_send_cap`,
        [session.tenantId, sequenceId, warmupStage],
      )
      const row = updated.rows[0]
      if (!row) {
        errorResp = { status: 404, body: { code: 'sequence_not_found' } }
        return
      }
      successPayload = {
        ok: true,
        action,
        sequenceId,
        warmupStage,
        effectiveDailyCap: computeEffectiveDailyCap(Number(row.daily_send_cap), warmupStage),
      }
    } else if (action === 'toggle_sequence' || action === 'send_approved_outreach') {
      const sequenceId = String(form.get('sequenceId') ?? '').trim()
      const nextStatus =
        action === 'send_approved_outreach'
          ? 'ACTIVE'
          : String(form.get('status') ?? '')
              .trim()
              .toUpperCase()
      if (!UUID_RE.test(sequenceId) || !(ALLOWED_SEQUENCE_STATUSES as readonly string[]).includes(nextStatus)) {
        errorResp = { status: 400, body: { code: 'invalid_sequence_status_update' } }
        return
      }

      const seqRes = await tx.query<{
        id: string
        sequence_name: string
        audience_source: string
        status: string
        daily_send_cap: number
        warmup_stage: number
        sent_count: number
        first_message_draft: string | null
        first_message_approved_at: Date | string | null
        protection_paused_reason: string | null
      }>(
        `SELECT id::text AS id, sequence_name, audience_source, status, daily_send_cap, warmup_stage, sent_count,
                first_message_draft, first_message_approved_at, protection_paused_reason
           FROM outreach_sequence
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          FOR UPDATE`,
        [session.tenantId, sequenceId],
      )
      const seq = seqRes.rows[0]
      if (!seq) {
        errorResp = { status: 404, body: { code: 'sequence_not_found' } }
        return
      }

      const recipients = await listEligibleOutreachRecipientsInTx(tx, session.tenantId, seq.audience_source)
      const eligibleContacts = recipients.length

      if (nextStatus === 'ACTIVE') {
        if (seq.protection_paused_reason) {
          errorResp = {
            status: 409,
            body: {
              code: 'sender_protection_paused',
              protectionPausedReason: seq.protection_paused_reason,
              status: seq.status,
            },
          }
          return
        }
        const draftText = (seq.first_message_draft ?? '').trim()
        if (!seq.first_message_approved_at || !draftText) {
          await tx.query(
            `UPDATE outreach_sequence
                SET eligible_contacts_count = $3, enrolled_count = 0, queued_dispatch_count = 0
              WHERE tenant_id = $1::uuid AND id = $2::uuid`,
            [session.tenantId, sequenceId, eligibleContacts],
          )
          errorResp = {
            status: 409,
            body: {
              code: 'first_message_approval_required',
              status: seq.status,
              eligibleContactsCount: eligibleContacts,
              enrolledCount: 0,
              queuedDispatchCount: 0,
            },
          }
          return
        }
        if (eligibleContacts <= 0) {
          await tx.query(
            `UPDATE outreach_sequence
                SET eligible_contacts_count = 0, enrolled_count = 0, queued_dispatch_count = 0
              WHERE tenant_id = $1::uuid AND id = $2::uuid`,
            [session.tenantId, sequenceId],
          )
          errorResp = {
            status: 422,
            body: {
              code: 'no_eligible_consented_recipients',
              status: seq.status,
              eligibleContactsCount: 0,
              enrolledCount: 0,
              queuedDispatchCount: 0,
            },
          }
          return
        }

        // F7-02: every sendable country rule (evaluateCountryOutreachRule) requires the sender's postal address.
        const senderIdentity = await loadTenantSenderIdentityInTx(tx, session.tenantId)
        if (!senderIdentity.postalAddress) {
          errorResp = {
            status: 422,
            body: { code: 'sender_postal_address_required', addressPath: '/settings/profile-brand', status: seq.status, queuedDispatchCount: 0 },
          }
          return
        }

        if (!isOutreachResendConfigured()) {
          await tx.query(
            `UPDATE outreach_sequence
                SET eligible_contacts_count = $3, enrolled_count = 0, queued_dispatch_count = 0
              WHERE tenant_id = $1::uuid AND id = $2::uuid`,
            [session.tenantId, sequenceId, eligibleContacts],
          )
          errorResp = {
            status: 503,
            htmlNotice: 'mail_unconfigured',
            body: {
              code: 'mail_unconfigured',
              status: seq.status,
              eligibleContactsCount: eligibleContacts,
              enrolledCount: 0,
              queuedDispatchCount: 0,
              sentCount: Number(seq.sent_count ?? 0),
            },
          }
          return
        }

        const plan = await planOutreachBatchInTx(tx, {
          tenantId: session.tenantId,
          sequenceId,
          recipients,
          dailySendCap: Number(seq.daily_send_cap),
          warmupStage: Number(seq.warmup_stage),
        })
        if (action === 'send_approved_outreach' && plan.batch.length === 0) {
          errorResp =
            plan.pending === 0
              ? { status: 422, body: { code: 'all_recipients_already_sent', eligibleContactsCount: eligibleContacts } }
              : { status: 429, body: { code: 'daily_send_cap_reached', pendingCount: plan.pending } }
          return
        }
        // 在同一事务里先占用这一批（活动行已 FOR UPDATE），并发点击不会发给同一人两次。
        await recordOutreachBatchInTx(tx, {
          tenantId: session.tenantId,
          userId: session.userId,
          sequenceId,
          action: 'outreach.batch_reserved',
          emails: plan.batch.map((r) => r.email),
        })

        pendingOutreachDispatch = {
          sequenceId,
          sequenceName: seq.sequence_name,
          draftText,
          recipients: plan.batch,
          effectiveDailyCap: computeEffectiveDailyCap(Number(seq.daily_send_cap), Number(seq.warmup_stage)),
          eligibleCount: eligibleContacts,
          prevSentCount: Number(seq.sent_count ?? 0),
          tenantLegalName: senderIdentity.legalName,
          tenantAddressOrCountry: senderIdentity.postalAddress,
        }
      } else {
        await tx.query(
          `UPDATE outreach_sequence
              SET status = $3,
                  eligible_contacts_count = $4,
                  enrolled_count = 0
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [session.tenantId, sequenceId, nextStatus, eligibleContacts],
        )
        successPayload = { ok: true, action, sequenceId, status: nextStatus, eligibleContactsCount: eligibleContacts }
      }
    } else if (action === 'record_unsubscribe') {
      const email = String(form.get('email') ?? '')
        .trim()
        .toLowerCase()
      const sequenceId = String(form.get('sequenceId') ?? '').trim()
      const note = String(form.get('note') ?? '1-click recipient unsubscribe recorded').trim()

      if (!SIMPLE_EMAIL_RE.test(email) || email.length > 320) {
        errorResp = { status: 400, body: { code: 'invalid_unsubscribe_email' } }
        return
      }
      if (sequenceId !== '' && !UUID_RE.test(sequenceId)) {
        errorResp = { status: 400, body: { code: 'invalid_sequence_id' } }
        return
      }

      const supRes = await tx.query<{ added: boolean }>('SELECT f7_record_suppression_signal($1, $2, $3) AS added', [email, 'UNSUBSCRIBE', note])
      const added = Boolean(supRes.rows[0]?.added)

      await tx.query(
        `UPDATE outreach_declared_contact
            SET explicit_opt_in = false,
                unsubscribed_at = COALESCE(unsubscribed_at, now())
          WHERE tenant_id = $1::uuid AND buyer_email_norm = $2`,
        [session.tenantId, email],
      )

      if (sequenceId && added) {
        await tx.query('UPDATE outreach_sequence SET unsubscribed_count = unsubscribed_count + 1 WHERE tenant_id = $1::uuid AND id = $2::uuid', [
          session.tenantId,
          sequenceId,
        ])
      }

      await refreshAllSequencesEligibilityInTx(tx, session.tenantId)
      successPayload = { ok: true, action, email, newlySuppressed: added }
    } else if (action === 'record_bounce_or_complaint') {
      const sequenceId = String(form.get('sequenceId') ?? '').trim()
      const signalType = String(form.get('signalType') ?? '')
        .trim()
        .toUpperCase()
      const email = String(form.get('email') ?? '')
        .trim()
        .toLowerCase()
      const rawBounceDelta = String(form.get('bounceDelta') ?? '').trim()
      const rawComplaintDelta = String(form.get('complaintDelta') ?? '').trim()
      const rawSentSample = String(form.get('sentSampleCount') ?? '').trim()

      if (!UUID_RE.test(sequenceId)) {
        errorResp = { status: 400, body: { code: 'invalid_sequence_id' } }
        return
      }
      if (signalType !== 'BOUNCE' && signalType !== 'COMPLAINT') {
        errorResp = { status: 400, body: { code: 'invalid_signal_type' } }
        return
      }
      if (email !== '' && (!SIMPLE_EMAIL_RE.test(email) || email.length > 320)) {
        errorResp = { status: 400, body: { code: 'invalid_signal_email' } }
        return
      }

      const bounceDelta = rawBounceDelta !== '' ? Number(rawBounceDelta) : signalType === 'BOUNCE' ? 1 : 0
      const complaintDelta = rawComplaintDelta !== '' ? Number(rawComplaintDelta) : signalType === 'COMPLAINT' ? 1 : 0
      if (!Number.isInteger(bounceDelta) || bounceDelta < 0 || !Number.isInteger(complaintDelta) || complaintDelta < 0) {
        errorResp = { status: 400, body: { code: 'invalid_signal_delta' } }
        return
      }

      const seqRes = await tx.query<{
        id: string
        status: string
        sent_sample_count: number
        bounce_count: number
        complaint_count: number
        protection_paused_reason: string | null
      }>(
        `SELECT id::text AS id, status, sent_sample_count, bounce_count, complaint_count, protection_paused_reason
           FROM outreach_sequence
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          FOR UPDATE`,
        [session.tenantId, sequenceId],
      )
      const seq = seqRes.rows[0]
      if (!seq) {
        errorResp = { status: 404, body: { code: 'sequence_not_found' } }
        return
      }

      if (email !== '') {
        await tx.query('SELECT f7_record_suppression_signal($1, $2, $3)', [
          email,
          signalType === 'COMPLAINT' ? 'COMPLAINT' : 'HARD_BOUNCE',
          `Sequence ${sequenceId} ${signalType.toLowerCase()} signal`,
        ])
      }

      const newBounceCount = Number(seq.bounce_count) + bounceDelta
      const newComplaintCount = Number(seq.complaint_count) + complaintDelta
      const explicitSample = rawSentSample !== '' ? Number(rawSentSample) : null
      if (explicitSample !== null && (!Number.isInteger(explicitSample) || explicitSample < 1)) {
        errorResp = { status: 400, body: { code: 'invalid_sent_sample_count' } }
        return
      }
      const newSentSample = Math.max(
        explicitSample ?? Number(seq.sent_sample_count) + Math.max(1, bounceDelta + complaintDelta),
        newBounceCount + newComplaintCount,
        1,
      )

      const bounceRate = newBounceCount / newSentSample
      const complaintRate = newComplaintCount / newSentSample
      const complaintTriggered = newComplaintCount >= 1 || complaintRate >= 0.001
      const bounceTriggered = bounceRate >= 0.05

      let pausedReason = seq.protection_paused_reason
      if (complaintTriggered) {
        pausedReason = `COMPLAINT_THRESHOLD_EXCEEDED: ${newComplaintCount} complaint(s) (${(complaintRate * 100).toFixed(2)}% >= 0.10% limit)`
      } else if (bounceTriggered) {
        pausedReason = `BOUNCE_RATE_THRESHOLD_EXCEEDED: ${newBounceCount}/${newSentSample} bounced (${(bounceRate * 100).toFixed(1)}% >= 5.0% limit)`
      }

      const autoPaused = Boolean(pausedReason)
      const nextStatus = autoPaused ? 'PAUSED' : seq.status

      await tx.query(
        `UPDATE outreach_sequence
            SET sent_sample_count = $3,
                bounce_count = $4,
                complaint_count = $5,
                status = $6,
                protection_paused_reason = $7,
                enrolled_count = CASE WHEN $6 = 'ACTIVE' THEN enrolled_count ELSE 0 END
          WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [session.tenantId, sequenceId, newSentSample, newBounceCount, newComplaintCount, nextStatus, pausedReason],
      )

      if (email !== '') {
        await refreshAllSequencesEligibilityInTx(tx, session.tenantId)
      }

      successPayload = {
        ok: true,
        action,
        sequenceId,
        sentSampleCount: newSentSample,
        bounceCount: newBounceCount,
        complaintCount: newComplaintCount,
        bounceRatePct: Number((bounceRate * 100).toFixed(2)),
        autoPaused,
        status: nextStatus,
        protectionPausedReason: pausedReason,
      }
    } else if (action === 'resolve_sender_protection') {
      const sequenceId = String(form.get('sequenceId') ?? '').trim()
      const confirmed = parseTruthyFlag(form.get('confirmProtectionResolved'))
      const resolutionNote = String(form.get('resolutionNote') ?? '').trim()

      if (!UUID_RE.test(sequenceId)) {
        errorResp = { status: 400, body: { code: 'invalid_sequence_id' } }
        return
      }
      if (!confirmed || resolutionNote.length < 5) {
        errorResp = { status: 400, body: { code: 'protection_resolution_confirmation_required' } }
        return
      }

      const updated = await tx.query<{ id: string }>(
        `UPDATE outreach_sequence
            SET protection_paused_reason = NULL,
                bounce_count = 0,
                complaint_count = 0,
                sent_sample_count = 0,
                status = 'PAUSED'
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          RETURNING id::text AS id`,
        [session.tenantId, sequenceId],
      )
      if (updated.rows.length === 0) {
        errorResp = { status: 404, body: { code: 'sequence_not_found' } }
        return
      }
      successPayload = { ok: true, action, sequenceId, resolved: true, status: 'PAUSED' }
    } else {
      errorResp = { status: 400, body: { code: 'unknown_d6_f7_action', action } }
    }
  })

  if (errorResp) {
    const err: { readonly status: number; readonly body: Record<string, unknown>; readonly htmlNotice?: string } = errorResp
    return respondError(err.status, err.body, err.htmlNotice)
  }

  // Post-transaction Step 1: Publish synced D6 exhibition showcase + booth landing page to live static storefront
  if (pendingShowPublish) {
    const pubReq: PendingShowPublish = pendingShowPublish
    const livePub = await publishSyncedShowToLiveStorefront(db, session, pubReq.showId, pubReq.draftOutcome)
    successPayload = {
      ok: true,
      action,
      showId: pubReq.showId,
      ...(pubReq.checkinSlug ? { checkinSlug: pubReq.checkinSlug } : {}),
      ...(pubReq.startsOn ? { startsOn: pubReq.startsOn } : {}),
      ...(pubReq.endsOn ? { endsOn: pubReq.endsOn } : {}),
      draftSaved: pubReq.draftOutcome.draftSaved,
      syncedToSite: livePub.publishedLive,
      releaseId: livePub.releaseId,
      boothPageId: pubReq.draftOutcome.boothPageId,
      boothRoute: pubReq.draftOutcome.boothRoute,
      syncedTargetRoute: pubReq.draftOutcome.targetShowcaseRoute,
      ...(livePub.publishedLive ? {} : { notice: 'publish_gate_blocked', publishBlockedCode: livePub.blockedCode, publishIssues: livePub.issues }),
    }
    if (!livePub.publishedLive && pubReq.draftOutcome.draftSaved) {
      redirectParams = { notice: 'publish_gate_blocked' }
    }
  }

  // Post-transaction Step 2: Dispatch approved F7 outreach emails via Resend
  if (pendingOutreachDispatch) {
    const dispReq: PendingOutreachDispatch = pendingOutreachDispatch
    const dispatchRes = await dispatchOutreachBatchViaResend({
      sequenceId: dispReq.sequenceId,
      sequenceName: dispReq.sequenceName,
      tenantId: session.tenantId,
      tenantLegalName: dispReq.tenantLegalName,
      tenantAddressOrCountry: dispReq.tenantAddressOrCountry,
      draftText: dispReq.draftText,
      recipients: dispReq.recipients,
      effectiveDailyCap: dispReq.effectiveDailyCap,
      publicOrigin: url.origin,
    })

    const delivered = new Set(dispatchRes.ok ? dispatchRes.deliveredEmails : [])
    const undelivered = dispReq.recipients.map((r) => r.email).filter((email) => !delivered.has(email))
    if (undelivered.length > 0) {
      await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, (tx) =>
        recordOutreachBatchInTx(tx, {
          tenantId: session.tenantId,
          userId: session.userId,
          sequenceId: dispReq.sequenceId,
          action: 'outreach.batch_undelivered',
          emails: undelivered,
        }),
      )
    }

    if (!dispatchRes.ok) {
      if (dispatchRes.reason === 'mail_unconfigured') {
        return respondError(
          503,
          {
            code: 'mail_unconfigured',
            eligibleContactsCount: dispReq.eligibleCount,
            enrolledCount: 0,
            queuedDispatchCount: 0,
            sentCount: dispReq.prevSentCount,
          },
          'mail_unconfigured',
        )
      }
      return respondError(
        502,
        {
          code: 'mail_upstream_failed',
          attemptedCount: dispatchRes.attemptedCount,
          queuedDispatchCount: 0,
          sentCount: dispReq.prevSentCount,
        },
        'mail_send_failed',
      )
    }

    const totalEligible = dispReq.eligibleCount
    const deliveredCount = dispatchRes.deliveredCount
    const updatedSent = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
      const res = await tx.query<{ sent_count: number }>(
        `UPDATE outreach_sequence
            SET status = 'ACTIVE',
                eligible_contacts_count = $3,
                enrolled_count = $3,
                queued_dispatch_count = $4,
                sent_count = sent_count + $4,
                sent_sample_count = sent_sample_count + $4,
                last_dispatched_at = now()
          WHERE tenant_id = $1::uuid AND id = $2::uuid
          RETURNING sent_count`,
        [session.tenantId, dispReq.sequenceId, totalEligible, deliveredCount],
      )
      return Number(res.rows[0]?.sent_count ?? dispReq.prevSentCount + deliveredCount)
    })

    successPayload = {
      ok: true,
      action,
      sequenceId: dispReq.sequenceId,
      status: 'ACTIVE',
      eligibleContactsCount: totalEligible,
      enrolledCount: totalEligible,
      deliveredCount,
      queuedDispatchCount: deliveredCount,
      sentCount: updatedSent,
      cappedCount: dispatchRes.cappedCount,
      effectiveDailyCap: dispReq.effectiveDailyCap,
    }
    redirectParams = {
      notice: 'outreach_dispatched',
      sent: String(deliveredCount),
    }
  }

  if (wantsJson) {
    return NextResponse.json(successPayload, { status: 200, headers: { 'Cache-Control': 'private, no-store' } })
  }

  const dest = new URL(safeReturn, url.origin)
  if (redirectParams) {
    const params: Record<string, string> = redirectParams
    for (const [k, v] of Object.entries(params)) dest.searchParams.set(k, v)
  }
  return NextResponse.redirect(dest, 303)
}
