// B3-07: the confirmed company story becomes an ordinary text section of the company page draft when the merchant asks.
// From then on it is page text: checks, publishing, rollback, languages and brand sites treat it like any other.
import { createHash } from 'node:crypto'
import { AppError, isSiteLocale, type SiteLocale } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { normalizeStoredDocument, type PageData, plainText, richTextSchema } from '@platform/sitespec'
import { replaceSitePageDraftInTx } from './editor-lifecycle'
import { createCompanyPageInTx } from './onboarding-generate'
import { markTranslationsStale } from './pages'
import type { AdminSession } from './session'

/**
 * `older`: the section is on the page but its story is no longer confirmed or public. `translated`: it came with a
 * translation of the page from another language.
 */
export type StoryPlacement = 'add' | 'current' | 'update' | 'edited' | 'older' | 'translated' | 'no_page' | 'no_language'
export interface StoryLocaleState {
  readonly locale: SiteLocale
  readonly placement: StoryPlacement
  readonly draftVersion: number
  /** the section's words were changed since it was put there: replacing or removing it asks first */
  readonly edited: boolean
}
export interface StoryPageState {
  readonly pageId: string | null
  readonly canEdit: boolean
  readonly locales: readonly StoryLocaleState[]
}
export type StoryRefusal =
  | 'not_confirmed'
  | 'no_page'
  | 'no_language'
  | 'edited'
  | 'conflict'
  | 'locked'
  | 'address_taken'
  | 'no_site'
  | 'tags'
  | 'control_characters'
  | 'too_long'
export type StoryAddResult = { readonly ok: true; readonly pageId: string } | { readonly ok: false; readonly code: StoryRefusal; readonly holder?: string }
type Change = { readonly locale: SiteLocale; readonly expectedDraftVersion: number; readonly replaceEdited?: boolean }

type Block = PageData['content'][number]
type Paragraph = { type: string; children?: unknown }

const PREFIX = 'company-story'
const isSection = (block: Block) => block.type === 'RichText' && block.props.id.startsWith(PREFIX)
const paragraphsOf = (story: string | undefined) =>
  (story ?? '')
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean)
const sectionBlocks = (paragraphs: readonly string[]) => paragraphs.map((text) => ({ type: 'p', children: [{ text }] }))
const contentOf = (block: Block) => (block.props as unknown as { content: { blocks: Paragraph[] } }).content.blocks

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  )
/** The section's id carries what was placed, so an edit made since shows, after a restore or a copy of the site too */
const idFor = (blocks: readonly Paragraph[]) => `${PREFIX}-${createHash('sha256').update(canonical(blocks)).digest('hex').slice(0, 16)}`

