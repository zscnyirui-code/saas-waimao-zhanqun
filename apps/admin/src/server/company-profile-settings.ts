// B3-01/03/05/07: the brand profile (/content/brand) and brand archive (/settings/profile-brand). Names and addresses
// live in company_profile, contacts keep their per-item public flag (other fields use field_visibility), colors and fonts in brand.design_tokens.

import { createHash } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { createPgBrandVoiceRepository } from '@platform/db-repositories/brand-voice-repo'
import { assertStorageRoom } from '@platform/db-repositories/storage-quota'
import { contrastRatio, FONT_FAMILIES } from '@platform/sitespec'
import { z } from 'zod'
import { soleLatinName } from './buyer-seller-name'
import { loadCompanyNames, refreshCompanyNameInDrafts } from './company-names'
import type { AdminSession } from './session.ts'
import { chooseSiteLook, siteLook } from './site-style.ts'

const text = (max: number) => z.string().trim().max(max)
const hex = z.string().regex(/^#[0-9a-f]{6}$/i)
const visibility = z.enum(['public', 'private'])

export const MAX_SELF_HOSTED_WOFF2_BYTES = 5 * 1024 * 1024

export interface StoredSelfHostedFontSummary {
  readonly shortRef: string
  readonly fileName: string
  readonly format: 'woff2'
  readonly byteLength: number
}

interface StoredUploadedFontToken {
  readonly assetId?: string
  readonly shortRef: string
  readonly fileName: string
  readonly format: 'woff2'
  readonly byteLength: number
  readonly sha256?: string
}

export const brandProfileSchema = z.strictObject({
  locale: z.enum(['en', 'zh-CN']),
  profile: z.strictObject({
    legalName: text(160),
    displayName: text(160),
    companyStory: text(12_000),
    contactPhone: text(60),
    contactEmail: text(254),
    factoryAddress: text(300),
    primaryColor: hex,
    onPrimaryColor: hex,
    fonts: z.strictObject({ heading: z.enum(FONT_FAMILIES), body: z.enum(FONT_FAMILIES) }),
  }),
  // Phone, email and address are flagged in company_profile.contacts, the other fields in company_profile.field_visibility.
  visibility: z.record(z.string(), visibility),
  expectedStoryRevision: z.uuid().nullable(),
})

const archiveColors = z.strictObject({ primaryColor: hex, onPrimaryColor: hex, backgroundColor: hex, textColor: hex })
const archiveFonts = z.strictObject({ heading: z.enum(FONT_FAMILIES), body: z.enum(FONT_FAMILIES) })

export const brandArchiveSchema = z.strictObject({
  colors: archiveColors,
  bannedTerms: z.array(text(64).min(1)).max(50),
  fonts: archiveFonts,
  /** what the page showed: only what differs from it is the merchant's choice for the site */
  was: z.strictObject({ colors: archiveColors, fonts: archiveFonts }).optional(),
  uploadedFonts: z.array(text(160).min(1)).max(20),
})

export const uploadBrandWoff2Schema = z.strictObject({
  action: z.literal('upload_woff2'),
  fileName: text(180).min(1),
  byteLength: z.number().int().positive().max(MAX_SELF_HOSTED_WOFF2_BYTES).optional(),
  format: z.literal('woff2'),
  selfHostedOnly: z.literal(true),
  contentBase64: z
    .string()
    .trim()
    .min(4)
    .max(Math.ceil((MAX_SELF_HOSTED_WOFF2_BYTES * 4) / 3) + 64),
})

function fnv1aHex8(seed: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).toUpperCase().padStart(8, '0')
}

function toShortFontRef(rawId: string): string {
  const trimmed = String(rawId ?? '').trim()
  if (!trimmed) return 'FNT-00000000'
  if (/^FNT-[A-Z0-9]{6,10}$/i.test(trimmed)) return trimmed.toUpperCase()
  return `FNT-${fnv1aHex8(trimmed.toLowerCase())}`
}

