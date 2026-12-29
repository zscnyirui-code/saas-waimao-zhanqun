'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ImportSourcesPanel } from './import-sources-panel'
import { LanguageChoicePanel, type SavedSiteLanguages } from './language-choice-panel'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { ResumeCheckpointCard } from './resume-checkpoint-card'
import {
  type ImportSourceQueueItem,
  type OnboardingResumeSessionView,
  parseImportSourcesListResponse,
  parseOnboardingSessionResponse,
  type ResumeErrorReason,
  type ResumePanelPhase,
} from './resume-import-model'

export interface OnboardingResumeImportWorkbenchProps {
  readonly locale: 'zh-CN' | 'en'
  readonly savedLanguages?: SavedSiteLanguages | null
}

export function OnboardingResumeImportWorkbench({ locale, savedLanguages = null }: OnboardingResumeImportWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const router = useRouter()

  const [resumePhase, setResumePhase] = useState<ResumePanelPhase>('loading')
  const [resumeSession, setResumeSession] = useState<OnboardingResumeSessionView | null>(null)
  const [resumeErrorReason, setResumeErrorReason] = useState<ResumeErrorReason | null>(null)
  const [localJumpAnnouncement, setLocalJumpAnnouncement] = useState<string | null>(null)

  const [queueItems, setQueueItems] = useState<readonly ImportSourceQueueItem[]>([])
  const [loadingQueue, setLoadingQueue] = useState(true)
  const [loadQueueError, setLoadQueueError] = useState(false)
  const [endpointUnwired, setEndpointUnwired] = useState(false)

  const sessionAbortRef = useRef<AbortController | null>(null)
  const sourcesAbortRef = useRef<AbortController | null>(null)
  const sessionSeqRef = useRef(0)
  const sourcesSeqRef = useRef(0)
  const sourcesHeadingRef = useRef<HTMLHeadingElement>(null)

  const loadResumeSession = useCallback(async () => {
    sessionAbortRef.current?.abort()
    const controller = new AbortController()
    sessionAbortRef.current = controller
    const seq = ++sessionSeqRef.current

    setResumePhase('loading')
    setResumeErrorReason(null)
    setLocalJumpAnnouncement(null)

    try {
      // 严格对齐 /api/onboarding/session：空请求体 POST，不传查询串与正文
      const res = await fetch('/api/onboarding/session', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      })
      if (controller.signal.aborted || seq !== sessionSeqRef.current) return

      if (res.status === 401) {
        setResumeSession(null)
        setResumeErrorReason('login')
        setResumePhase('error')
        return
      }
      if (res.status === 403) {
        setResumeSession(null)
        setResumeErrorReason('forbidden')
        setResumePhase('error')
        return
      }
      if (!res.ok) {
        setResumeSession(null)
        setResumeErrorReason('failed')
        setResumePhase('error')
        return
      }

      const parsed = parseOnboardingSessionResponse(await res.json().catch(() => null))
      if (controller.signal.aborted || seq !== sessionSeqRef.current) return
      if (!parsed) {
        setResumeSession(null)
        setResumeErrorReason('failed')
        setResumePhase('error')
        return
      }

      setResumeSession(parsed)
      setResumePhase('ready')
    } catch {
      if (!controller.signal.aborted && seq === sessionSeqRef.current) {
        setResumeSession(null)
        setResumeErrorReason('failed')
        setResumePhase('error')
      }
    }
  }, [])

  const loadImportSources = useCallback(async () => {
    sourcesAbortRef.current?.abort()
    const controller = new AbortController()
    sourcesAbortRef.current = controller
    const seq = ++sourcesSeqRef.current

    setLoadingQueue(true)
    setLoadQueueError(false)

    try {
      const res = await fetch('/api/onboarding/sources', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      })
      if (controller.signal.aborted || seq !== sourcesSeqRef.current) return

      if (res.status === 404 || res.status === 501) {
        setEndpointUnwired(true)
        setLoadingQueue(false)
        return
      }
      if (!res.ok) {
        setLoadQueueError(true)
        setLoadingQueue(false)
        return
      }

      const parsed = parseImportSourcesListResponse(await res.json().catch(() => null))
      if (controller.signal.aborted || seq !== sourcesSeqRef.current) return
      if (!parsed) {
        setLoadQueueError(true)
        setLoadingQueue(false)
        return
      }

      setEndpointUnwired(false)
      setQueueItems(parsed)
      setLoadingQueue(false)
    } catch {
      if (!controller.signal.aborted && seq === sourcesSeqRef.current) {
        setLoadQueueError(true)
        setLoadingQueue(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadResumeSession()
    void loadImportSources()
    return () => {
      sessionAbortRef.current?.abort()
      sourcesAbortRef.current?.abort()
    }
  }, [loadResumeSession, loadImportSources])

  function handleJumpToSavedStep(session: OnboardingResumeSessionView) {
    if (session.isCurrentRouteTarget) {
      sourcesHeadingRef.current?.focus()
      setLocalJumpAnnouncement(copy.resume.alreadyHereNotice)
      return
    }
    router.push(session.resumeTargetHref)
  }

  function handleAppendQueueItem(item: ImportSourceQueueItem, markEndpointUnwired: boolean) {
    if (markEndpointUnwired) {
      setEndpointUnwired(true)
    }
    setQueueItems((prev) => [...prev, item])
  }

  function handleUpdateQueueItem(displayRef: string, updater: (prev: ImportSourceQueueItem) => ImportSourceQueueItem) {
    setQueueItems((prev) => prev.map((item) => (item.displayRef === displayRef ? updater(item) : item)))
  }

  return (
    <div data-onboarding-resume-import="" className="mt-5 max-w-6xl min-w-0 space-y-5">
      <ResumeCheckpointCard
        copy={copy}
        phase={resumePhase}
        session={resumeSession}
        errorReason={resumeErrorReason}
        localJumpAnnouncement={localJumpAnnouncement}
        onRefresh={() => void loadResumeSession()}
        onJumpToSavedStep={handleJumpToSavedStep}
      />

      <ImportSourcesPanel
        locale={locale}
        copy={copy}
        headingRef={sourcesHeadingRef}
        queueItems={queueItems}
        loadingQueue={loadingQueue}
        loadQueueError={loadQueueError}
        endpointUnwired={endpointUnwired}
        onReloadQueue={() => void loadImportSources()}
        onAppendItem={handleAppendQueueItem}
        onUpdateItem={handleUpdateQueueItem}
      />

      <LanguageChoicePanel copy={copy} saved={savedLanguages} />

      <footer className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <Button asChild variant="outline" className="ui-press-outline min-h-11">
          <Link href="/onboarding">{copy.nav.backToWizard}</Link>
        </Button>
        <Button asChild variant="default" className="ui-press-primary min-h-11">
          <Link href="/onboarding/fact-review">{copy.nav.continueToFactReview}</Link>
        </Button>
      </footer>
    </div>
  )
}
