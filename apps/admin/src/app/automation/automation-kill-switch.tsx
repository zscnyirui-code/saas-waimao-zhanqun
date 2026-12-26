'use client'

// UI-DX-22 / ADM-AUTOMATION-KILL-SWITCH-UI：全局自动化一键停止开关（FRZ09 GALL / GKEEP / GALLOFF）。
// 基于原生 <dialog> + showModal() 实现二次确认与精准焦点归位，诚实标注后端暂停接口待接入。
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import en from './messages/kill-switch.en.json'
import zhCN from './messages/kill-switch.zh-CN.json'

type KillSwitchState = 'IDLE' | 'GKEEP' | 'GALLOFF'

const SCOPE_KEYS = ['social', 'inquiry', 'chat', 'weeklyReport'] as const

/** The fields of GET/PUT /api/automation/pause this card reads */
interface PauseSnapshot {
  readonly paused?: boolean
  readonly canManage?: boolean
  readonly platformPaused?: boolean
  readonly switches?: readonly { readonly pausedBy: string; readonly reason: string | null }[]
}

export interface AutomationKillSwitchCardProps {
  readonly locale: string
  readonly defaultOpenConfirm?: boolean
  readonly onPausedChange?: (paused: boolean) => void
  /** Read and write the workspace's stored stop switch; without it the card is a local preview. */
  readonly live?: boolean
}

