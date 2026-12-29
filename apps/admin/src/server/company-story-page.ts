// B3-07: the confirmed company story becomes an ordinary text section of the company page draft when the merchant asks.
// From then on it is page text: checks, publishing, rollback, languages and brand sites treat it like any other.
import { createHash } from 'node:crypto'
import { AppError, isSiteLocale, type SiteLocale } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { normalizeStoredDocument, type PageData, plainText, richTextSchema } from '@platform/sitespec'
import { replaceSitePageDraftInTx } from './editor-lifecycle'
import type { AdminSession } from './session'

/** `older`: the section is on the page but its story is no longer confirmed or public */
export type StoryPlacement = 'add' | 'current' | 'update' | 'edited' | 'older' | 'no_page' | 'no_language'
export interface StoryLocaleState {
  readonly locale: SiteLocale
  readonly placement: StoryPlacement
  readonly draftVersion: number
}
export interface StoryPageState {
  readonly pageId: string | null
  readonly canEdit: boolean
  readonly locales: readonly StoryLocaleState[]
}
export type StoryRefusal = 'not_confirmed' | 'no_page' | 'no_language' | 'edited' | 'conflict' | 'tags' | 'control_characters' | 'too_long'
export type StoryAddResult = { readonly ok: true; readonly pageId: string } | { readonly ok: false; readonly code: StoryRefusal }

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

function placementOf(doc: PageData | undefined, paragraphs: readonly string[]): StoryPlacement | null {
  const section = doc?.content.find(isSection)
  if (!paragraphs.length) return section ? 'older' : null
  if (!doc) return 'no_language'
  if (!section) return 'add'
  const held = contentOf(section)
  if (canonical(held) === canonical(sectionBlocks(paragraphs))) return 'current'
  return section.props.id === idFor(held) ? 'update' : 'edited'
}

export async function readStoryPageState(db: Db, session: AdminSession): Promise<StoryPageState> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { page, docs, story } = await load(tx, session.tenantId, false)
    const can = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [session.tenantId])
    const locales = [...new Set([...Object.keys(story), ...Object.keys(docs)])].filter(isSiteLocale).flatMap((locale) => {
      const paragraphs = paragraphsOf(story[locale])
      const placement = page ? placementOf(docs[locale], paragraphs) : paragraphs.length ? 'no_page' : null
      return placement ? [{ locale, placement, draftVersion: page?.draft_version ?? 0 }] : []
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

export async function addStoryToCompanyPage(
  db: Db,
  session: AdminSession,
  input: { readonly locale: SiteLocale; readonly expectedDraftVersion: number; readonly replaceEdited?: boolean },
): Promise<StoryAddResult> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const can = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [session.tenantId])
    if (can.rows[0]?.allowed !== true) throw new AppError('forbidden', 'page edit access required')
    const { page, docs, story } = await load(tx, session.tenantId, true)
    const paragraphs = paragraphsOf(story[input.locale])
    if (!paragraphs.length) return { ok: false, code: 'not_confirmed' }
    if (!page) return { ok: false, code: 'no_page' }
    const doc = docs[input.locale]
    if (!doc) return { ok: false, code: 'no_language' }
    if (page.draft_version !== input.expectedDraftVersion) return { ok: false, code: 'conflict' }
    const placement = placementOf(doc, paragraphs)
    if (placement === 'current') return { ok: true, pageId: page.id }
    if (placement === 'edited' && !input.replaceEdited) return { ok: false, code: 'edited' }
    const broken = brokenRule(paragraphs)
    if (broken) return { ok: false, code: broken }

    const blocks = sectionBlocks(paragraphs)
    const at = doc.content.findIndex(isSection)
    const held = doc.content[at]
    const section = {
      type: 'RichText',
      props: { width: 'normal', ...held?.props, id: idFor(blocks), _v: 1, content: { blocks } },
    } as Block
    // a new section goes under the page heading
    const start = at >= 0 ? at : doc.content.findIndex((b) => b.type === 'Hero') + 1
    const content = [...doc.content.slice(0, start), section, ...doc.content.slice(at >= 0 ? at + 1 : start)]
    await replaceSitePageDraftInTx(tx, session, { pageId: page.id, locale: input.locale, page: { ...doc, content } as PageData })
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1, 'USER', $2, 'company_profile.story.add_to_page', 'PAGE', $3, jsonb_build_object('locale', $4::text))`,
      [session.tenantId, session.userId, page.id, input.locale],
    )
    return { ok: true, pageId: page.id }
  })
}
