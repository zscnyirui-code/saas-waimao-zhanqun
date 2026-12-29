'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FixPlaceLink, type PublishNoticeView, publishNoticesOf } from '@/components/publish-notices'
import { type ChannelConfirmState, type EmailDeliveryMode, InquiryChannelSelector } from './inquiry-channel-selector'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { PostPublishDonePanel } from './post-publish-done-panel'
import { PreflightChecklistPanel, type PublishErrorKind } from './preflight-checklist-panel'
import {
  buildPostPublishTodos,
  evaluatePreflightChecklist,
  isValidUuidString,
  type KybStatusCaseView,
  type PanelPhase,
  type PreflightOverallState,
  parseEffectivePreferenceResponse,
  parseInquiryEscalationResponse,
  parseKybStatusResponse,
  parsePublishReleaseOutcome,
  parsePushDevicesResponse,
  parseReleaseQaReportResponse,
  parseSiteDomainsResponse,
  parseSiteInquirySettingsResponse,
  parseSiteReleasesResponse,
  type ReleaseQaReportView,
  type ReleaseRowView,
  type ReleasesSnapshotView,
  type ServerPublishValidationFinding,
  type SiteDomainsSnapshotView,
  type SiteInquirySettingsView,
  saveInquiryChannelChoice,
  selectPreflightCandidateRelease,
} from './preflight-done-model'

export interface OnboardingPreflightDoneWorkbenchProps {
  readonly locale: 'zh-CN' | 'en'
  readonly legalConsentActive: boolean
  readonly pendingAgreements?: string | null
  readonly siteHostname?: string | null
  readonly mailConfigured?: boolean
  readonly buyerFormNote?: string | null
}

interface QaLoadState {
  readonly phase: PanelPhase
  readonly releasesSnapshot: ReleasesSnapshotView | null
  readonly qaReport: ReleaseQaReportView | null
}

interface DomainsLoadState {
  readonly phase: PanelPhase
  readonly snapshot: SiteDomainsSnapshotView | null
}

interface InquirySettingsLoadState {
  readonly phase: PanelPhase
  readonly settings: SiteInquirySettingsView | null
}

interface KybLoadState {
  readonly phase: PanelPhase
  readonly kybCase: KybStatusCaseView | null
}