function sanitizeWoff2FileName(rawName: string): string {
  const trimmed = rawName.trim()
  if (/^(?:https?:\/\/|\/\/)/i.test(trimmed)) {
    throw new AppError('invalid_input', 'external font URLs are forbidden')
  }
  const baseName = (trimmed.split(/[\\/]/).pop() ?? '').trim()
  if (!baseName || baseName.length > 160 || !/\.woff2$/i.test(baseName)) {
    throw new AppError('invalid_input', 'font file must end with .woff2')
  }
  const stem = baseName.slice(0, -6).trim()
  if (!stem || !/^[A-Za-z0-9._ -]+$/.test(stem)) {
    throw new AppError('invalid_input', 'invalid woff2 file name')
  }
  return `${stem}.woff2`
}

function parseStoredUploadedFonts(raw: unknown): StoredUploadedFontToken[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: StoredUploadedFontToken[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const rawFile = typeof rec.fileName === 'string' ? rec.fileName.trim() : ''
    if (!rawFile || !/\.woff2$/i.test(rawFile)) continue
    const key = rawFile.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const byteLength = typeof rec.byteLength === 'number' && Number.isInteger(rec.byteLength) && rec.byteLength > 0 ? rec.byteLength : 0
    if (byteLength <= 0) continue
    const rawRef = typeof rec.shortRef === 'string' && rec.shortRef ? rec.shortRef : typeof rec.assetId === 'string' ? rec.assetId : rawFile
    out.push({
      ...(typeof rec.assetId === 'string' ? { assetId: rec.assetId } : {}),
      shortRef: toShortFontRef(rawRef),
      fileName: rawFile,
      format: 'woff2',
      byteLength,
      ...(typeof rec.sha256 === 'string' ? { sha256: rec.sha256 } : {}),
    })
  }
  return out
}

type Names = Record<string, string>
type Contact = { value: string; public: boolean }
type ProfileRow = {
  legalNames: Names
  shortNames: Names
  registeredAddress: string | null
  factoryAddress: string | null
  contacts: Partial<Record<'phone' | 'email' | 'address', Contact>>
  story: Names
  storyRevision: string
  fieldVisibility: Record<string, 'public' | 'private'>
}

const FIELD_VISIBILITY_KEYS = ['companyName', 'numericFacts', 'companyStory', 'brandIdentity']

const SELECT_PROFILE = `SELECT legal_names AS "legalNames", short_names AS "shortNames", registered_address AS "registeredAddress",
  factory_address AS "factoryAddress", contacts, story, story_revision AS "storyRevision",
  field_visibility AS "fieldVisibility" FROM company_profile WHERE tenant_id = $1`

// One stored name per form field, read in the same order as GET /api/company/profile. Saving also updates the
// languages that held the same text, so both pages show the new value.
const nameKey = (names: Names, typed = '') =>
  ['zh-CN', 'en', 'vi'].find((k) => names[k]) ?? Object.keys(names)[0] ?? (/\p{Script=Han}/u.test(typed) ? 'zh-CN' : 'en')
function withName(names: Names, value: string): Names {
  const next = { ...names }
  const key = nameKey(names, value)
  for (const k of new Set([key, ...Object.keys(names).filter((k) => names[k] === names[key])])) {
    if (value) next[k] = value
    else delete next[k]
  }
  return next
}

/** A Chinese legal name typed over the only, Latin one goes beside it: the Latin one stays as the English name */
function withLegalName(names: Names, value: string): Names {
  const latin = soleLatinName(names)
  return latin && /\p{Script=Han}/u.test(value) ? { ...names, 'zh-CN': value, en: latin } : withName(names, value)
}

async function authorize(tx: Tx, tenantId: string, mode: 'read' | 'write') {
  const { rows } = await tx.query("SELECT 1 WHERE app_member_can($1::uuid, 'fact.manage', $2)", [tenantId, mode])
  if (!rows.length) throw new AppError('forbidden', 'company profile access required')
}

async function saveTokens(tx: Tx, tenantId: string, color: Record<string, string>, font: Record<string, string>) {
  await tx.query(
    `INSERT INTO brand (tenant_id, design_tokens) VALUES ($1, jsonb_build_object('color', $2::jsonb, 'font', $3::jsonb))
     ON CONFLICT (tenant_id) DO UPDATE SET design_tokens = brand.design_tokens || jsonb_build_object(
       'color', coalesce(brand.design_tokens->'color', '{}'::jsonb) || $2::jsonb,
       'font', coalesce(brand.design_tokens->'font', '{}'::jsonb) || $3::jsonb)`,
    [tenantId, JSON.stringify(color), JSON.stringify(font)],
  )
}

