// C5-07：给网站加第二语言（含从右到左的阿拉伯语），逐页录入译文，两种语言一起发布。

import { isRtl } from '@platform/core'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { roleGate } from '@/components/role-gate'
import { Button } from '@/components/ui/button'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import { loadSiteTranslation, TRANSLATABLE_LOCALES } from '@/server/site-translation'
import { publishLanguagesAction, saveOwnTextsAction, saveTranslationAction, setLanguageAction } from './actions'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

const NAMES: Record<string, string> = { en: 'English', 'zh-CN': '简体中文', 'zh-TW': '繁體中文', ar: 'العربية' }
const CARD = 'rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]'
const INPUT = 'ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-base field-sizing-content'

type Props = { searchParams?: Promise<{ page?: string; done?: string; error?: string }> }

export default async function SiteLanguagesPage(props: Props) {
  const session = await requireSession()
  const blocked = await roleGate(session, 'website', '/site')
  if (blocked) return blocked
  const locale = await getLocale()
  const copy = locale === 'en' ? en : zhCN
  const query = (await props.searchParams) ?? {}
  const state = await loadSiteTranslation(await getDb(), session)
  const second = state?.secondLocale ?? null
  const left = (strings: { target: string }[]) => strings.filter((s) => s.target === '').length
  const total = state ? state.pages.reduce((n, p) => n + left(p.strings), 0) : 0
  const firstOpen = query.page ?? state?.pages.find((p) => left(p.strings) > 0 || p.stale)?.key

  return (
    <AppShell current="/site" title={copy.title}>
      <div className="mx-auto w-full max-w-3xl space-y-4">
        <h1 className="sr-only md:not-sr-only type-h1 text-ink">{copy.title}</h1>
        <p className="type-body text-ink-muted">{copy.intro}</p>
        {query.done === 'saved' || query.done === 'language' || query.done === 'published' ? (
          <p role="status" className="rounded-[var(--radius-control)] bg-ok-soft px-3 py-2 text-sm text-ok">
            {copy.done[query.done]}
          </p>
        ) : null}
        {query.error ? (
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-sm break-words text-danger">
            {query.error === 'missing' ? copy.missing : query.error}
          </p>
        ) : null}

        {!state ? (
          <p className="text-sm">
            {copy.noHome}{' '}
            <Link className="underline" href="/editor">
              {copy.openEditor}
            </Link>
          </p>
        ) : (
          <>
            <form action={setLanguageAction} className={`${CARD} flex flex-wrap items-end gap-3`}>
              <label className="flex min-w-0 flex-1 basis-56 flex-col gap-1 text-sm font-medium">
                {copy.second.replace('{default}', NAMES[state.defaultLocale] ?? state.defaultLocale)}
                <select name="locale" defaultValue={second ?? ''} disabled={!state.canEdit} className={INPUT}>
                  <option value="">{copy.none}</option>
                  {TRANSLATABLE_LOCALES.filter((l) => l !== state.defaultLocale).map((l) => (
                    <option key={l} value={l} lang={l}>
                      {NAMES[l]}
                    </option>
                  ))}
                </select>
              </label>
              {state.canEdit ? (
                <Button type="submit" variant="outline" className="min-h-11">
                  {copy.apply}
                </Button>
              ) : (
                <p data-role-note="" className="basis-full text-sm text-ink-muted">
                  {locale === 'en'
                    ? 'Only a workspace owner, admin or editor can change the site languages and translations.'
                    : '只有工作区所有者、管理员或编辑可以修改站点语言和译文。'}
                </p>
              )}
            </form>

            {second && state.pages.length === 0 ? (
              <p className="text-sm">
                {copy.noHome}{' '}
                <Link className="underline" href="/editor">
                  {copy.openEditor}
                </Link>
              </p>
            ) : null}

            {state.formLabels.length > 0 ? (
              <div className={`${CARD} space-y-2 text-sm`} data-untranslated-form-label="">
                <p className="text-warn">{copy.formLabels}</p>
                <ul className="list-disc ps-5" lang="zh-CN">
                  {state.formLabels.map((label) => (
                    <li key={label}>{label}</li>
                  ))}
                </ul>
                <Link className="underline" href="/editor/form-designer">
                  {copy.openFormDesigner}
                </Link>
              </div>
            ) : null}

            {second && state.ownTexts.length > 0 ? (
              <details className={CARD} data-own-texts="">
                <summary className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-2 text-sm font-semibold">
                  <span>{copy.ownTexts}</span>
                  <span className={left(state.ownTexts) > 0 ? 'text-warn' : 'text-ok'}>
                    {left(state.ownTexts) > 0 ? copy.untranslated.replace('{count}', String(left(state.ownTexts))) : copy.translated}
                  </span>
                </summary>
                <form action={saveOwnTextsAction} className="mt-3 space-y-4">
                  <p className="text-sm text-ink-muted">{copy.ownTextsNote}</p>
                  {state.ownTexts.map((s) => (
                    <label key={s.key} className="flex flex-col gap-1 text-sm">
                      <span dir="auto" className="break-words text-ink-muted">
                        {s.source}
                      </span>
                      <input
                        name={`o:${s.key}`}
                        defaultValue={s.target}
                        readOnly={!state.canEdit}
                        maxLength={300}
                        lang={second}
                        dir={isRtl(second) ? 'rtl' : 'ltr'}
                        className={INPUT}
                      />
                    </label>
                  ))}
                  {state.canEdit ? (
                    <Button type="submit" className="min-h-11">
                      {copy.saveOwnTexts}
                    </Button>
                  ) : null}
                </form>
              </details>
            ) : null}

            {second && state.pages.length > 0 ? (
              <>
                {state.pages.map((page) => (
                  <details key={page.key} open={page.key === firstOpen} className={CARD}>
                    <summary className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-2 text-sm font-semibold">
                      <span className="break-all">
                        {(page.type === 'CUSTOM' && page.title) || (copy.types[page.type as keyof typeof copy.types] ?? page.type)}{' '}
                        <span className="font-normal text-ink-muted">{page.route}</span>
                      </span>
                      <span className={left(page.strings) > 0 || page.stale ? 'text-warn' : 'text-ok'}>
                        {left(page.strings) > 0 ? copy.untranslated.replace('{count}', String(left(page.strings))) : page.stale ? copy.stale : copy.translated}
                      </span>
                    </summary>
                    <form action={saveTranslationAction} className="mt-3 space-y-4">
                      <input type="hidden" name="pageKey" value={page.key} />
                      {page.strings.map((s) => (
                        <label key={s.key} className="flex flex-col gap-1 text-sm">
                          <span lang={state.defaultLocale} dir="auto" className="whitespace-pre-wrap break-words text-ink-muted">
                            {s.source}
                          </span>
                          <textarea
                            name={`t:${s.key}`}
                            defaultValue={s.target}
                            readOnly={!state.canEdit}
                            required
                            rows={1}
                            maxLength={s.maxLength}
                            lang={second}
                            dir={isRtl(second) ? 'rtl' : 'ltr'}
                            className={`${INPUT} ${s.target === '' ? 'border-warn' : ''}`}
                          />
                        </label>
                      ))}
                      {state.canEdit ? (
                        <Button type="submit" className="min-h-11">
                          {copy.save}
                        </Button>
                      ) : null}
                    </form>
                  </details>
                ))}
                <form action={publishLanguagesAction} className={`${CARD} space-y-2`}>
                  <p className="text-sm text-ink-muted">{total > 0 ? copy.publishBlocked.replace('{count}', String(total)) : copy.publishNote}</p>
                  {state.canEdit ? (
                    <Button type="submit" className="min-h-11" disabled={total > 0}>
                      {copy.publish}
                    </Button>
                  ) : null}
                </form>
              </>
            ) : null}
          </>
        )}
      </div>
    </AppShell>
  )
}
