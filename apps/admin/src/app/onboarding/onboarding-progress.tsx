'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

// Persisted checkpoints (0120) are not indices into the six local wizard screens.
const checkpoint = z.enum([
  'INDUSTRY',
  'MARKETS',
  'MATERIALS',
  'LAYOUT_PARSE',
  'ESTIMATE_TOPUP',
  'FACTS',
  'STYLE',
  'PREVIEW',
  'NOTIFICATIONS',
  'PUBLISH',
  'FOLLOW_UP',
])
const receipt = z.strictObject({
  session: z.strictObject({
    id: z.guid(),
    status: z.enum(['IN_PROGRESS', 'COMPLETED']),
    currentStep: checkpoint,
    completedSteps: z.array(checkpoint),
  }),
})
type View =
  | { phase: 'idle' | 'loading' }
  | { phase: 'error'; reason: 'login' | 'forbidden' | 'invalid' | 'unknown' }
  | { phase: 'ready'; complete: boolean; step: z.infer<typeof checkpoint> }

export function OnboardingProgress({ locale }: { locale: 'en' | 'zh-CN' }) {
  const t = (locale === 'en' ? en : zhCN).l09.resume
  const helpId = useId()
  const pending = useRef<AbortController | null>(null)
  const [view, setView] = useState<View>({ phase: 'idle' })

  useEffect(() => () => pending.current?.abort(), [])

  async function startOrResume() {
    if (pending.current) return
    const controller = new AbortController()
    const { signal } = controller
    pending.current = controller
    setView({ phase: 'loading' })
    const timer = setTimeout(() => {
      controller.abort()
      pending.current = null
      setView({ phase: 'error', reason: 'unknown' })
    }, 15000)
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    try {
      const response = await fetch('/api/onboarding/session', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal,
      })
      if (signal.aborted) return
      if (response.status === 200) {
        const { currentStep, status } = receipt.parse(await response.json()).session
        if (!signal.aborted) setView({ phase: 'ready', complete: status === 'COMPLETED', step: currentStep })
      } else {
        const reason = response.status === 401 ? 'login' : response.status === 403 ? 'forbidden' : response.status === 400 ? 'invalid' : 'unknown'
        setView({ phase: 'error', reason })
      }
    } catch {
      if (!signal.aborted) setView({ phase: 'error', reason: 'unknown' })
    } finally {
      clearTimeout(timer)
      if (pending.current === controller) pending.current = null
    }
  }

  return (
    <div className="space-y-2 rounded-[var(--radius-control)] bg-canvas p-3 text-sm text-ink">
      <p id={helpId} className="text-ink-muted">
        {t.help}
      </p>
      <Button
        type="button"
        variant="outline"
        className="min-h-11 max-w-full scroll-my-24 whitespace-normal"
        aria-describedby={helpId}
        aria-disabled={view.phase === 'loading' || undefined}
        aria-busy={view.phase === 'loading'}
        onClick={startOrResume}
      >
        {t.action}
      </Button>
      {view.phase === 'loading' && <p role="status">{t.loading}</p>}
      {view.phase === 'ready' && (
        <p role="status">
          <strong>{view.complete ? t.complete : t.ongoing}</strong> · {t.checkpoint} {t.steps[view.step]}
        </p>
      )}
      {view.phase === 'error' && (
        <p role="alert" className="text-danger">
          {view.reason === 'login' ? (
            <a className="inline-flex min-h-11 items-center text-brand underline" href="/login">
              {t.login}
            </a>
          ) : (
            t[view.reason]
          )}
        </p>
      )}
    </div>
  )
}