export function AutomationKillSwitchCard({ locale, defaultOpenConfirm = false, onPausedChange, live = false }: AutomationKillSwitchCardProps) {
  const c = locale === 'en' ? en : zhCN
  const [state, setState] = useState<KillSwitchState>('IDLE')
  const [confirmOpen, setConfirmOpen] = useState(defaultOpenConfirm)
  const [phrase, setPhrase] = useState('')
  const [statusMessage, setStatusMessage] = useState<string | null>(null)

  const headingId = useId()
  const dialogTitleId = useId()
  const dialogDescId = useId()
  const phraseId = useId()
  const phraseHintId = useId()

  const dialogRef = useRef<HTMLDialogElement>(null)
  const phraseInputRef = useRef<HTMLInputElement>(null)
  const invokerRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Live only: who may change the switch, and whether the platform holds it paused.
  const [canManage, setCanManage] = useState(true)
  const [platform, setPlatform] = useState<{ readonly reason: string | null } | null>(null)
  const changedRef = useRef(onPausedChange)
  changedRef.current = onPausedChange

  const isPaused = state === 'GALLOFF'
  const offersAction = canManage && !(isPaused && platform)
  const phraseMatched = phrase.trim() === c.phraseRequired || phrase.trim().toUpperCase() === 'PAUSE'

  useEffect(() => {
    const dlg = dialogRef.current
    if (!dlg) return

    if (confirmOpen && !wasOpenRef.current) {
      invokerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      wasOpenRef.current = true
      if (!dlg.open) {
        if (typeof dlg.showModal === 'function') {
          try {
            dlg.showModal()
          } catch {
            dlg.setAttribute('open', '')
          }
        } else {
          dlg.setAttribute('open', '')
        }
      }
      phraseInputRef.current?.focus()
      return
    }

    if (!confirmOpen && wasOpenRef.current) {
      wasOpenRef.current = false
      if (dlg.open) {
        if (typeof dlg.close === 'function') {
          try {
            dlg.close()
          } catch {
            dlg.removeAttribute('open')
          }
        } else {
          dlg.removeAttribute('open')
        }
      } else {
        dlg.removeAttribute('open')
      }
      const invoker = invokerRef.current
      invokerRef.current = null
      if (invoker?.isConnected) {
        invoker.focus()
      }
    }
  }, [confirmOpen])

  const applySnapshot = useCallback((snapshot: PauseSnapshot) => {
    const paused = snapshot.paused === true
    setState(paused ? 'GALLOFF' : 'IDLE')
    setCanManage(snapshot.canManage !== false)
    setPlatform(snapshot.platformPaused ? { reason: snapshot.switches?.find((s) => s.pausedBy === 'PLATFORM')?.reason ?? null } : null)
    return paused
  }, [])

  useEffect(() => {
    if (!live) return
    void fetch('/api/automation/pause', { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status))
        const paused = applySnapshot(await res.json())
        changedRef.current?.(paused)
      })
      .catch(() => setError(c.live.loadFailed))
  }, [live, c, applySnapshot])

  async function save(paused: boolean) {
    setBusy(true)
    setError(null)
    setStatusMessage(null)
    try {
      const res = await fetch('/api/automation/pause', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paused }),
      })
      if (!res.ok) return setError(res.status === 403 ? c.live.forbidden : c.live.saveFailed)
      const stillPaused = applySnapshot(await res.json())
      setStatusMessage(stillPaused ? null : c.live.resumedNotice)
      onPausedChange?.(stillPaused)
    } catch {
      setError(c.live.saveFailed)
    } finally {
      setBusy(false)
    }
  }

  function handleOpenConfirm() {
    setPhrase('')
    setConfirmOpen(true)
  }

  function handleCancelKeep() {
    setConfirmOpen(false)
    setPhrase('')
    if (state !== 'GALLOFF') {
      setState('GKEEP')
      setStatusMessage(c.keptNotice)
    }
  }

  function handleConfirmPause(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!phraseMatched) {
      phraseInputRef.current?.focus()
      return
    }
    setConfirmOpen(false)
    setPhrase('')
    if (live) return void save(true)
    setState('GALLOFF')
    setStatusMessage(c.pausedHonestNotice)
    onPausedChange?.(true)
  }

  function handleResume() {
    if (live) return void save(false)
    setState('IDLE')
    setStatusMessage(c.resumedNotice)
    onPausedChange?.(false)
  }

  return (
    <section
      aria-labelledby={headingId}
      data-automation-kill-switch=""
      data-kill-switch-state={state}
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={headingId} className="type-h2 text-ink">
              {c.title}
            </h2>
            <span
              data-automation-status={isPaused ? (live ? 'paused' : 'paused_preview') : 'running'}
              className={`type-caption inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 font-medium ${
                isPaused ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ok'
              }`}
            >
              {isPaused ? (live ? c.live.statusPaused : c.statusPausedPreview) : c.statusRunning}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-ink-muted">{live ? c.live.subtitle : c.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!offersAction ? null : isPaused ? (
            <Button type="button" variant="outline" data-kill-switch-action="resume" className="min-h-11" disabled={busy} onClick={handleResume}>
              {c.resumeBtn}
            </Button>
          ) : (
            <Button type="button" variant="danger" data-kill-switch-action="open-confirm" className="min-h-11" disabled={busy} onClick={handleOpenConfirm}>
              {c.openConfirmBtn}
            </Button>
          )}
        </div>
      </div>

      {error ? (
        <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger">
          {error}
        </p>
      ) : null}

      {isPaused ? (
        <div role="status" className="space-y-1.5 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-4 py-3 text-xs text-warn">
          <p className="font-semibold">{live ? c.live.pausedTitle : c.pausedTitle}</p>
          <p className="leading-relaxed text-ink">
            {!live ? c.pausedHonestNotice : platform ? c.live.platformNotice : canManage ? c.live.pausedNotice : c.live.pausedNoticeViewer}
          </p>
          {platform?.reason ? (
            <p className="leading-relaxed break-words text-ink">
              {c.live.platformReason}
              {platform.reason}
            </p>
          ) : null}
        </div>
      ) : statusMessage ? (
        <p role="status" className="rounded-[var(--radius-control)] border border-info/30 bg-info-soft px-3.5 py-2.5 text-xs text-info">
          {statusMessage}
        </p>
      ) : null}

      {!canManage && !(isPaused && platform) ? <p className="text-xs leading-relaxed text-ink-muted">{c.live.roleNotice}</p> : null}

      <dialog
        ref={dialogRef}
        data-kill-switch-dialog=""
        aria-labelledby={dialogTitleId}
        aria-describedby={dialogDescId}
        onCancel={(event) => {
          event.preventDefault()
          handleCancelKeep()
        }}
        className="fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full max-w-lg rounded-t-[var(--radius-card)] border border-line bg-surface p-5 text-ink shadow-[var(--shadow-floating)] backdrop:bg-scrim sm:inset-0 sm:m-auto sm:rounded-[var(--radius-card)]"
      >
        <form onSubmit={handleConfirmPause} noValidate className="space-y-4">
          <div className="space-y-1">
            <h3 id={dialogTitleId} className="text-base font-semibold text-ink">
              {c.dialogTitle}
            </h3>
            <p id={dialogDescId} className="text-xs leading-relaxed text-ink-muted">
              {live ? c.live.dialogDesc : c.dialogDesc}
            </p>
          </div>

          <ul
            data-kill-switch-scopes=""
            className="list-disc space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas py-3 pr-3 pl-7 text-xs text-ink"
          >
            {live ? <li>{c.live.scope}</li> : SCOPE_KEYS.map((key) => <li key={key}>{c.scopes[key]}</li>)}
          </ul>

          <div className="space-y-1.5">
            <label htmlFor={phraseId} className="block text-sm font-medium text-ink">
              {c.phraseLabel}
            </label>
            <p id={phraseHintId} className="text-xs text-ink-muted">
              {c.phraseHint}
            </p>
            <input
              ref={phraseInputRef}
              id={phraseId}
              type="text"
              autoComplete="off"
              data-kill-switch-phrase=""
              value={phrase}
              placeholder={c.phrasePlaceholder}
              aria-describedby={phraseHintId}
              onChange={(event) => setPhrase(event.target.value)}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-canvas px-3 text-sm text-ink"
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <Button type="button" variant="outline" data-kill-switch-action="cancel-pause" className="min-h-11" onClick={handleCancelKeep}>
              {c.cancelPauseBtn}
            </Button>
            <Button type="submit" variant="danger" data-kill-switch-action="confirm-pause" className="min-h-11" disabled={!phraseMatched}>
              {c.confirmPauseBtn}
            </Button>
          </div>
        </form>
      </dialog>
    </section>
  )
}
