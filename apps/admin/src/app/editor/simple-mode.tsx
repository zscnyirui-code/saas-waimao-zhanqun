'use client'
import { AppError } from '@platform/core'
// 手机简易模式（C3-02）：区块列表 + 上移/下移/隐藏 + 改文字；全是按钮，不提供拖拽。
import { examplePictureSrc } from '@platform/renderer/example-content'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { useTranslations } from 'next-intl'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { EXAMPLE_NOTE, exampleMarkOf } from '@/editor/example-note'
import {
  type EditorMediaAsset,
  evaluateFactualPhotoSelection,
  getFactualPhotoGuardCopy,
  isAiOrigin,
  isFactualPhotoSlot,
  NOT_APPROVED_COPY,
} from '@/editor/factual-photo-guard'
import { applyInlineTextEdit } from '@/editor/inline-edit'
import { LimitedField } from '@/editor/limited-field'
import { applyBlockImageEdit, describeMobileSaveState, listBlocks, type MobileSaveStatus, moveBlock, toggleHidden } from '@/editor/mobile-simple'
import { pictureAt, picturePaths } from '@/editor/picture-places'
import { fieldsForBlock, propLabel } from '@/editor/puck-config'
import type { Jump } from '@/editor/save-problem'
import type { EditorLocale } from './demo-page'

const BTN =
  'ui-interactive inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm font-medium hover:bg-surface-hover disabled:opacity-40'
const BTN_PRIMARY =
  'ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-40'

