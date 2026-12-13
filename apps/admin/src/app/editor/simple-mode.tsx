'use client'
// 手机简易模式（C3-02）：区块列表 + 上移/下移/隐藏 + 改文字；全是按钮，不提供拖拽。
import { AppError } from '@platform/core'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { useTranslations } from 'next-intl'
import { useLayoutEffect, useRef, useState } from 'react'
import { applyInlineTextEdit } from '@/editor/inline-edit'
import { describeMobileSaveState, listBlocks, type MobileSaveStatus, moveBlock, toggleHidden } from '@/editor/mobile-simple'
import { fieldsForBlock, propLabel } from '@/editor/puck-config'
import type { EditorLocale } from './demo-page'

const BTN =
  'ui-interactive inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm font-medium hover:bg-surface-hover disabled:opacity-40'
const BTN_PRIMARY =
  'ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-40'

type Props = {
  page: PageData
  locale: EditorLocale
  requiredBlockIds: readonly string[]
  onChange: (page: PageData) => void
  /** 可选保存状态（对齐 Figma 2279:154135 保存中 / 237:52170 已保存），未传时保持静默兼容 */
  saveStatus?: MobileSaveStatus
  onBackToBlocks?: () => void
  onPreview?: () => void
}

const BADGE_STYLE: Record<Exclude<MobileSaveStatus['kind'], 'idle'>, string> = {
  saving: 'bg-canvas text-ink-muted',
  saved: 'bg-ok-soft text-ink',
  conflict: 'bg-danger-soft text-danger',
  error: 'bg-danger-soft text-danger',
}

const DOT_STYLE: Record<Exclude<MobileSaveStatus['kind'], 'idle'>, string> = {
  saving: 'bg-ink-muted',
  saved: 'bg-ok',
  conflict: 'bg-danger',
  error: 'bg-danger',
}