async function load(tx: Tx, tenantId: string, lock: boolean) {
  const profile = (
    await tx.query<{ story: Record<string, string> | null; confirmed: boolean; hidden: boolean }>(
      `SELECT story, story_confirmed_at IS NOT NULL AS confirmed, coalesce(field_visibility ->> 'companyStory' = 'private', false) AS hidden
         FROM company_profile WHERE tenant_id = $1`,
      [tenantId],
    )
  ).rows[0]
  const page = (
    await tx.query<{ id: string; draft_version: number; draft_data: unknown }>(
      `SELECT id, draft_version, draft_data FROM page WHERE tenant_id = $1 AND page_type = 'ABOUT' ORDER BY created_at, id LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
      [tenantId],
    )
  ).rows[0]
  const docs = page ? (normalizeStoredDocument(page.draft_data) as unknown as { locales: Partial<Record<string, PageData>> }).locales : {}
  const story = profile?.confirmed && !profile.hidden ? (profile.story ?? {}) : {}
  return { page, docs, story }
}

const isEdited = (section: Block) => section.props.id !== idFor(contentOf(section))

function placementOf(docs: Partial<Record<string, PageData>>, locale: string, story: Partial<Record<string, string>>): StoryPlacement | null {
  const doc = docs[locale]
  const paragraphs = paragraphsOf(story[locale])
  const section = doc?.content.find(isSection)
  if (section) {
    if (paragraphs.length && canonical(contentOf(section)) === canonical(sectionBlocks(paragraphs))) return 'current'
    // a translation keeps the id of the section it was made from, and says other words
    const copied = isEdited(section) && Object.entries(docs).some(([l, d]) => l !== locale && d?.content.some((b) => b.props.id === section.props.id))
    if (copied && Object.values(story).some((text) => paragraphsOf(text).length)) return 'translated'
  }
  if (!paragraphs.length) return section ? 'older' : null
  if (!doc) return 'no_language'
  if (!section) return 'add'
  return isEdited(section) ? 'edited' : 'update'
}

export async function readStoryPageState(db: Db, session: AdminSession): Promise<StoryPageState> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { page, docs, story } = await load(tx, session.tenantId, false)
    const can = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [session.tenantId])
    const locales = [...new Set([...Object.keys(story), ...Object.keys(docs)])].filter(isSiteLocale).flatMap((locale) => {
      const placement = page ? placementOf(docs, locale, story) : paragraphsOf(story[locale]).length ? 'no_page' : null
      const section = docs[locale]?.content.find(isSection)
      return placement ? [{ locale, placement, draftVersion: page?.draft_version ?? 0, edited: section ? isEdited(section) : false }] : []
    })
    return { pageId: page?.id ?? null, canEdit: can.rows[0]?.allowed === true, locales }
  })
}

/** Which page rule the text breaks; the page takes it as written or not at all */
function brokenRule(paragraphs: readonly string[]): StoryRefusal | null {
  const result = richTextSchema.safeParse({ blocks: sectionBlocks(paragraphs) })
  if (result.success) return null
  if (paragraphs.length > 400 || paragraphs.some((p) => p.length > 4000)) return 'too_long'
  const messages = paragraphs.flatMap(
    (p) =>
      plainText(4000)
        .safeParse(p)
        .error?.issues.map((i) => i.message) ?? [],
  )
  return messages.includes('HTML is not allowed') ? 'tags' : 'control_characters'
}

/** One change to the company page draft by a member who edits pages, while nobody else is editing it */
async function onCompanyPage(
  db: Db,
  session: AdminSession,
  change: (tx: Tx, loaded: Awaited<ReturnType<typeof load>>) => Promise<StoryAddResult>,
): Promise<StoryAddResult> {
  try {
    return await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requirePageEditor(tx, session)
      const loaded = await load(tx, session.tenantId, true)
      const holder = loaded.page
        ? (
            await tx.query<{ name: string | null }>(
              `SELECT u.display_name AS name FROM edit_lock l LEFT JOIN user_account u ON u.id = l.holder_user_id
                WHERE l.tenant_id = $1 AND l.page_id = $2 AND l.expires_at > now() AND l.holder_user_id <> $3`,
              [session.tenantId, loaded.page.id, session.userId],
            )
          ).rows[0]
        : undefined
      if (holder) return { ok: false, code: 'locked', ...(holder.name ? { holder: holder.name } : {}) }
      return change(tx, loaded)
    })
  } catch (error) {
    // the database's own lock refusal, taken between the check and the write
    if ((error as { code?: string } | null)?.code === '55P03') return { ok: false, code: 'locked' }
    throw error
  }
}

async function requirePageEditor(tx: Tx, session: AdminSession): Promise<void> {
  const can = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [session.tenantId])
  if (can.rows[0]?.allowed !== true) throw new AppError('forbidden', 'page edit access required')
}

async function save(tx: Tx, session: AdminSession, pageId: string, locale: SiteLocale, before: PageData, content: Block[], action: 'add_to' | 'remove_from') {
  const page = { ...before, content } as PageData
  await replaceSitePageDraftInTx(tx, session, { pageId, locale, page })
  await markTranslationsStale(tx, session.tenantId, pageId, locale, before, page)
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ($1, 'USER', $2, $3, 'PAGE', $4, jsonb_build_object('locale', $5::text))`,
    [session.tenantId, session.userId, `company_profile.story.${action}_page`, pageId, locale],
  )
}

export async function addStoryToCompanyPage(db: Db, session: AdminSession, input: Change): Promise<StoryAddResult> {
  return onCompanyPage(db, session, async (tx, { page, docs, story }) => {
    const paragraphs = paragraphsOf(story[input.locale])
    if (!paragraphs.length) return { ok: false, code: 'not_confirmed' }
    if (!page) return { ok: false, code: 'no_page' }
    const doc = docs[input.locale]
    if (!doc) return { ok: false, code: 'no_language' }
    if (page.draft_version !== input.expectedDraftVersion) return { ok: false, code: 'conflict' }
    if (placementOf(docs, input.locale, story) === 'current') return { ok: true, pageId: page.id }
    const at = doc.content.findIndex(isSection)
    const held = doc.content[at]
    if (held && isEdited(held) && !input.replaceEdited) return { ok: false, code: 'edited' }
    const broken = brokenRule(paragraphs)
    if (broken) return { ok: false, code: broken }

    const blocks = sectionBlocks(paragraphs)
    const section = {
      type: 'RichText',
      props: { width: 'normal', ...held?.props, id: idFor(blocks), _v: 1, content: { blocks } },
    } as Block
    // a new section goes under the page heading
    const start = at >= 0 ? at : doc.content.findIndex((b) => b.type === 'Hero') + 1
    const content = [...doc.content.slice(0, start), section, ...doc.content.slice(at >= 0 ? at + 1 : start)]
    await save(tx, session, page.id, input.locale, doc, content, 'add_to')
    return { ok: true, pageId: page.id }
  })
}

export async function removeStoryFromCompanyPage(db: Db, session: AdminSession, input: Change): Promise<StoryAddResult> {
  return onCompanyPage(db, session, async (tx, { page, docs }) => {
    if (!page) return { ok: false, code: 'no_page' }
    const doc = docs[input.locale]
    if (!doc) return { ok: false, code: 'no_language' }
    if (page.draft_version !== input.expectedDraftVersion) return { ok: false, code: 'conflict' }
    if (!input.replaceEdited && doc.content.some((b) => isSection(b) && isEdited(b))) return { ok: false, code: 'edited' }
    const content = doc.content.filter((b) => !isSection(b))
    if (content.length < doc.content.length) await save(tx, session, page.id, input.locale, doc, content, 'remove_from')
    return { ok: true, pageId: page.id }
  })
}

/** Creates the company page again for a site that has none. */
export async function restoreCompanyPage(db: Db, session: AdminSession): Promise<StoryAddResult> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await requirePageEditor(tx, session)
    const { page } = await load(tx, session.tenantId, false)
    if (page) return { ok: true, pageId: page.id }
    const made = await createCompanyPageInTx(tx, session)
    return typeof made === 'string' ? { ok: false, code: made } : { ok: true, pageId: made.pageId }
  })
}
