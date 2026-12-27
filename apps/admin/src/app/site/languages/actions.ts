'use server'
// “网站语言”页的动作（C5-07）。身份只取会话；发布复用编辑器的同一条静态发布管线。
import { toAppError } from '@platform/core'
import { redirect } from 'next/navigation'
import { executeEditorAtomicPublish } from '@/app/editor/static-root-publish'
import { getDb } from '@/server/db'
import { loadHomeDraft } from '@/server/pages'
import { requireSession } from '@/server/session'
import { loadSiteTranslation, saveOwnTexts, savePageTranslation, setSecondLocale } from '@/server/site-translation'

const back = (query: Record<string, string>): never => redirect(`/site/languages?${new URLSearchParams(query)}`)

export async function setLanguageAction(form: FormData): Promise<void> {
  const session = await requireSession()
  const locale = String(form.get('locale') ?? '')
  const failed = await setSecondLocale(await getDb(), session, locale || null).then(
    () => null,
    (e: unknown) => toAppError(e).message,
  )
  back(failed ? { error: failed } : { done: 'language' })
}

export async function saveTranslationAction(form: FormData): Promise<void> {
  const session = await requireSession()
  const pageKey = String(form.get('pageKey') ?? '')
  const values: Record<string, string> = {}
  for (const [name, value] of form) if (name.startsWith('t:') && typeof value === 'string') values[name.slice(2)] = value
  const result = await savePageTranslation(await getDb(), session, { pageKey, values }).catch((e: unknown) => ({
    ok: false as const,
    missing: 0,
    issues: [toAppError(e).message],
  }))
  back(result.ok ? { done: 'saved' } : { page: pageKey, error: result.issues.join('; ') || 'missing' })
}

export async function saveOwnTextsAction(form: FormData): Promise<void> {
  const session = await requireSession()
  const values: Record<string, string> = {}
  for (const [name, value] of form) if (name.startsWith('o:') && typeof value === 'string') values[name.slice(2)] = value
  const failed = await saveOwnTexts(await getDb(), session, values).then(
    () => null,
    (e: unknown) => toAppError(e).message,
  )
  back(failed ? { error: failed } : { done: 'saved' })
}

export async function publishLanguagesAction(): Promise<void> {
  const session = await requireSession()
  const db = await getDb()
  const state = await loadSiteTranslation(db, session)
  if (!state?.secondLocale || state.pages.some((p) => p.strings.some((s) => s.target === ''))) back({ error: 'missing' })
  // 先发默认语言，再发第二语言：第二语言的版本沿用刚上线的默认语言首页
  for (const locale of [state?.defaultLocale, state?.secondLocale]) {
    if (!locale) continue
    const home = await loadHomeDraft(db, session, locale)
    if (home.status !== 'ok' || !home.page) return back({ error: 'missing' })
    const result = await executeEditorAtomicPublish(home.page, locale, {
      hasExplicitTarget: true,
      target: { siteId: home.siteId, pageId: home.pageId, expectedDraftVersion: home.draftVersion },
    })
    if (!result.ok) back({ error: 'issues' in result ? result.issues.join('; ') : result.message })
  }
  back({ done: 'published' })
}