export function OnboardingPreflightDoneWorkbench({
  locale,
  legalConsentActive,
  pendingAgreements,
  siteHostname,
  mailConfigured,
  buyerFormNote,
}: OnboardingPreflightDoneWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages

  // w9 询盘渠道状态
  const loadedChannelsRef = useRef<readonly string[] | null>(null)
  const [channelPhase, setChannelPhase] = useState<PanelPhase>('loading')
  const [channelsUnsaved, setChannelsUnsaved] = useState(false)
  const [confirmState, setConfirmState] = useState<ChannelConfirmState>('idle')
  const [emailSelected, setEmailSelected] = useState(true)
  const [emailMode, setEmailMode] = useState<EmailDeliveryMode>('instant')
  const [webPushSelected, setWebPushSelected] = useState(false)
  const [activePushDeviceCount, setActivePushDeviceCount] = useState(0)
  const [remindMinutes, setRemindMinutes] = useState(15)
  const [escalateMinutes, setEscalateMinutes] = useState(60)
  const [externalChannelsDisabled, setExternalChannelsDisabled] = useState(false)

  // w10 发布前四柱必检状态
  const [qaState, setQaState] = useState<QaLoadState>({ phase: 'loading', releasesSnapshot: null, qaReport: null })
  const [domainsState, setDomainsState] = useState<DomainsLoadState>({ phase: 'loading', snapshot: null })
  const [inquirySettingsState, setInquirySettingsState] = useState<InquirySettingsLoadState>({
    phase: 'loading',
    settings: null,
  })
  const [serverPublishBlockers, setServerPublishBlockers] = useState<readonly ServerPublishValidationFinding[]>([])
  const [isPublishing, setIsPublishing] = useState(false)
  const [publishError, setPublishError] = useState<PublishErrorKind | null>(null)

  // done / L11 发布回执与待办状态
  const [publishedRelease, setPublishedRelease] = useState<ReleaseRowView | null>(null)
  const [notices, setNotices] = useState<readonly PublishNoticeView[]>([])
  // the languages the next publish would go out without
  const [draftNotices, setDraftNotices] = useState<readonly PublishNoticeView[]>([])
  const [mentions, setMentions] = useState<readonly ServerPublishValidationFinding[]>([])
  const [viewingDonePanel, setViewingDonePanel] = useState(false)
  const [kybState, setKybState] = useState<KybLoadState>({ phase: 'loading', kybCase: null })
  const [isRefreshingTodos, setIsRefreshingTodos] = useState(false)

  const channelAbortRef = useRef<AbortController | null>(null)
  const checklistAbortRef = useRef<AbortController | null>(null)
  const saveChannelAbortRef = useRef<AbortController | null>(null)
  const publishAbortRef = useRef<AbortController | null>(null)
  const todosAbortRef = useRef<AbortController | null>(null)

  const channelSeqRef = useRef(0)
  const checklistSeqRef = useRef(0)
  const todosSeqRef = useRef(0)

  const loadChannels = useCallback(async () => {
    channelAbortRef.current?.abort()
    const controller = new AbortController()
    channelAbortRef.current = controller
    const seq = ++channelSeqRef.current
    setChannelPhase('loading')

    try {
      const [prefRes, pushRes, escRes] = await Promise.all([
        fetch('/api/notifications/preferences/effective?eventType=inquiry.received', {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        }),
        fetch('/api/notifications/push-devices', {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        }),
        fetch('/api/notifications/inquiry-escalation', {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        }),
      ])

      if (controller.signal.aborted || seq !== channelSeqRef.current) return
      if (!prefRes.ok || !pushRes.ok || !escRes.ok) {
        setChannelPhase('error')
        return
      }

      const [prefJson, pushJson, escJson] = await Promise.all([
        prefRes.json().catch(() => null),
        pushRes.json().catch(() => null),
        escRes.json().catch(() => null),
      ])
      if (controller.signal.aborted || seq !== channelSeqRef.current) return

      const pref = parseEffectivePreferenceResponse(prefJson)
      const devices = parsePushDevicesResponse(pushJson)
      const escalation = parseInquiryEscalationResponse(escJson)
      if (!pref || !devices || !escalation) {
        setChannelPhase('error')
        return
      }

      const channels = pref.channels
      loadedChannelsRef.current = channels
      setEmailSelected(channels === null ? true : channels.includes('EMAIL'))
      setEmailMode(pref.digest === true ? 'digest' : 'instant')
      setWebPushSelected(Boolean(channels?.includes('WEB_PUSH')))
      setExternalChannelsDisabled(channels !== null && channels.length === 0)
      setActivePushDeviceCount(devices.filter((d) => d.status === 'ACTIVE').length)
      setRemindMinutes(escalation.remindMinutes)
      setEscalateMinutes(escalation.escalateMinutes)
      setChannelPhase('ready')
    } catch {
      if (!controller.signal.aborted && seq === channelSeqRef.current) {
        setChannelPhase('error')
      }
    }
  }, [])

  const loadChecklist = useCallback(async () => {
    checklistAbortRef.current?.abort()
    const controller = new AbortController()
    checklistAbortRef.current = controller
    const seq = ++checklistSeqRef.current

    setServerPublishBlockers([])
    setPublishError(null)
    setQaState((prev) => ({ ...prev, phase: 'loading' }))
    setDomainsState((prev) => ({ ...prev, phase: 'loading' }))
    setInquirySettingsState((prev) => ({ ...prev, phase: 'loading' }))

    const loadQaTask = (async () => {
      try {
        const relRes = await fetch(`/api/releases?draftChecks=${locale}`, {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        })
        if (controller.signal.aborted || seq !== checklistSeqRef.current) return
        if (!relRes.ok) {
          setQaState({ phase: 'error', releasesSnapshot: null, qaReport: null })
          return
        }
        const releasesPayload = (await relRes.json().catch(() => null)) as { draftFindings?: unknown; draftLeftOut?: unknown } | null
        const parsedReleases = parseSiteReleasesResponse(releasesPayload)
        if (controller.signal.aborted || seq !== checklistSeqRef.current) return
        setDraftNotices(publishNoticesOf(releasesPayload?.draftLeftOut))
        // what would block the next publish, read by the same rules as a refused publish
        const draft = parsePublishReleaseOutcome(422, { ok: false, code: 'validation_failed', findings: releasesPayload?.draftFindings })
        const found = !draft.ok && draft.kind === 'validation_failed' ? draft.findings : []
        const blocking = found.filter((f) => f.severity === 'BLOCKER')
        if (blocking.length > 0) setServerPublishBlockers(blocking)
        // shown with the warnings: they never stop a publish
        setMentions(found.filter((f) => f.severity === 'WARNING'))
        if (!parsedReleases) {
          setQaState({ phase: 'error', releasesSnapshot: null, qaReport: null })
          return
        }

        const candidate = selectPreflightCandidateRelease(parsedReleases)
        if (!candidate) {
          setQaState({ phase: 'ready', releasesSnapshot: parsedReleases, qaReport: null })
          return
        }
        if (!isValidUuidString(candidate.id)) {
          setQaState({ phase: 'error', releasesSnapshot: null, qaReport: null })
          return
        }

        const qaRes = await fetch(`/api/releases/${encodeURIComponent(candidate.id)}/qa-report`, {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        })
        if (controller.signal.aborted || seq !== checklistSeqRef.current) return
        if (!qaRes.ok) {
          setQaState({ phase: 'error', releasesSnapshot: null, qaReport: null })
          return
        }
        const parsedQa = parseReleaseQaReportResponse(await qaRes.json().catch(() => null))
        if (controller.signal.aborted || seq !== checklistSeqRef.current) return
        if (!parsedQa) {
          setQaState({ phase: 'error', releasesSnapshot: null, qaReport: null })
          return
        }

        setQaState({ phase: 'ready', releasesSnapshot: parsedReleases, qaReport: parsedQa.report })
      } catch {
        if (!controller.signal.aborted && seq === checklistSeqRef.current) {
          setQaState({ phase: 'error', releasesSnapshot: null, qaReport: null })
        }
      }
    })()

    const loadDomainsTask = (async () => {
      try {
        const domRes = await fetch('/api/site/domains', {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        })
        if (controller.signal.aborted || seq !== checklistSeqRef.current) return
        if (!domRes.ok) {
          setDomainsState({ phase: 'error', snapshot: null })
          return
        }
        const parsedDomains = parseSiteDomainsResponse(await domRes.json().catch(() => null))
        if (controller.signal.aborted || seq !== checklistSeqRef.current) return
        if (!parsedDomains) {
          setDomainsState({ phase: 'error', snapshot: null })
          return
        }
        setDomainsState({ phase: 'ready', snapshot: parsedDomains })
      } catch {
        if (!controller.signal.aborted && seq === checklistSeqRef.current) {
          setDomainsState({ phase: 'error', snapshot: null })
        }
      }
    })()

    const loadInquirySettingsTask = (async () => {
      try {
        const inqRes = await fetch('/api/merchant/site/inquiry-settings', {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        })
        if (controller.signal.aborted || seq !== checklistSeqRef.current) return
        if (!inqRes.ok) {
          setInquirySettingsState({ phase: 'error', settings: null })
          return
        }
        const parsedInq = parseSiteInquirySettingsResponse(await inqRes.json().catch(() => null))
        if (controller.signal.aborted || seq !== checklistSeqRef.current) return
        if (!parsedInq) {
          setInquirySettingsState({ phase: 'error', settings: null })
          return
        }
        setInquirySettingsState({ phase: 'ready', settings: parsedInq })
      } catch {
        if (!controller.signal.aborted && seq === checklistSeqRef.current) {
          setInquirySettingsState({ phase: 'error', settings: null })
        }
      }
    })()

    await Promise.allSettled([loadQaTask, loadDomainsTask, loadInquirySettingsTask])
  }, [locale])

  const loadPostPublishTodos = useCallback(async (refreshDomainsAndEscalation = false) => {
    todosAbortRef.current?.abort()
    const controller = new AbortController()
    todosAbortRef.current = controller
    const seq = ++todosSeqRef.current
    if (refreshDomainsAndEscalation) {
      setIsRefreshingTodos(true)
    }

    try {
      const kybFetch = fetch('/api/merchant/kyb/status', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      })

      const domainsFetch = refreshDomainsAndEscalation
        ? fetch('/api/site/domains', {
            method: 'GET',
            mode: 'same-origin',
            cache: 'no-store',
            signal: controller.signal,
          })
        : null

      const [kybOutcome, domOutcome] = await Promise.allSettled([kybFetch, domainsFetch ?? Promise.resolve(null)])
      if (controller.signal.aborted || seq !== todosSeqRef.current) return

      if (kybOutcome.status === 'fulfilled' && kybOutcome.value.ok) {
        const parsedKyb = parseKybStatusResponse(await kybOutcome.value.json().catch(() => null))
        if (!controller.signal.aborted && seq === todosSeqRef.current) {
          setKybState(parsedKyb ? { phase: 'ready', kybCase: parsedKyb.case } : { phase: 'error', kybCase: null })
        }
      } else {
        setKybState({ phase: 'error', kybCase: null })
      }

      if (refreshDomainsAndEscalation && domOutcome.status === 'fulfilled' && domOutcome.value) {
        if (domOutcome.value.ok) {
          const parsedDom = parseSiteDomainsResponse(await domOutcome.value.json().catch(() => null))
          if (!controller.signal.aborted && seq === todosSeqRef.current && parsedDom) {
            setDomainsState({ phase: 'ready', snapshot: parsedDom })
          }
        } else {
          setDomainsState({ phase: 'error', snapshot: null })
        }
      }
    } finally {
      if (!controller.signal.aborted && seq === todosSeqRef.current) {
        setIsRefreshingTodos(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadChannels()
    void loadChecklist()
    return () => {
      channelAbortRef.current?.abort()
      checklistAbortRef.current?.abort()
      saveChannelAbortRef.current?.abort()
      publishAbortRef.current?.abort()
      todosAbortRef.current?.abort()
    }
  }, [loadChannels, loadChecklist])

  const handleConfirmChannels = useCallback(async () => {
    saveChannelAbortRef.current?.abort()
    const controller = new AbortController()
    saveChannelAbortRef.current = controller
    setConfirmState('saving')

    try {
      const { channelsSaved, timersSaved } = await saveInquiryChannelChoice(
        { loadedChannels: loadedChannelsRef.current, emailSelected, emailMode, webPushSelected, remindMinutes, escalateMinutes },
        controller.signal,
      )
      if (controller.signal.aborted) return
      setChannelsUnsaved(!channelsSaved)
      setConfirmState(timersSaved ? 'confirmed' : 'unconfirmed')
      if (channelsSaved) setExternalChannelsDisabled(!emailSelected && !webPushSelected)
    } catch {
      if (!controller.signal.aborted) {
        setConfirmState('unconfirmed')
      }
    }
  }, [emailMode, emailSelected, escalateMinutes, remindMinutes, webPushSelected])

  const checklistEvaluation = useMemo(
    () =>
      evaluatePreflightChecklist({
        qaPhase: qaState.phase,
        releasesSnapshot: qaState.releasesSnapshot,
        qaReport: qaState.qaReport,
        serverPublishBlockers,
        mentions,
        legalConsentActive,
        pendingAgreements,
        domainsPhase: domainsState.phase,
        domainsSnapshot: domainsState.snapshot,
        inquirySettingsPhase: inquirySettingsState.phase,
        inquirySettings: inquirySettingsState.settings,
        externalChannelsDisabled,
        buyerFormNote,
        fallbackMessages: {
          missingReleaseCandidate: copy.checklist.pillars.qa_report.noReleaseDetail,
          missingQaReport: copy.checklist.pillars.qa_report.blockedDetail,
          qaBlockedSummary: copy.checklist.pillars.qa_report.blockedDetail,
          legalPending: copy.checklist.pillars.legal_agreement.blockedDetail,
          domainUnprovisioned: copy.checklist.pillars.domain.blockedDetail,
          domainFailedPrefix: copy.checklist.pillars.domain.blockedDetail,
          contactUnconfigured: copy.checklist.pillars.contact_info.blockedDetail,
        },
      }),
    [
      copy,
      domainsState.phase,
      domainsState.snapshot,
      externalChannelsDisabled,
      inquirySettingsState.phase,
      inquirySettingsState.settings,
      legalConsentActive,
      pendingAgreements,
      qaState.phase,
      qaState.qaReport,
      qaState.releasesSnapshot,
      serverPublishBlockers,
      mentions,
      buyerFormNote,
    ],
  )

  const handlePublish = useCallback(async () => {
    if (!checklistEvaluation.canPublish || isPublishing) return
    publishAbortRef.current?.abort()
    const controller = new AbortController()
    publishAbortRef.current = controller
    setIsPublishing(true)
    setPublishError(null)

    try {
      const res = await fetch('/api/releases', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ locale }),
        signal: controller.signal,
      })
      if (controller.signal.aborted) return

      const payload = await res.json().catch(() => null)
      if (controller.signal.aborted) return

      const outcome = parsePublishReleaseOutcome(res.status, payload)
      if (outcome.ok) {
        setNotices(publishNoticesOf((payload as { notices?: unknown }).notices))
        setPublishedRelease(outcome.release)
        setViewingDonePanel(true)
        setServerPublishBlockers([])
        setPublishError(null)
        await loadPostPublishTodos(false)
        return
      }

      if (outcome.kind === 'validation_failed') {
        setServerPublishBlockers(
          outcome.findings.length > 0
            ? outcome.findings
            : [
                {
                  severity: 'BLOCKER',
                  code: 'QA_VALIDATION_FAILED',
                  message: copy.checklist.pillars.qa_report.blockedDetail,
                  fixHref: '/facts',
                },
              ],
        )
        setPublishError('validation_failed')
        return
      }

      setPublishError(outcome.kind)
    } catch {
      if (!controller.signal.aborted) {
        setPublishError('server_failed')
      }
    } finally {
      if (!controller.signal.aborted) {
        setIsPublishing(false)
      }
    }
  }, [checklistEvaluation.canPublish, copy.checklist.pillars.qa_report.blockedDetail, isPublishing, loadPostPublishTodos, locale])

  const postPublishTodos = useMemo(
    () =>
      buildPostPublishTodos({
        domainsPhase: domainsState.phase,
        hasActiveCustomDomain: Boolean(checklistEvaluation.activeCustomDomainHostname),
        kybPhase: kybState.phase,
        kybCase: kybState.kybCase,
        escalationPhase: channelPhase,
        channelsConfirmed: confirmState === 'confirmed' || channelPhase === 'ready',
        webPushSelected,
        activePushDeviceCount,
        qaPhase: qaState.phase,
        publishedWarningCount: publishedRelease?.warningCount ?? checklistEvaluation.warnings.length,
      }),
    [
      activePushDeviceCount,
      channelPhase,
      checklistEvaluation.activeCustomDomainHostname,
      checklistEvaluation.warnings.length,
      confirmState,
      domainsState.phase,
      kybState.kybCase,
      kybState.phase,
      publishedRelease?.warningCount,
      qaState.phase,
      webPushSelected,
    ],
  )

  const effectiveState: PreflightOverallState = publishedRelease !== null && viewingDonePanel ? 'done' : checklistEvaluation.overallState

  const isRechecking = qaState.phase === 'loading' || domainsState.phase === 'loading' || inquirySettingsState.phase === 'loading'

  return (
    <div data-onboarding-preflight-root data-preflight-state={effectiveState} className="mt-5 max-w-6xl space-y-6">
      {publishedRelease !== null && viewingDonePanel ? (
        <>
          {notices.map((notice) => (
            <p
              key={notice.text}
              role="alert"
              className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2 text-sm text-warn [overflow-wrap:anywhere]"
            >
              {notice.text}
              {notice.href ? <FixPlaceLink href={notice.href} locale={locale} /> : null}
            </p>
          ))}
          <PostPublishDonePanel
            copy={copy}
            release={publishedRelease}
            liveHostname={checklistEvaluation.activeCustomDomainHostname ?? siteHostname ?? null}
            todos={postPublishTodos}
            isRefreshingTodos={isRefreshingTodos}
            onRefreshTodos={() => {
              void loadPostPublishTodos(true)
            }}
            onBackToChecklist={() => setViewingDonePanel(false)}
          />
        </>
      ) : (
        <>
          {draftNotices.map((notice) => (
            <p
              key={notice.text}
              role="alert"
              data-preflight-left-out=""
              className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2 text-sm text-warn [overflow-wrap:anywhere]"
            >
              {notice.text}
              {notice.href ? <FixPlaceLink href={notice.href} locale={locale} /> : null}
            </p>
          ))}
          <InquiryChannelSelector
            copy={copy}
            mailConfigured={mailConfigured}
            phase={channelPhase}
            confirmState={confirmState}
            channelsUnsaved={channelsUnsaved}
            emailSelected={emailSelected}
            emailMode={emailMode}
            webPushSelected={webPushSelected}
            activePushDeviceCount={activePushDeviceCount}
            remindMinutes={remindMinutes}
            escalateMinutes={escalateMinutes}
            onToggleEmail={(next) => {
              setEmailSelected(next)
              if (confirmState === 'confirmed') setConfirmState('idle')
            }}
            onChangeEmailMode={(mode) => {
              setEmailMode(mode)
              if (confirmState === 'confirmed') setConfirmState('idle')
            }}
            onToggleWebPush={(next) => {
              setWebPushSelected(next)
              if (confirmState === 'confirmed') setConfirmState('idle')
            }}
            onChangeRemindMinutes={(minutes) => {
              setRemindMinutes(minutes)
              if (confirmState === 'confirmed') setConfirmState('idle')
            }}
            onChangeEscalateMinutes={(minutes) => {
              setEscalateMinutes(minutes)
              if (confirmState === 'confirmed') setConfirmState('idle')
            }}
            onConfirm={handleConfirmChannels}
            onRetryLoad={() => {
              void loadChannels()
            }}
          />

          <PreflightChecklistPanel
            copy={copy}
            evaluation={checklistEvaluation}
            isRechecking={isRechecking}
            isPublishing={isPublishing}
            publishError={publishError}
            onRecheck={() => {
              void loadChecklist()
            }}
            onPublish={() => {
              void handlePublish()
            }}
          />
        </>
      )}
    </div>
  )
}