type Props = {
  page: PageData
  locale: EditorLocale
  requiredBlockIds: readonly string[]
  /** Language of the content being edited, which decides what counts as an unchanged example */
  contentLocale?: EditorLocale
  onChange: (page: PageData) => void
  /** 可选保存状态（对齐 Figma 2279:154135 保存中 / 237:52170 已保存），未传时保持静默兼容 */
  saveStatus?: MobileSaveStatus
  /** 可选素材列表：传入时在实拍位区块展开区启用 mobGuard 主图替换与 AI 素材拦截 */
  mediaAssets?: readonly EditorMediaAsset[]
  onBackToBlocks?: () => void
  onPreview?: () => void
  /** a text that is too long, to be opened and focused */
  jump?: Jump | null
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

export function SimpleMode({
  page,
  locale,
  requiredBlockIds,
  onChange,
  saveStatus,
  mediaAssets,
  onBackToBlocks,
  onPreview,
  contentLocale = 'en',
  jump,
}: Props) {
  const t = useTranslations('editor')
  const [open, setOpen] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // which of a section's pictures the photo list below changes, by block id
  const [chosenPlaces, setChosenPlaces] = useState<Record<string, string>>({})
  const [photoGuardErrors, setPhotoGuardErrors] = useState<Record<string, string>>({})
  const [announce, setAnnounce] = useState('')
  const [pendingMove, setPendingMove] = useState<{ id: string; dir: 'up' | 'down'; target: number } | null>(null)
  const listRef = useRef<HTMLOListElement>(null)
  const rows = listBlocks(page, FULL_BLOCK_REGISTRY, locale, requiredBlockIds)
  const saveView = saveStatus && saveStatus.kind !== 'idle' ? describeMobileSaveState(saveStatus, locale) : null
  const mobGuardCopy = getFactualPhotoGuardCopy(locale, 'mobile')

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

  const clearGuardError = (blockId: string): void => {
    setPhotoGuardErrors(({ [blockId]: _cleared, ...others }) => others)
  }

  const pickPhotoForBlock = (blockId: string, path: string, factualPhotoSlot: boolean, asset: EditorMediaAsset): void => {
    const decision = evaluateFactualPhotoSelection({ factualPhotoSlot, asset, locale, surface: 'mobile' })
    if (!decision.allowed) {
      setPhotoGuardErrors((prev) => ({ ...prev, [blockId]: decision.detail }))
      return
    }
    clearGuardError(blockId)
    run(() => applyBlockImageEdit(page, blockId, path, asset, locale, contentLocale, mediaAssets))
  }

  useEffect(() => {
    if (!jump || jump.done || jump.to.blockId === null) return
    jump.done = true
    const { blockId, path } = jump.to
    setOpen(blockId)
    // after the section has been drawn open
    setTimeout(() => document.getElementById(`f-${blockId}-${path.join('.')}`)?.focus())
  }, [jump])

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
          const def = FULL_BLOCK_REGISTRY.get(row.type)
          const textKeys =
            block && def
              ? Object.entries(fieldsForBlock(def, locale)).filter(
                  ([k, f]) => (f.type === 'text' || f.type === 'textarea') && typeof block.props[k] === 'string' && !k.startsWith('_'),
                )
              : []
          const places = block ? picturePaths(block.props) : []
          const chosenPlace = chosenPlaces[row.id]
          const place = chosenPlace !== undefined && places.includes(chosenPlace) ? chosenPlace : places[0]
          const factual = place !== undefined && isFactualPhotoSlot({ blockType: row.type, fieldName: place })
          const blockGuardError = photoGuardErrors[row.id]
          const chosenId = block && place !== undefined ? pictureAt(block.props, place)?.assetId : undefined
          const unapproved = mediaAssets?.find((asset) => asset.assetId === chosenId && asset.publicReady === false)
          const expanded = open === row.id
          const example = block ? exampleMarkOf(block.type, block.props, contentLocale) : undefined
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
                {example?.left ? (
                  <span data-example-mark="" className="basis-full rounded-[var(--radius-control)] bg-warn-soft px-2 py-1 text-xs text-warn">
                    {EXAMPLE_NOTE[locale]}
                  </span>
                ) : null}
              </div>
              {expanded ? (
                <div id={`edit-${row.id}`} className="mt-3 space-y-3">
                  {textKeys.length === 0 && places.length === 0 ? <p className="text-sm text-ink-muted">{t('noEditableText')}</p> : null}
                  {textKeys.map(([key, field]) => {
                    const inputId = `f-${row.id}-${key}`
                    const value = String(block?.props[key] ?? '')
                    const common = {
                      id: inputId,
                      className: 'mt-1 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base',
                    }
                    return (
                      <div key={key}>
                        <label htmlFor={inputId} className="block text-sm font-medium">
                          {propLabel(key, locale)}
                          {example?.fields.includes(key) ? ` (${EXAMPLE_NOTE[locale]})` : null}
                        </label>
                        <LimitedField
                          multiline={field.type === 'textarea'}
                          limit={(field as { maxLength?: number }).maxLength}
                          locale={locale}
                          value={value}
                          onChange={(next) => run(() => applyInlineTextEdit(page, row.id, key, next))}
                          box={field.type === 'textarea' ? { ...common, rows: 3 } : common}
                        />
                      </div>
                    )
                  })}
                  {block && place !== undefined && mediaAssets && mediaAssets.length > 0 ? (
                    <div
                      data-mob-guard={factual ? 'true' : undefined}
                      data-factual-photo-slot={factual ? 'true' : 'false'}
                      className="space-y-2.5 rounded-[var(--radius-card)] border border-line bg-canvas p-3"
                    >
                      <div className="space-y-0.5">
                        <h3 className="text-sm font-semibold text-ink">{factual ? mobGuardCopy.title : t('mobilePictureTitle')}</h3>
                        {factual ? <p className="text-xs text-ink-muted">{mobGuardCopy.description}</p> : null}
                      </div>
                      {places.length > 1 ? (
                        <fieldset className="grid grid-cols-3 gap-2">
                          <legend className="mb-1 text-xs font-medium text-ink">{t('mobilePictureChoose')}</legend>
                          {places.map((path, n) => {
                            const picture = pictureAt(block.props, path)
                            const src = mediaAssets.find((a) => a.assetId === picture?.assetId)?.thumbnailUrl ?? examplePictureSrc(picture?.assetId ?? '')
                            return (
                              <button
                                key={path}
                                type="button"
                                data-picture-path={path}
                                aria-pressed={path === place}
                                onClick={() => {
                                  setChosenPlaces((prev) => ({ ...prev, [row.id]: path }))
                                  clearGuardError(row.id)
                                }}
                                className="ui-interactive flex min-h-11 min-w-11 flex-col items-center gap-1 rounded-[var(--radius-control)] border border-line bg-surface p-1 text-xs hover:bg-surface-hover aria-pressed:border-brand aria-pressed:ring-2 aria-pressed:ring-brand"
                              >
                                {src ? (
                                  // biome-ignore lint/performance/noImgElement: a signed-in, per-tenant file or a bundled starter picture
                                  <img src={src} alt={picture?.alt ?? ''} loading="lazy" className="aspect-[4/3] w-full rounded-[4px] object-cover" />
                                ) : null}
                                <span>{t('mobilePictureN', { n: n + 1 })}</span>
                              </button>
                            )
                          })}
                        </fieldset>
                      ) : null}
                      {unapproved ? (
                        <p role="status" data-photo-not-public="true" className="rounded-[var(--radius-control)] bg-warn-soft px-3 py-2 text-xs text-ink">
                          {unapproved.cannotUse ? (
                            NOT_APPROVED_COPY[locale][unapproved.cannotUse]
                          ) : (
                            <>
                              {NOT_APPROVED_COPY[locale].detail}{' '}
                              {unapproved.canApprove === false ? (
                                NOT_APPROVED_COPY[locale].ask
                              ) : (
                                <a
                                  href={`/assets/photo/${unapproved.assetId.replaceAll('-', '')}`}
                                  className="inline-flex min-h-11 items-center font-medium text-brand underline"
                                >
                                  {NOT_APPROVED_COPY[locale].approve}
                                </a>
                              )}
                            </>
                          )}
                        </p>
                      ) : null}
                      <div className="space-y-2" data-picture-path={places.length === 1 ? place : undefined}>
                        {mediaAssets.map((asset) => {
                          const decision = evaluateFactualPhotoSelection({ factualPhotoSlot: factual, asset, locale, surface: 'mobile' })
                          const blocked = !decision.allowed
                          const notPublic = !blocked && asset.publicReady === false
                          const badge = blocked ? mobGuardCopy.blockedBadge : notPublic ? NOT_APPROVED_COPY[locale].badge : mobGuardCopy.allowedBadge
                          const label = notPublic
                            ? NOT_APPROVED_COPY[locale][asset.cannotUse ? 'cannotLabel' : 'label']
                            : !factual
                              ? null
                              : isAiOrigin(asset.origin)
                                ? mobGuardCopy.blockedLabel
                                : mobGuardCopy.allowedLabel
                          return (
                            <button
                              key={asset.assetId}
                              type="button"
                              data-asset-option={asset.assetId}
                              data-asset-origin={asset.origin}
                              data-asset-blocked={blocked ? 'true' : 'false'}
                              aria-disabled={blocked ? 'true' : undefined}
                              onClick={() => pickPhotoForBlock(row.id, place, factual, asset)}
                              className="ui-interactive flex min-h-11 w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-left text-sm hover:bg-surface-hover"
                            >
                              <span className="min-w-0 flex-1">
                                <span className="block truncate font-medium text-ink">{asset.label || asset.alt || asset.assetId.slice(0, 13)}</span>
                                {label ? <span className="block truncate text-xs text-ink-muted">{label}</span> : null}
                              </span>
                              <span
                                className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${
                                  blocked ? 'bg-danger-soft text-danger' : notPublic ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ink'
                                }`}
                              >
                                {badge}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                      {blockGuardError ? (
                        <p role="alert" aria-live="assertive" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                          {blockGuardError}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
