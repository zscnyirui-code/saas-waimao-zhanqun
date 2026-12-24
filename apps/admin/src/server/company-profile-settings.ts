// B3-01/03/05/07: the brand profile (/content/brand) and brand archive (/settings/profile-brand). Names and addresses
// live in company_profile, contacts keep their per-item public flag (other fields use field_visibility), colors and fonts in brand.design_tokens.
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { createPgBrandVoiceRepository } from '@platform/db-repositories/brand-voice-repo'
import { contrastRatio, FONT_FAMILIES } from '@platform/sitespec'
import { z } from 'zod'
import type { AdminSession } from './session.ts'

const text = (max: number) => z.string().trim().max(max)
const hex = z.string().regex(/^#[0-9a-f]{6}$/i)
const visibility = z.enum(['public', 'private'])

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

export const brandArchiveSchema = z.strictObject({
  colors: z.strictObject({ primaryColor: hex, onPrimaryColor: hex, backgroundColor: hex, textColor: hex }),
  bannedTerms: z.array(text(64).min(1)).max(50),
  fonts: z.strictObject({ heading: z.enum(FONT_FAMILIES), body: z.enum(FONT_FAMILIES) }),
  uploadedFonts: z.array(z.string()).max(0),
})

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
      await tx.query<{ tokens: { color?: Record<string, string>; font?: Record<string, string> } }>(
        'SELECT design_tokens AS tokens FROM brand WHERE tenant_id = $1',
        [session.tenantId],
      )
    ).rows[0]?.tokens
    const name = (names: Names | undefined) => (names ? (names[nameKey(names)] ?? '') : '')
    const contacts = profile?.contacts ?? {}
    const voice = await tx.query<{ terms: Record<string, string[]> }>('SELECT banned_terms AS terms FROM brand_voice WHERE tenant_id = $1', [session.tenantId])
    const font = (value: string | undefined) => FONT_FAMILIES.find((f) => f === value)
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
        primaryColor: tokens?.color?.primary,
        onPrimaryColor: tokens?.color?.onPrimary,
        backgroundColor: tokens?.color?.background,
        textColor: tokens?.color?.text,
        headingFont: font(tokens?.font?.heading),
        bodyFont: font(tokens?.font?.body),
        bannedTerms: [...new Set(Object.values(voice.rows[0]?.terms ?? {}).flat())],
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
        JSON.stringify(withName(current?.legalNames ?? {}, profile.legalName)),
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
    const revision = await tx.query<{ revision: string }>('SELECT story_revision AS revision FROM company_profile WHERE tenant_id = $1', [session.tenantId])
    return { status: 'brand_saved' as const, storyRevision: revision.rows[0]?.revision }
  })
}

/** /settings/profile-brand brand archive: colors and fonts in brand.design_tokens, banned terms in brand_voice. */
export async function saveBrandArchive(db: Db, session: AdminSession, input: z.infer<typeof brandArchiveSchema>) {
  const { colors, bannedTerms, fonts } = input
  if (!(contrastRatio(colors.onPrimaryColor, colors.primaryColor) >= 4.5 && contrastRatio(colors.textColor, colors.backgroundColor) >= 4.5))
    throw new AppError('validation_failed', 'contrast below 4.5:1')
  const color = { primary: colors.primaryColor, onPrimary: colors.onPrimaryColor, background: colors.backgroundColor, text: colors.textColor }
  await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await authorize(tx, session.tenantId, 'write')
    await saveTokens(tx, session.tenantId, color, fonts)
    await audit(tx, session)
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
  return { saved: true }
}