export function SimpleMode({ page, locale, requiredBlockIds, onChange, saveStatus, onBackToBlocks, onPreview }: Props) {
  const t = useTranslations('editor')
  const [open, setOpen] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [announce, setAnnounce] = useState('')
  const [pendingMove, setPendingMove] = useState<{ id: string; dir: 'up' | 'down'; target: number } | null>(null)
  const listRef = useRef<HTMLOListElement>(null)
  const rows = listBlocks(page, coreRegistry, locale, requiredBlockIds)
  const saveView = saveStatus && saveStatus.kind !== 'idle' ? describeMobileSaveState(saveStatus, locale) : null

  const run = (fn: () => PageData): void => {
    try {
      onChange(fn())
      setError(null)
    } catch (e) {
      setError(t('errorGeneric', { message: e instanceof AppError ? e.message : String(e) }))
    }
  }

  const move = (id: string, dir: 'up' | 'down', index: number): void => {
    setAnnounce('')
    run(() => moveBlock(page, id, dir))
    setPendingMove({ id, dir, target: index + (dir === 'up' ? -1 : 1) })
  }

  // onChange 返回不代表父组件接受了移动（例如他人持锁）。只核对本轮实际渲染的顺序。
  useLayoutEffect(() => {
    if (!pendingMove) return
    setPendingMove(null)
    const { id, dir, target } = pendingMove
    if (rows[target]?.id !== id) return
    setAnnounce(dir === 'up' ? t('movedUp') : t('movedDown'))
    const button = listRef.current?.querySelector<HTMLButtonElement>(`[data-move="${CSS.escape(`${id}:${dir}`)}"]`)
    if (!button || button.disabled) return
    button.focus()
    // 已聚焦的按钮随区块移出视口时，再次 focus 不一定会滚动。
    if (button.ownerDocument.activeElement === button) button.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [pendingMove, rows, t])

  return (
    <section aria-label={t('blockList')} className="mt-4">
      {saveView && saveView.kind !== 'idle' ? (
        <div className="mb-4 space-y-3" data-mobile-save-state={saveView.kind}>
          <div className="space-y-1">
            <p className="text-sm font-medium text-ink-muted">{t('mobileSavePath')}</p>
            <h2 className="text-xl font-bold text-ink">{saveView.title}</h2>
            <p className="text-sm text-ink-muted">{t('mobileSavingSub')}</p>
          </div>
          <div
            role={saveView.role}
            aria-live={saveView.live}
            className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
          >
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs ${BADGE_STYLE[saveView.kind]}`}>
              <span aria-hidden="true" className={`size-1.5 rounded-full ${DOT_STYLE[saveView.kind]}`} />
              {saveView.badge}
            </span>
            {saveStatus && 'summary' in saveStatus && saveStatus.summary ? <p className="mt-2 text-sm font-medium text-ink">{saveStatus.summary}</p> : null}
            <p className="mt-1.5 text-sm text-ink-muted">{saveView.hint}</p>
          </div>
          {saveView.kind === 'saving' || saveView.kind === 'saved' ? (
            <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-canvas px-2.5 py-0.5 text-xs text-ink-muted">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-ink-muted" />
                {t('mobilePreviewNoteBadge')}
              </span>
              <p className="mt-2 text-sm font-medium text-ink">{t('mobilePreviewNoteTitle')}</p>
              <p className="mt-1 text-sm text-ink-muted">{t('mobilePreviewNoteDesc')}</p>
            </div>
          ) : null}
          {onBackToBlocks || onPreview ? (
            <div className="space-y-2">
              {onBackToBlocks ? (
                <button type="button" className={BTN_PRIMARY} onClick={onBackToBlocks}>
                  {t('mobileBackToBlocks')}
                </button>
              ) : null}
              {onPreview ? (
                <button type="button" className={`${BTN} w-full`} onClick={onPreview}>
                  {t('mobileSharePreview')}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      <h2 className="text-base font-semibold">{t('blockList')}</h2>
      {error ? (
        <p role="alert" className="mt-2 rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <p role="status" aria-live="polite" className="sr-only">
        {announce}
      </p>
      <ol ref={listRef} className="mt-3 space-y-2">
        {rows.map((row, index) => {
          const block = (page.content as unknown as { type: string; props: Record<string, unknown> }[])[index]
          const def = coreRegistry.get(row.type)
          const textKeys =
            block && def
              ? Object.entries(fieldsForBlock(def, locale)).filter(
                  ([k, f]) => (f.type === 'text' || f.type === 'textarea') && typeof block.props[k] === 'string' && !k.startsWith('_'),
                )
              : []
          const expanded = open === row.id
          return (
            <li key={row.id} className="rounded-[var(--radius-card)] border border-line bg-surface p-3 shadow-[var(--shadow-card)]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 font-medium">
                  {row.label}
                  {row.required ? <span className="ml-2 rounded-full bg-info-soft px-2 py-0.5 text-xs text-info">{t('required')}</span> : null}
                  {row.hidden ? <span className="ml-2 rounded-full bg-warn-soft px-2 py-0.5 text-xs text-warn">{t('hiddenTag')}</span> : null}
                </span>
                <button type="button" className={BTN} data-move={`${row.id}:up`} disabled={index === 0} onClick={() => move(row.id, 'up', index)}>
                  {t('moveUp')}
                </button>
                <button
                  type="button"
                  className={BTN}
                  data-move={`${row.id}:down`}
                  disabled={index === rows.length - 1}
                  onClick={() => move(row.id, 'down', index)}
                >
                  {t('moveDown')}
                </button>
                <button
                  type="button"
                  className={BTN}
                  disabled={row.required && !row.hidden}
                  aria-describedby={row.required ? `req-note-${row.id}` : undefined}
                  onClick={() => run(() => toggleHidden(page, row.id, requiredBlockIds))}
                >
                  {row.hidden ? t('show') : t('hide')}
                </button>
                {row.required ? (
                  <span id={`req-note-${row.id}`} className="basis-full text-xs text-ink-muted">
                    {t('requiredHideNote')}
                  </span>
                ) : null}
                <button
                  type="button"
                  className={BTN}
                  aria-expanded={expanded}
                  aria-controls={`edit-${row.id}`}
                  onClick={() => setOpen(expanded ? null : row.id)}
                >
                  {expanded ? t('closeEdit') : t('editText')}
                </button>
              </div>
              {expanded ? (
                <div id={`edit-${row.id}`} className="mt-3 space-y-3">
                  {textKeys.length === 0 ? <p className="text-sm text-ink-muted">{t('noEditableText')}</p> : null}
                  {textKeys.map(([key, field]) => {
                    const inputId = `f-${row.id}-${key}`
                    const value = String(block?.props[key] ?? '')
                    const common = {
                      id: inputId,
                      value,
                      className: 'mt-1 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base',
                      onChange: (e: { currentTarget: { value: string } }) => {
                        if (e.currentTarget.value !== value) run(() => applyInlineTextEdit(page, row.id, key, e.currentTarget.value))
                      },
                    }
                    return (
                      <div key={key}>
                        <label htmlFor={inputId} className="block text-sm font-medium">
                          {propLabel(key, locale)}
                        </label>
                        {field.type === 'textarea' ? <textarea rows={3} {...common} /> : <input type="text" {...common} />}
                      </div>
                    )
                  })}
                </div>
              ) : null}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
