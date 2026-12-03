'use client'
// 手机简易模式（C3-02）：区块列表 + 上移/下移/隐藏 + 改文字；全是按钮，不提供拖拽。
import { AppError } from '@platform/core'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { applyInlineTextEdit } from '@/editor/inline-edit'
import { listBlocks, moveBlock, toggleHidden } from '@/editor/mobile-simple'
import { fieldsForBlock } from '@/editor/puck-config'
import type { EditorLocale } from './demo-page'

const BTN =
  'ui-interactive inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm font-medium hover:bg-surface-hover disabled:opacity-40'

type Props = { page: PageData; locale: EditorLocale; requiredBlockIds: readonly string[]; onChange: (page: PageData) => void }

export function SimpleMode({ page, locale, requiredBlockIds, onChange }: Props) {
  const t = useTranslations('editor')
  const [open, setOpen] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const rows = listBlocks(page, coreRegistry, locale, requiredBlockIds)

  const run = (fn: () => PageData): void => {
    try {
      onChange(fn())
      setError(null)
    } catch (e) {
      setError(t('errorGeneric', { message: e instanceof AppError ? e.message : String(e) }))
    }
  }

  return (
    <section aria-label={t('blockList')} className="mt-4">
      <h2 className="text-base font-semibold">{t('blockList')}</h2>
      {error ? (
        <p role="alert" className="mt-2 rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <ol className="mt-3 space-y-2">
        {rows.map((row, index) => {
          const block = (page.content as unknown as { type: string; props: Record<string, unknown> }[])[index]
          const def = coreRegistry.get(row.type)
          const textKeys = block && def ? Object.entries(fieldsForBlock(def, locale)).filter(([k, f]) => (f.type === 'text' || f.type === 'textarea') && typeof block.props[k] === 'string' && !k.startsWith('_')) : []
          const expanded = open === row.id
          return (
            <li key={row.id} className="rounded-[var(--radius-card)] border border-line bg-surface p-3 shadow-[var(--shadow-card)]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 font-medium">
                  {row.label}
                  {row.required ? <span className="ml-2 rounded-full bg-info-soft px-2 py-0.5 text-xs text-info">{t('required')}</span> : null}
                  {row.hidden ? <span className="ml-2 rounded-full bg-warn-soft px-2 py-0.5 text-xs text-warn">{t('hiddenTag')}</span> : null}
                </span>
                <button type="button" className={BTN} disabled={index === 0} onClick={() => run(() => moveBlock(page, row.id, 'up'))}>
                  {t('moveUp')}
                </button>
                <button type="button" className={BTN} disabled={index === rows.length - 1} onClick={() => run(() => moveBlock(page, row.id, 'down'))}>
                  {t('moveDown')}
                </button>
                <button
                  type="button"
                  className={BTN}
                  disabled={row.required && !row.hidden}
                  title={row.required ? t('required_hint') : undefined}
                  onClick={() => run(() => toggleHidden(page, row.id, requiredBlockIds))}
                >
                  {row.hidden ? t('show') : t('hide')}
                </button>
                <button type="button" className={BTN} aria-expanded={expanded} aria-controls={`edit-${row.id}`} onClick={() => setOpen(expanded ? null : row.id)}>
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
                      defaultValue: value,
                      className: 'mt-1 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base',
                      onBlur: (e: { currentTarget: { value: string } }) => {
                        if (e.currentTarget.value !== value) run(() => applyInlineTextEdit(page, row.id, key, e.currentTarget.value))
                      },
                    }
                    return (
                      <div key={key}>
                        <label htmlFor={inputId} className="block text-sm font-medium">
                          {key}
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