async function audit(tx: Tx, session: AdminSession) {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
     VALUES ($1, 'USER', $2, 'company_profile.set', 'company_profile', $1)`,
    [session.tenantId, session.userId],
  )
}

/** Stored values for both forms; null when this member may not read company facts. */
export async function loadCompanyProfileForms(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const allowed = await tx.query("SELECT 1 WHERE app_member_can($1::uuid, 'fact.manage', 'read')", [session.tenantId])
    if (!allowed.rows.length) return null
    const profile = (await tx.query<ProfileRow>(SELECT_PROFILE, [session.tenantId])).rows[0]
    const tokens = (
      await tx.query<{ tokens: { color?: Record<string, string>; font?: Record<string, string>; uploadedFonts?: unknown } }>(
        'SELECT design_tokens AS tokens FROM brand WHERE tenant_id = $1',
        [session.tenantId],
      )
    ).rows[0]?.tokens
    const name = (names: Names | undefined) => (names ? (names[nameKey(names)] ?? '') : '')
    const contacts = profile?.contacts ?? {}
    const voice = await tx.query<{ terms: Record<string, string[]> }>('SELECT banned_terms AS terms FROM brand_voice WHERE tenant_id = $1', [session.tenantId])
    const font = (value: string | undefined) => FONT_FAMILIES.find((f) => f === value)
    const uploadedFonts: StoredSelfHostedFontSummary[] = parseStoredUploadedFonts(tokens?.uploadedFonts).map((item) => ({
      shortRef: item.shortRef,
      fileName: item.fileName,
      format: 'woff2' as const,
      byteLength: item.byteLength,
    }))
    // once there is a site, this card and /site/theme show the same thing: what the site uses
    const site = await siteLook(tx, session.tenantId)
    return {
      brand: {
        legalName: name(profile?.legalNames),
        displayName: name(profile?.shortNames),
        contactPhone: contacts.phone?.value ?? '',
        contactEmail: contacts.email?.value ?? '',
        factoryAddress: profile?.factoryAddress ?? '',
        primaryColor: tokens?.color?.primary,
        onPrimaryColor: tokens?.color?.onPrimary,
        headingFont: font(tokens?.font?.heading),
        bodyFont: font(tokens?.font?.body),
      },
      archive: {
        primaryColor: site?.primaryColor ?? tokens?.color?.primary,
        onPrimaryColor: site?.onPrimaryColor ?? tokens?.color?.onPrimary,
        backgroundColor: site?.backgroundColor ?? tokens?.color?.background,
        textColor: site?.textColor ?? tokens?.color?.text,
        headingFont: site?.headingFont ?? font(tokens?.font?.heading),
        bodyFont: site?.bodyFont ?? font(tokens?.font?.body),
        bannedTerms: [...new Set(Object.values(voice.rows[0]?.terms ?? {}).flat())],
        uploadedFonts,
      },
      visibility: {
        ...profile?.fieldVisibility,
        ...Object.fromEntries(
          (
            [
              ['contactPhone', contacts.phone],
              ['contactEmail', contacts.email],
              ['factoryAddress', contacts.address],
            ] as const
          ).flatMap(([key, contact]) => (contact ? [[key, contact.public ? ('public' as const) : ('private' as const)]] : [])),
        ),
      },
    }
  })
}

export async function readStoredBrandFonts(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await authorize(tx, session.tenantId, 'read')
    const tokens = (
      await tx.query<{ tokens: { font?: Record<string, string>; uploadedFonts?: unknown } }>('SELECT design_tokens AS tokens FROM brand WHERE tenant_id = $1', [
        session.tenantId,
      ])
    ).rows[0]?.tokens
    const font = (value: string | undefined) => FONT_FAMILIES.find((f) => f === value)
    const uploadedFonts = parseStoredUploadedFonts(tokens?.uploadedFonts).map((item) => ({
      id: item.shortRef,
      shortRef: item.shortRef,
      fileName: item.fileName,
      format: 'woff2' as const,
      byteLength: item.byteLength,
    }))
    return {
      fonts: {
        heading: font(tokens?.font?.heading) ?? 'inter',
        body: font(tokens?.font?.body) ?? 'inter',
      },
      uploadedFonts,
    }
  })
}

export const INVALID_WOFF2_FILE = 'invalid_woff2_file'

/** sfnt flavors a WOFF2 can wrap: TrueType (two spellings), CFF, collection */
const WOFF2_FLAVORS = new Set([0x00010000, 0x74727565, 0x4f54544f, 0x74746366])

/** The 48-byte WOFF2 header has to agree with the file itself; table data is not parsed. */
function isWoff2File(bytes: Buffer): boolean {
  if (bytes.byteLength < 48 || bytes.toString('latin1', 0, 4) !== 'wOF2') return false
  const numTables = bytes.readUInt16BE(12)
  return WOFF2_FLAVORS.has(bytes.readUInt32BE(4)) && bytes.readUInt32BE(8) === bytes.byteLength && numTables > 0 && numTables <= 512
}

export async function uploadSelfHostedBrandWoff2(db: Db, session: AdminSession, input: z.infer<typeof uploadBrandWoff2Schema>) {
  const cleanFileName = sanitizeWoff2FileName(input.fileName)
  const normalizedB64 = input.contentBase64.replace(/\s+/g, '')
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalizedB64) || normalizedB64.length % 4 !== 0) {
    throw new AppError('invalid_input', 'invalid base64 payload')
  }
  const bytes = Buffer.from(normalizedB64, 'base64')
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_SELF_HOSTED_WOFF2_BYTES) {
    throw new AppError('invalid_input', 'woff2 byte length out of bounds')
  }
  if (input.byteLength !== undefined && bytes.byteLength !== input.byteLength) {
    throw new AppError('invalid_input', 'woff2 byte length mismatch')
  }
  if (!isWoff2File(bytes)) throw new AppError('invalid_input', INVALID_WOFF2_FILE)

  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const storageKey = `brand-fonts/${session.tenantId}/${sha256}/${cleanFileName}`

  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await authorize(tx, session.tenantId, 'write')

    const existingAsset = await tx.query<{ id: string }>(
      `SELECT id::text AS id
         FROM asset
        WHERE tenant_id = $1::uuid
          AND sha256 = $2
          AND 'brand-font' = ANY(tags)
        LIMIT 1`,
      [session.tenantId, sha256],
    )
    let assetId = existingAsset.rows[0]?.id ?? ''
    if (!assetId) {
      await assertStorageRoom(tx, { storageKey, bytes: bytes.byteLength, sha256 })
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO asset (
           tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, provenance, is_factual_depiction, tags
         )
         VALUES ($1::uuid, 'DOCUMENT', 'UPLOADED', $2, 'font/woff2', $3, $4, $5::jsonb, false, ARRAY['brand-font', 'woff2'])
         RETURNING id::text AS id`,
        [
          session.tenantId,
          storageKey,
          bytes.byteLength,
          sha256,
          JSON.stringify({
            fileName: cleanFileName,
            format: 'woff2',
            selfHostedOnly: true,
            contentBase64: normalizedB64,
          }),
        ],
      )
      assetId = inserted.rows[0]?.id ?? ''
    }
    if (!assetId) throw new AppError('external_unavailable', 'failed to persist brand font asset')

    const shortRef = toShortFontRef(assetId)
    const brandRes = await tx.query<{ tokens: { uploadedFonts?: unknown } }>(
      'SELECT design_tokens AS tokens FROM brand WHERE tenant_id = $1::uuid FOR UPDATE',
      [session.tenantId],
    )
    const currentUploaded = parseStoredUploadedFonts(brandRes.rows[0]?.tokens?.uploadedFonts)
    const nextEntry: StoredUploadedFontToken = {
      assetId,
      shortRef,
      fileName: cleanFileName,
      format: 'woff2',
      byteLength: bytes.byteLength,
      sha256,
    }
    const mergedUploaded = [...currentUploaded.filter((item) => item.fileName.toLowerCase() !== cleanFileName.toLowerCase()), nextEntry]

    await tx.query(
      `INSERT INTO brand (tenant_id, design_tokens)
       VALUES ($1::uuid, jsonb_build_object('uploadedFonts', $2::jsonb))
       ON CONFLICT (tenant_id) DO UPDATE
         SET design_tokens = brand.design_tokens || jsonb_build_object('uploadedFonts', $2::jsonb),
             updated_at = now()`,
      [session.tenantId, JSON.stringify(mergedUploaded)],
    )

    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1::uuid, 'USER', $2::uuid, 'brand.font_woff2.uploaded', 'asset', $3::uuid, $4::jsonb)`,
      [
        session.tenantId,
        session.userId,
        assetId,
        JSON.stringify({
          shortRef,
          fileName: cleanFileName,
          byteLength: bytes.byteLength,
          sha256,
        }),
      ],
    )

    return {
      ok: true as const,
      saved: true as const,
      fontId: shortRef,
      shortRef,
      fileName: cleanFileName,
      format: 'woff2' as const,
      byteLength: bytes.byteLength,
    }
  })
}

export async function saveBrandProfile(db: Db, session: AdminSession, input: z.infer<typeof brandProfileSchema>) {
  const { profile, visibility: shown, locale, expectedStoryRevision } = input
  if (!(contrastRatio(profile.onPrimaryColor, profile.primaryColor) >= 4.5)) throw new AppError('validation_failed', 'contrast below 4.5:1')
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await authorize(tx, session.tenantId, 'write')
    const current = (await tx.query<ProfileRow>(`${SELECT_PROFILE} FOR UPDATE`, [session.tenantId])).rows[0]

    const contacts: Record<string, Contact> = { ...current?.contacts }
    for (const [kind, value, field] of [
      ['phone', profile.contactPhone.replace(/[\s().-]/g, ''), 'contactPhone'],
      ['email', profile.contactEmail.toLowerCase(), 'contactEmail'],
      ['address', profile.factoryAddress, 'factoryAddress'],
    ] as const) {
      if (value) contacts[kind] = { value, public: shown[field] !== 'private' }
      else delete contacts[kind]
    }
    const valid = await tx.query<{ ok: boolean }>('SELECT b_contacts_ok($1::jsonb) AS ok', [JSON.stringify(contacts)])
    if (!valid.rows[0]?.ok) throw new AppError('invalid_input', 'invalid phone or email')

    // A story edit is an unconfirmed draft (B3-07). Without a baseline revision, never replace stored text: an
    // untouched empty field is skipped, typed text is refused so the page does not report it as saved.
    const stored = current?.story ?? {}
    const story = { ...stored }
    if (profile.companyStory !== (stored[locale] ?? '') && (profile.companyStory || expectedStoryRevision !== null || !stored[locale])) {
      if (expectedStoryRevision === null ? stored[locale] : current && expectedStoryRevision !== current.storyRevision)
        throw new AppError('conflict', 'story changed')
      if (profile.companyStory) story[locale] = profile.companyStory
      else delete story[locale]
    }
    const storyChanged = story[locale] !== stored[locale]

    const namesBefore = await loadCompanyNames(tx)
    await tx.query(
      `INSERT INTO company_profile (tenant_id, legal_names, short_names, factory_address, contacts, story, field_visibility)
       VALUES ($1, $2::jsonb, $3::jsonb, $4, $5::jsonb, $6::jsonb, $8::jsonb)
       ON CONFLICT (tenant_id) DO UPDATE SET legal_names = EXCLUDED.legal_names, short_names = EXCLUDED.short_names,
         factory_address = EXCLUDED.factory_address, contacts = EXCLUDED.contacts, story = EXCLUDED.story,
         field_visibility = company_profile.field_visibility || EXCLUDED.field_visibility,
         story_confirmed_by = CASE WHEN $7 THEN NULL ELSE company_profile.story_confirmed_by END,
         story_confirmed_at = CASE WHEN $7 THEN NULL ELSE company_profile.story_confirmed_at END`,
      [
        session.tenantId,
        JSON.stringify(withLegalName(current?.legalNames ?? {}, profile.legalName)),
        JSON.stringify(withName(current?.shortNames ?? {}, profile.displayName)),
        profile.factoryAddress || null,
        JSON.stringify(contacts),
        JSON.stringify(story),
        storyChanged,
        JSON.stringify(Object.fromEntries(FIELD_VISIBILITY_KEYS.flatMap((key) => (shown[key] ? [[key, shown[key]]] : [])))),
      ],
    )
    await saveTokens(tx, session.tenantId, { primary: profile.primaryColor, onPrimary: profile.onPrimaryColor }, profile.fonts)
    await audit(tx, session)
    const namesAfter = await loadCompanyNames(tx)
    const drafts = namesBefore && namesAfter ? await refreshCompanyNameInDrafts(tx, session, namesBefore, namesAfter) : undefined
    // waiting: a story meant for buyers that nobody has confirmed, whether or not this save changed it
    const after = await tx.query<{ revision: string; waiting: boolean }>(
      `SELECT story_revision AS revision, coalesce(story, '{}'::jsonb) <> '{}'::jsonb AND story_confirmed_at IS NULL
              AND field_visibility->>'companyStory' IS DISTINCT FROM 'private' AS waiting
         FROM company_profile WHERE tenant_id = $1`,
      [session.tenantId],
    )
    const storyWaiting = after.rows[0]?.waiting === true
    return {
      status: 'brand_saved' as const,
      storyRevision: after.rows[0]?.revision,
      updatedDraftTexts: drafts?.count ?? 0,
      ...(drafts?.lockedPages.length ? { lockedPages: drafts.lockedPages } : {}),
      ...(storyWaiting ? { storyWaiting } : {}),
    }
  })
}

/** /settings/profile-brand brand archive: colors and fonts in brand.design_tokens, banned terms in brand_voice. */
export async function saveBrandArchive(db: Db, session: AdminSession, input: z.infer<typeof brandArchiveSchema>) {
  const { colors, bannedTerms, fonts, uploadedFonts, was } = input
  if (!(contrastRatio(colors.onPrimaryColor, colors.primaryColor) >= 4.5 && contrastRatio(colors.textColor, colors.backgroundColor) >= 4.5))
    throw new AppError('validation_failed', 'contrast below 4.5:1')
  const color = { primary: colors.primaryColor, onPrimary: colors.onPrimaryColor, background: colors.backgroundColor, text: colors.textColor }
  const colorsNotSaved = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await authorize(tx, session.tenantId, 'write')
    const look = (c: typeof colors, f: typeof fonts) => ({ ...c, headingFont: f.heading, bodyFont: f.body })
    const unreadable = was ? await chooseSiteLook(tx, session.tenantId, look(was.colors, was.fonts), look(colors, fonts)) : []
    // colours the site refuses are not kept in the brand archive either
    const kept = unreadable.length ? {} : color
    if (uploadedFonts.length > 0) {
      const existing = await tx.query<{ tokens: { uploadedFonts?: unknown } }>('SELECT design_tokens AS tokens FROM brand WHERE tenant_id = $1::uuid', [
        session.tenantId,
      ])
      const storedByLower = new Map(
        parseStoredUploadedFonts(existing.rows[0]?.tokens?.uploadedFonts).map((item) => [item.fileName.toLowerCase(), item] as const),
      )
      const retained: StoredUploadedFontToken[] = []
      for (const fileName of uploadedFonts) {
        const found = storedByLower.get(fileName.trim().toLowerCase())
        if (!found) throw new AppError('invalid_input', 'uploaded font not found in workspace')
        retained.push(found)
      }
      await saveTokens(tx, session.tenantId, kept, fonts)
      await tx.query(`UPDATE brand SET design_tokens = brand.design_tokens || jsonb_build_object('uploadedFonts', $2::jsonb) WHERE tenant_id = $1::uuid`, [
        session.tenantId,
        JSON.stringify(retained),
      ])
    } else {
      await saveTokens(tx, session.tenantId, kept, fonts)
    }
    await audit(tx, session)
    return unreadable
  })
  const voices = createPgBrandVoiceRepository(db)
  const voice = await voices.get(session)
  // Terms stay under the language that already holds them; new ones are filed by script.
  const terms: Record<string, string[]> = {}
  for (const term of bannedTerms) {
    const held = Object.entries(voice?.bannedTerms ?? {}).find(([, list]) => list?.includes(term))?.[0]
    const locale = held ?? (/\p{Script=Han}/u.test(term) ? 'zh-CN' : 'en')
    terms[locale] = [...(terms[locale] ?? []), term]
  }
  await voices.save({ ...session, preset: voice?.preset ?? 'PROFESSIONAL', requiredTerms: voice?.requiredTerms ?? {}, bannedTerms: terms })
  return colorsNotSaved.length ? { saved: true, colorsNotSaved } : { saved: true }
}
