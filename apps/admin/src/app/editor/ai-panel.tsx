'use client'
// AI 一句话修改面板（C3-14）：提议与审查在服务端；这里只显示摘要与变化的区块，应用 / 撤销 / 放弃由人决定。
import type { Data } from '@puckeditor/core'
import { useTranslations } from 'next-intl'
import { useRef, useState } from 'react'
import { type AiProposeResult, aiProposeAction } from './actions'
import type { EditorLocale } from './demo-page'

const BTN =
  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium hover:bg-surface-hover disabled:opacity-40'
const BTN_PRIMARY =
  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-40'

type Note = { kind: 'ok' | 'info'; text: string } | null

export function AiPanel({ data, locale, onReplace }: { data: Data; locale: EditorLocale; onReplace: (next: Data) => void }) {
  const t = useTranslations('editor')
  const [instruction, setInstruction] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<AiProposeResult | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [undoData, setUndoData] = useState<Data | null>(null)
  const [note, setNote] = useState<Note>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const focusInput = (): void => {
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (busy || instruction.trim() === '') return
    setBusy(true)
    setNote(null)
    setFailure(null)
    setResult(null)
    const r = await aiProposeAction(data, instruction, locale).catch((err: unknown) => {
      setFailure(String(err))
      return null
    })
    setBusy(false)
    if (r) setResult(r)
  }

  const proposal = result?.ok ? result : null
  const hasChange = proposal ? proposal.changed.length + proposal.removed.length > 0 || proposal.rootChanged : false
  return (
    <section aria-labelledby="ai-edit-title" className="mt-3 rounded-[var(--radius-card)] border border-line bg-surface p-3">
      <h2 id="ai-edit-title" className="flex items-center gap-2 text-sm font-semibold">
        {t('aiTitle')}
        <span className="rounded-[var(--radius-control)] border border-line px-2 py-0.5 text-xs font-medium text-ink-muted">{t('aiSandboxTag')}</span>
      </h2>
      <p className="mt-1 text-sm text-ink-muted">{t('aiSandboxNote')}</p>
      <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(e) => void submit(e)}>
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
          <label htmlFor="ai-instruction" className="text-sm font-medium">
            {t('aiLabel')}
          </label>
          <input
            id="ai-instruction"
            ref={inputRef}
            type="text"
            maxLength={500}
            autoComplete="off"
            className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm"
            placeholder={t('aiPlaceholder')}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
          />
        </div>
        <button type="submit" className={BTN_PRIMARY} disabled={busy || instruction.trim() === ''}>
          {t('aiSubmit')}
        </button>
        {undoData ? (
          <button
            type="button"
            className={BTN}
            onClick={() => {
              onReplace(undoData)
              setUndoData(null)
              setNote({ kind: 'info', text: t('aiUndone') })
              focusInput()
            }}
          >
            {t('aiUndo')}
          </button>
        ) : null}
      </form>
      {busy ? <p className="mt-2 text-sm font-medium text-info">{t('aiBusy')}</p> : null}
      {failure ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {t('aiFailed', { message: failure })}
        </p>
      ) : null}
      {result && !result.ok ? (
        <div role="alert" className="mt-2 text-sm">
          <p className="font-medium text-danger">{t('aiRejected')}</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {result.issues.map((i) => (
              <li key={i}>{i}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <p role="status" className="mt-2 text-sm font-medium empty:hidden">
        {proposal ? t('aiSummary', { summary: proposal.summary }) : (note?.text ?? '')}
      </p>
      {proposal ? (
        <div className="mt-2 rounded-[var(--radius-control)] border border-line p-3 text-sm">
          {proposal.changed.length > 0 ? (
            <>
              <p className="mt-2">{t('aiChangedBlocks', { count: proposal.changed.length })}</p>
              <ul className="mt-1 list-disc pl-5">
                {proposal.changed.map((c) => (
                  <li key={c.id}>
                    {c.label} <span className="font-mono text-xs text-ink-muted">{c.id}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {proposal.removed.length > 0 ? (
            <>
              <p className="mt-2">{t('aiRemovedBlocks', { count: proposal.removed.length })}</p>
              <ul className="mt-1 list-disc pl-5">
                {proposal.removed.map((c) => (
                  <li key={c.id}>
                    {c.label} <span className="font-mono text-xs text-ink-muted">{c.id}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {proposal.rootChanged ? <p className="mt-2">{t('aiRootChanged')}</p> : null}
          {!hasChange ? <p className="mt-2 text-ink-muted">{t('aiNoChange')}</p> : null}
          {hasChange ? <p className="mt-2 text-ink-muted">{t('aiUndoHint')}</p> : null}
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className={BTN_PRIMARY}
              disabled={!hasChange}
              onClick={() => {
                setUndoData(structuredClone(data))
                onReplace(proposal.data)
                setResult(null)
                setNote({ kind: 'ok', text: t('aiApplied') })
                focusInput()
              }}
            >
              {t('aiApply')}
            </button>
            <button
              type="button"
              className={BTN}
              onClick={() => {
                setResult(null)
                focusInput()
              }}
            >
              {t('aiDiscard')}
            </button>
          </div>
        </div>
      ) : null}
    </section>
  )
}
