'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ExportFileDownload } from '@/app/settings/privacy-dsar/export-file-download'
import dsarEn from '@/app/settings/privacy-dsar/messages.en.json'
import dsarZh from '@/app/settings/privacy-dsar/messages.zh-CN.json'
import { Icon } from '@/components/icons'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { contactSourceLabel } from '@/lib/inquiry-channel-label'
import { shownPaymentLabel } from '@/lib/payment-label'
import { ContactHandoffDialog } from './contact-handoff-dialog'
import { ContactMerge } from './contact-merge'
import { ContactPrivacyDialog } from './contact-privacy-dialog'
import { ContactRecordForms } from './contact-record-forms'
import {
  buildImportFailuresCsv,
  type ContactGroups,
  CRM_DIRECTORY_ENDPOINTS,
  type DirectoryActorRole,
  formatCountryLabel,
  type NormalizedContactDetail,
  type NormalizedDirectoryContact,
  type NormalizedDirectoryTeamMember,
  type NormalizedHandoffReceipt,
  type NormalizedImportFailuresPage,
  type NormalizedPrivacyReceipt,
  normalizeContactDetailPayload,
  normalizeContactsPagePayload,
  normalizeDirectoryRole,
  normalizeFiledPrivacyRequests,
  normalizeImportFailuresPayload,
  type PrivacyActionKind,
  resolveDirectoryAccess,
  toShortCrmRef,
} from './contacts-directory-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

type DirectoryListStatus = 'loading' | 'ready' | 'unavailable' | 'forbidden' | 'unauthenticated' | 'error'
type FailuresLoadStatus = 'idle' | 'loading' | 'ready' | 'unavailable' | 'error'

interface FilterState {
  readonly company: string
  readonly country: string
  readonly source: string
  readonly handoffFrom: string
  readonly category: string
  readonly level: string
  readonly tag: string
}

const EMPTY_FILTERS: FilterState = {
  company: '',
  country: '',
  source: '',
  handoffFrom: '',
  category: '',
  level: '',
  tag: '',
}

const NO_GROUPS: ContactGroups = { countries: [], categories: [], levels: [], sources: [] }

const KNOWN_COUNTRY_CODES = ['DE', 'NO', 'ES', 'AU', 'US', 'GB', 'VN'] as const
const KNOWN_SOURCE_KEYS = ['trade_show', 'website_rfq', 'referral', 'partner', 'manual_import'] as const

export interface ContactsDirectoryWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly activeTenantId: string
  readonly actorRole?: DirectoryActorRole
  readonly initialImportJobId?: string | null
  /** Company or contact name to filter by on arrival */
  readonly initialCompany?: string
  readonly pageSize?: number
  readonly failurePageSize?: number
  readonly onCsvDownload?: (csvText: string, filename: string) => void
}

export function ContactsDirectoryWorkbench({
  locale,
  activeTenantId,
  actorRole: propActorRole,
  initialImportJobId = null,
  initialCompany = '',
  pageSize = 20,
  failurePageSize = 10,
  onCsvDownload,
}: ContactsDirectoryWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const dsarCopy = locale === 'en' ? dsarEn : dsarZh
  const baseId = useId()

  const [loadedTenantId, setLoadedTenantId] = useState<string>(activeTenantId)
  const [listStatus, setListStatus] = useState<DirectoryListStatus>('loading')
  const [contacts, setContacts] = useState<readonly NormalizedDirectoryContact[]>([])
  const [groups, setGroups] = useState<ContactGroups>(NO_GROUPS)
  const [teamMembers, setTeamMembers] = useState<readonly NormalizedDirectoryTeamMember[]>([])
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [totalPages, setTotalPages] = useState(1)
  const [draftFilters, setDraftFilters] = useState<FilterState>({ ...EMPTY_FILTERS, company: initialCompany })
  const [appliedFilters, setAppliedFilters] = useState<FilterState>({ ...EMPTY_FILTERS, company: initialCompany })
  const [reloadNonce, setReloadNonce] = useState(0)

  const [serverRole, setServerRole] = useState<DirectoryActorRole | null>(null)
  const [serverReadOnly, setServerReadOnly] = useState(false)
  const [forbiddenByApi, setForbiddenByApi] = useState(false)

  const [selectedContactId, setSelectedContactId] = useState<string | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [contactDetail, setContactDetail] = useState<NormalizedContactDetail | null>(null)

  const [privacyDialogState, setPrivacyDialogState] = useState<{
    readonly open: boolean
    readonly action: PrivacyActionKind
    readonly contact: NormalizedDirectoryContact | null
  }>({ open: false, action: 'export', contact: null })
  const [lastPrivacyReceipt, setLastPrivacyReceipt] = useState<NormalizedPrivacyReceipt | null>(null)

  const [handoffTarget, setHandoffTarget] = useState<NormalizedDirectoryContact | null>(null)
  const [lastHandoffReceipt, setLastHandoffReceipt] = useState<NormalizedHandoffReceipt | null>(null)

  const [jobIdInput, setJobIdInput] = useState<string>(initialImportJobId ?? '')
  const [activeJobId, setActiveJobId] = useState<string>(initialImportJobId ?? '')
  const [failurePage, setFailurePage] = useState(1)
  const [failuresStatus, setFailuresStatus] = useState<FailuresLoadStatus>(initialImportJobId ? 'loading' : 'idle')
  const [failuresPage, setFailuresPage] = useState<NormalizedImportFailuresPage | null>(null)

  const prevTenantRef = useRef<string>(activeTenantId)
  const listReqSeqRef = useRef(0)
  const detailReqSeqRef = useRef(0)
  const failuresReqSeqRef = useRef(0)

  // 硬性规则 1：当 activeTenantId 变化时，同步隔离上一租户视图残留并在 Effect 中彻底重置状态后重拉新租户数据
  const isCurrentTenantLoaded = loadedTenantId === activeTenantId
  const visibleContacts = isCurrentTenantLoaded ? contacts : []
  const visibleTeamMembers = isCurrentTenantLoaded ? teamMembers : []
  const visibleGroups = isCurrentTenantLoaded ? groups : NO_GROUPS
  const countryOptions = [...new Set<string>([...KNOWN_COUNTRY_CODES, ...visibleGroups.countries.map((g) => g.value)])]
  // The filter offers the sources actually stored; the preset names only stand in until there are any
  const sourceOptions: readonly string[] = visibleGroups.sources.length ? visibleGroups.sources.map((g) => g.value) : KNOWN_SOURCE_KEYS
  const visibleSelectedId = isCurrentTenantLoaded ? selectedContactId : null
  const visibleDetail = isCurrentTenantLoaded ? contactDetail : null
  const visibleHandoffReceipt = isCurrentTenantLoaded ? lastHandoffReceipt : null
  const visiblePrivacyReceipt = isCurrentTenantLoaded ? lastPrivacyReceipt : null
  const [filedPrivacy, setFiledPrivacy] = useState<{ contactId: string; requests: ReturnType<typeof normalizeFiledPrivacyRequests> } | null>(null)
  const visibleFailuresPage = isCurrentTenantLoaded ? failuresPage : null

  const effectiveRole: DirectoryActorRole = useMemo(() => {
    if (propActorRole === 'viewer' || serverRole === 'viewer') return 'viewer'
    return propActorRole ?? serverRole ?? normalizeDirectoryRole('member')
  }, [propActorRole, serverRole])

  const access = useMemo(
    () => resolveDirectoryAccess(effectiveRole, forbiddenByApi || (isCurrentTenantLoaded && serverReadOnly)),
    [effectiveRole, forbiddenByApi, isCurrentTenantLoaded, serverReadOnly],
  )

  useEffect(() => {
    if (prevTenantRef.current === activeTenantId) return
    prevTenantRef.current = activeTenantId
    listReqSeqRef.current += 1
    detailReqSeqRef.current += 1
    failuresReqSeqRef.current += 1

    setLoadedTenantId(activeTenantId)
    setContacts([])
    setTeamMembers([])
    setPage(1)
    setTotal(0)
    setTotalPages(1)
    setDraftFilters(EMPTY_FILTERS)
    setAppliedFilters(EMPTY_FILTERS)
    setServerRole(null)
    setServerReadOnly(false)
    setForbiddenByApi(false)
    setSelectedContactId(null)
    setContactDetail(null)
    setDetailLoading(false)
    setPrivacyDialogState({ open: false, action: 'export', contact: null })
    setLastPrivacyReceipt(null)
    setHandoffTarget(null)
    setLastHandoffReceipt(null)
    setFailuresPage(null)
    setFailurePage(1)
    setJobIdInput(initialImportJobId ?? '')
    setActiveJobId(initialImportJobId ?? '')
    setFailuresStatus(initialImportJobId ? 'loading' : 'idle')
    setListStatus('loading')
  }, [activeTenantId, initialImportJobId])

  // 拉取当前租户客户名录分页列表
  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadNonce 用于显式手动重试触发重新拉取
  useEffect(() => {
    const controller = new AbortController()
    const seq = ++listReqSeqRef.current
    const targetTenantId = activeTenantId

    const url = CRM_DIRECTORY_ENDPOINTS.listContacts({
      page,
      pageSize,
      company: appliedFilters.company,
      country: appliedFilters.country,
      source: appliedFilters.source,
      handoffFrom: appliedFilters.handoffFrom,
      category: appliedFilters.category,
      level: appliedFilters.level,
      tag: appliedFilters.tag,
    })

    setListStatus('loading')

    void (async () => {
      try {
        const response = await fetch(url, {
          method: 'GET',
          headers: {
            accept: 'application/json',
            'x-tenant-id': targetTenantId,
          },
          cache: 'no-store',
          signal: controller.signal,
        })

        if (controller.signal.aborted || seq !== listReqSeqRef.current) return

        if (response.status === 401) {
          setLoadedTenantId(targetTenantId)
          setContacts([])
          setListStatus('unauthenticated')
          return
        }

        if (response.status === 403) {
          setLoadedTenantId(targetTenantId)
          setContacts([])
          setForbiddenByApi(true)
          setListStatus('forbidden')
          return
        }

        if (response.status === 404 || response.status === 501 || response.status === 503) {
          setLoadedTenantId(targetTenantId)
          setContacts([])
          setListStatus('unavailable')
          return
        }

        if (!response.ok) {
          setLoadedTenantId(targetTenantId)
          setContacts([])
          setListStatus('error')
          return
        }

        const payload: unknown = await response.json()
        if (controller.signal.aborted || seq !== listReqSeqRef.current) return

        const normalized = normalizeContactsPagePayload(payload)
        if (!normalized) {
          setLoadedTenantId(targetTenantId)
          setContacts([])
          setListStatus('error')
          return
        }

        setLoadedTenantId(targetTenantId)
        setContacts(normalized.items)
        setGroups(normalized.groups)
        setTotal(normalized.total)
        setTotalPages(normalized.totalPages)
        if (normalized.actorRole) setServerRole(normalized.actorRole)
        setServerReadOnly(normalized.readOnly)
        if (normalized.teamMembers.length > 0) {
          setTeamMembers(normalized.teamMembers)
        }
        if (normalized.activeImportJobId && !activeJobId) {
          setJobIdInput(normalized.activeImportJobId)
          setActiveJobId(normalized.activeImportJobId)
        }
        setListStatus('ready')
      } catch {
        if (controller.signal.aborted || seq !== listReqSeqRef.current) return
        setLoadedTenantId(targetTenantId)
        setContacts([])
        setListStatus('error')
      }
    })()

    return () => {
      controller.abort()
    }
  }, [activeTenantId, page, pageSize, appliedFilters, reloadNonce])

  const selectedContact = useMemo(
    () => (visibleSelectedId ? (visibleContacts.find((c) => c.id === visibleSelectedId) ?? null) : null),
    [visibleContacts, visibleSelectedId],
  )

  const openContactDetail = useCallback(
    (contact: NormalizedDirectoryContact) => {
      setSelectedContactId(contact.id)
      setContactDetail({
        contact,
        timeline: [],
        inquiriesCount: 0,
        quotesCount: 0,
        dealsCount: 0,
      })
      setDetailLoading(true)
      const seq = ++detailReqSeqRef.current
      const targetTenantId = activeTenantId

      void (async () => {
        try {
          const response = await fetch(CRM_DIRECTORY_ENDPOINTS.contactDetail(contact.id), {
            method: 'GET',
            headers: {
              accept: 'application/json',
              'x-tenant-id': targetTenantId,
            },
            cache: 'no-store',
          })

          if (seq !== detailReqSeqRef.current) return

          if (response.status === 403) {
            setForbiddenByApi(true)
          }

          if (!response.ok) {
            setDetailLoading(false)
            return
          }

          const payload: unknown = await response.json()
          if (seq !== detailReqSeqRef.current) return

          const normalized = normalizeContactDetailPayload(payload, contact)
          if (normalized) {
            setContactDetail(normalized)
          }
          setDetailLoading(false)
        } catch {
          if (seq !== detailReqSeqRef.current) return
          setDetailLoading(false)
        }
      })()
    },
    [activeTenantId],
  )

  // 已提交的隐私申请：刷新后仍能看到。
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch after a new request is filed
  useEffect(() => {
    if (!selectedContactId) return
    const controller = new AbortController()
    void (async () => {
      try {
        const response = await fetch(CRM_DIRECTORY_ENDPOINTS.privacyRequest(selectedContactId), {
          headers: { accept: 'application/json', 'x-tenant-id': activeTenantId },
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!response.ok) return
        const requests = normalizeFiledPrivacyRequests(await response.json())
        if (!controller.signal.aborted) setFiledPrivacy({ contactId: selectedContactId, requests })
      } catch {
        // 读不到时不显示列表，不影响其它操作。
      }
    })()
    return () => controller.abort()
  }, [activeTenantId, selectedContactId, lastPrivacyReceipt])

  // 拉取导入失败行分页数据
  useEffect(() => {
    const trimmedJobId = activeJobId.trim()
    if (!trimmedJobId) {
      setFailuresStatus('idle')
      setFailuresPage(null)
      return
    }

    const controller = new AbortController()
    const seq = ++failuresReqSeqRef.current
    const targetTenantId = activeTenantId
    setFailuresStatus('loading')

    void (async () => {
      try {
        const response = await fetch(CRM_DIRECTORY_ENDPOINTS.importFailures(trimmedJobId, failurePage, failurePageSize), {
          method: 'GET',
          headers: {
            accept: 'application/json',
            'x-tenant-id': targetTenantId,
          },
          cache: 'no-store',
          signal: controller.signal,
        })

        if (controller.signal.aborted || seq !== failuresReqSeqRef.current) return

        if (response.status === 404 || response.status === 501) {
          setFailuresPage(null)
          setFailuresStatus('unavailable')
          return
        }

        if (!response.ok) {
          setFailuresPage(null)
          setFailuresStatus('error')
          return
        }

        const payload: unknown = await response.json()
        if (controller.signal.aborted || seq !== failuresReqSeqRef.current) return

        const normalized = normalizeImportFailuresPayload(payload, trimmedJobId)
        if (!normalized) {
          setFailuresPage(null)
          setFailuresStatus('error')
          return
        }

        setFailuresPage(normalized)
        setFailuresStatus('ready')
      } catch {
        if (controller.signal.aborted || seq !== failuresReqSeqRef.current) return
        setFailuresPage(null)
        setFailuresStatus('error')
      }
    })()

    return () => {
      controller.abort()
    }
  }, [activeTenantId, activeJobId, failurePage, failurePageSize])

  const handleFilterSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setPage(1)
    setAppliedFilters({
      company: draftFilters.company.trim(),
      country: draftFilters.country.trim(),
      source: draftFilters.source.trim(),
      handoffFrom: draftFilters.handoffFrom.trim(),
      category: draftFilters.category,
      level: draftFilters.level,
      tag: draftFilters.tag.trim(),
    })
  }

  const filterByGroup = (key: 'country' | 'category' | 'level', value: string) => {
    const next = { ...appliedFilters, [key]: appliedFilters[key] === value ? '' : value }
    setDraftFilters(next)
    setAppliedFilters(next)
    setPage(1)
  }

  const groupTags = (contact: NormalizedDirectoryContact) => {
    const labels = [contact.category, contact.level ? `${copy.groups.level} ${contact.level}` : '', ...contact.tags].filter(Boolean)
    return labels.length ? (
      <div className="mt-1 flex flex-wrap gap-1">
        {labels.map((label) => (
          <span key={label} data-contact-tag="true" className="rounded-full bg-brand-soft px-2 py-0.5 font-sans text-xs text-brand">
            {label}
          </span>
        ))}
      </div>
    ) : null
  }

  const handleFilterReset = () => {
    setDraftFilters(EMPTY_FILTERS)
    setAppliedFilters(EMPTY_FILTERS)
    setPage(1)
  }

  const handleDownloadFailuresCsv = () => {
    if (!visibleFailuresPage || visibleFailuresPage.items.length === 0) return
    const csvText = buildImportFailuresCsv(visibleFailuresPage.items)
    const filename = `import-failures-${visibleFailuresPage.jobShortRef.toLowerCase()}-p${visibleFailuresPage.page}.csv`
    onCsvDownload?.(csvText, filename)

    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      try {
        const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' })
        const objectUrl = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = objectUrl
        anchor.download = filename
        anchor.click()
        if (typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(objectUrl)
        }
      } catch {
        // 测试沙盒若未实现 Blob 下载导航，已由 onCsvDownload 完成交付校验
      }
    }
  }

  const handlePrivacySuccess = (receipt: NormalizedPrivacyReceipt) => {
    setLastPrivacyReceipt(receipt)
    if (receipt.action === 'erase') {
      setContacts((prev) => prev.map((item) => (item.shortRef === receipt.customerShortRef ? { ...item, erasurePending: true } : item)))
      setContactDetail((prev) =>
        prev && prev.contact.shortRef === receipt.customerShortRef ? { ...prev, contact: { ...prev.contact, erasurePending: true } } : prev,
      )
    }
  }

  const handleHandoffSuccess = (receipt: NormalizedHandoffReceipt) => {
    setLastHandoffReceipt(receipt)
    setContacts((prev) =>
      prev.map((item) =>
        item.id === receipt.contactId
          ? {
              ...item,
              ownerId: receipt.toMemberId,
              ownerShortRef: toShortCrmRef(receipt.toMemberId, 'MBR'),
              ownerName: receipt.toMemberName,
              handoffFrom: receipt.fromMemberId,
              handoffFromShortRef: receipt.fromMemberId ? toShortCrmRef(receipt.fromMemberId, 'MBR') : null,
              handoffFromName: receipt.fromMemberName,
            }
          : item,
      ),
    )
    setContactDetail((prev) =>
      prev && prev.contact.id === receipt.contactId
        ? {
            ...prev,
            contact: {
              ...prev.contact,
              ownerId: receipt.toMemberId,
              ownerShortRef: toShortCrmRef(receipt.toMemberId, 'MBR'),
              ownerName: receipt.toMemberName,
              handoffFrom: receipt.fromMemberId,
              handoffFromShortRef: receipt.fromMemberId ? toShortCrmRef(receipt.fromMemberId, 'MBR') : null,
              handoffFromName: receipt.fromMemberName,
            },
          }
        : prev,
    )
  }

  const formatSourceLabel = (source: string): string => {
    const dict = copy.filters.sources as Record<string, string>
    return dict[source] ?? contactSourceLabel(source, locale)
  }

  const formatStageLabel = (stage: NormalizedDirectoryContact['stage']): string => {
    return copy.stages[stage] ?? stage
  }

  const handoffFilterOptions = useMemo(() => {
    const map = new Map<string, string>()
    for (const member of visibleTeamMembers) {
      map.set(member.id, `${member.displayName} (${member.shortRef})`)
    }
    for (const contact of visibleContacts) {
      if (contact.handoffFrom && !map.has(contact.handoffFrom)) {
        map.set(contact.handoffFrom, `${contact.handoffFromName ?? contact.handoffFromShortRef}`)
      }
      if (contact.ownerId && !map.has(contact.ownerId)) {
        map.set(contact.ownerId, `${contact.ownerName} (${contact.ownerShortRef})`)
      }
    }
    if (visibleHandoffReceipt?.fromMemberId && !map.has(visibleHandoffReceipt.fromMemberId)) {
      map.set(visibleHandoffReceipt.fromMemberId, `${visibleHandoffReceipt.fromMemberName} (${toShortCrmRef(visibleHandoffReceipt.fromMemberId, 'MBR')})`)
    }
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }))
  }, [visibleContacts, visibleHandoffReceipt, visibleTeamMembers])

  const handoffCandidates = useMemo(() => {
    if (visibleTeamMembers.length > 0) return visibleTeamMembers
    const fallback: NormalizedDirectoryTeamMember[] = []
    const seen = new Set<string>()
    for (const contact of visibleContacts) {
      if (contact.ownerId && !seen.has(contact.ownerId)) {
        seen.add(contact.ownerId)
        fallback.push({
          id: contact.ownerId,
          shortRef: contact.ownerShortRef ?? toShortCrmRef(contact.ownerId, 'MBR'),
          displayName: contact.ownerName,
          email: '',
          role: 'member',
        })
      }
    }
    return fallback
  }, [visibleContacts, visibleTeamMembers])

  const companyFieldId = `crm-filter-company-${baseId}`
  const countryFieldId = `crm-filter-country-${baseId}`
  const sourceFieldId = `crm-filter-source-${baseId}`
  const handoffFromFieldId = `crm-filter-handoff-${baseId}`
  const importJobInputId = `crm-import-job-${baseId}`
  const drawerHeadingId = `crm-drawer-heading-${baseId}`

  return (
    <div className="min-w-0 space-y-6" data-tenant-scope={toShortCrmRef(activeTenantId, 'TEN')}>
      {/* 403 / viewer 只读访问权限说明 */}
      {access.isReadOnly ? (
        <div
          data-readonly-notice="true"
          className="flex items-start gap-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 text-sm text-ink"
        >
          <span aria-hidden="true" className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-surface text-warn">
            <Icon name="alertTriangle" size={14} />
          </span>
          <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
            <p className="font-semibold text-warn">{copy.readonly.badge}</p>
            <p className="text-xs text-ink-muted">{copy.readonly.description}</p>
          </div>
        </div>
      ) : null}

      {/* 最近一次跟进移交回执横幅 */}
      {visibleHandoffReceipt ? (
        <section
          data-handoff-receipt="true"
          aria-label={copy.handoffDialog.receiptTitle}
          className="space-y-3 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-ok">
              {copy.handoffDialog.receiptTitle} · <span className="font-mono">{visibleHandoffReceipt.handoffShortRef}</span>
            </p>
            {visibleHandoffReceipt.fromMemberId ? (
              <Button
                type="button"
                variant="outline"
                data-action="filter-by-handoff-from"
                onClick={() => {
                  const fromId = visibleHandoffReceipt.fromMemberId ?? ''
                  setDraftFilters((prev) => ({ ...prev, handoffFrom: fromId }))
                  setAppliedFilters((prev) => ({ ...prev, handoffFrom: fromId }))
                  setPage(1)
                }}
                className="ui-press-outline min-h-11"
              >
                {copy.handoffDialog.filterByFromAction}
              </Button>
            ) : null}
          </div>
          <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
            <div>
              <dt className="text-ink-muted">{copy.handoffDialog.receiptFromLabel}</dt>
              <dd className="font-medium text-ink">{visibleHandoffReceipt.fromMemberName}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.handoffDialog.receiptToLabel}</dt>
              <dd className="font-medium text-ink">{visibleHandoffReceipt.toMemberName}</dd>
            </div>
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <dt className="text-ink-muted">{copy.handoffDialog.receiptNoteLabel}</dt>
              <dd className="text-ink">{visibleHandoffReceipt.note}</dd>
            </div>
          </dl>
        </section>
      ) : null}

      {/* 最近一次隐私请求回执提示 */}
      {visiblePrivacyReceipt ? (
        <div data-privacy-banner="true" className="rounded-[var(--radius-card)] border border-info/30 bg-info-soft px-4 py-3 text-xs text-ink">
          <span className="font-semibold text-info">{copy.privacyDialog.receiptHeading}</span> ·{' '}
          <span className="font-mono">{visiblePrivacyReceipt.receiptShortRef}</span> · {visiblePrivacyReceipt.company} (
          <span className="font-mono">{visiblePrivacyReceipt.customerShortRef}</span>)
        </div>
      ) : null}

      {/* 检索与移交筛选栏 */}
      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5">
        <h2 className="mb-3 text-sm font-semibold text-ink">{copy.filters.heading}</h2>
        <form data-contacts-filter-form="true" onSubmit={handleFilterSubmit} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0 space-y-1">
            <label htmlFor={companyFieldId} className="block text-xs font-medium text-ink-muted">
              {copy.filters.companyLabel}
            </label>
            <input
              id={companyFieldId}
              name="company"
              type="text"
              value={draftFilters.company}
              placeholder={copy.filters.companyPlaceholder}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, company: e.target.value }))}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink"
            />
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={countryFieldId} className="block text-xs font-medium text-ink-muted">
              {copy.filters.countryLabel}
            </label>
            <select
              id={countryFieldId}
              name="country"
              value={draftFilters.country}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, country: e.target.value }))}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink"
            >
              <option value="">{copy.filters.countryAll}</option>
              {countryOptions.map((code) => (
                <option key={code} value={code}>
                  {formatCountryLabel(code, locale)}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={sourceFieldId} className="block text-xs font-medium text-ink-muted">
              {copy.filters.sourceLabel}
            </label>
            <select
              id={sourceFieldId}
              name="source"
              value={draftFilters.source}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, source: e.target.value }))}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink"
            >
              <option value="">{copy.filters.sourceAll}</option>
              {sourceOptions.map((srcKey) => (
                <option key={srcKey} value={srcKey}>
                  {formatSourceLabel(srcKey)}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={handoffFromFieldId} className="block text-xs font-medium text-ink-muted">
              {copy.filters.handoffFromLabel}
            </label>
            <select
              id={handoffFromFieldId}
              name="handoffFrom"
              value={draftFilters.handoffFrom}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, handoffFrom: e.target.value }))}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink"
            >
              <option value="">{copy.filters.handoffFromAll}</option>
              {handoffFilterOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={`${companyFieldId}-category`} className="block text-xs font-medium text-ink-muted">
              {copy.groups.category}
            </label>
            <select
              id={`${companyFieldId}-category`}
              name="category"
              value={draftFilters.category}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, category: e.target.value }))}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink"
            >
              <option value="">{copy.groups.allCategories}</option>
              {visibleGroups.categories
                .map((g) => g.value)
                .map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
            </select>
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={`${companyFieldId}-level`} className="block text-xs font-medium text-ink-muted">
              {copy.groups.level}
            </label>
            <select
              id={`${companyFieldId}-level`}
              name="level"
              value={draftFilters.level}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, level: e.target.value }))}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink"
            >
              <option value="">{copy.groups.allLevels}</option>
              {['A', 'B', 'C'].map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={`${companyFieldId}-tag`} className="block text-xs font-medium text-ink-muted">
              {copy.groups.tag}
            </label>
            <input
              id={`${companyFieldId}-tag`}
              name="tag"
              type="text"
              value={draftFilters.tag}
              placeholder={copy.groups.tagPlaceholder}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, tag: e.target.value }))}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1 sm:col-span-2 lg:col-span-4">
            <Button type="submit" data-action="apply-filters" className="ui-press-primary min-h-11">
              {copy.filters.submit}
            </Button>
            <Button type="button" variant="outline" data-action="reset-filters" onClick={handleFilterReset} className="ui-press-outline min-h-11">
              {copy.filters.reset}
            </Button>
          </div>
        </form>
      </section>

      {listStatus === 'ready' || listStatus === 'loading' ? (
        <section
          data-section="contact-groups"
          aria-label={copy.groups.heading}
          className="min-w-0 space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
        >
          <h2 className="text-sm font-semibold text-ink">{copy.groups.heading}</h2>
          {(
            [
              ['country', copy.groups.country, visibleGroups.countries],
              ['category', copy.groups.category, visibleGroups.categories],
              ['level', copy.groups.level, visibleGroups.levels],
            ] as const
          ).map(([key, label, values]) => (
            <div key={key} data-contact-group={key} className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
              <span className="w-20 shrink-0 text-ink-muted">{label}</span>
              {values.length === 0 ? <span className="text-ink-subtle">{copy.groups.empty}</span> : null}
              {values.map((group) => (
                <button
                  key={group.value}
                  type="button"
                  aria-pressed={appliedFilters[key] === group.value}
                  onClick={() => filterByGroup(key, group.value)}
                  className="ui-interactive inline-flex min-h-11 max-w-full items-center rounded-full border border-line bg-canvas px-3 text-ink [overflow-wrap:anywhere] aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:text-brand"
                >
                  {key === 'country' ? formatCountryLabel(group.value, locale) : group.value} ({group.count})
                </button>
              ))}
            </div>
          ))}
        </section>
      ) : null}

      {/* 主名录内容 + 详情抽屉分栏 */}
      <div className={selectedContact ? 'grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]' : 'space-y-6'}>
        <section className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]">
          {listStatus === 'loading' ? (
            <div data-directory-state="loading" aria-busy="true" className="space-y-2 p-6 text-sm text-ink-muted">
              <p className="font-medium text-ink">{copy.states.loadingTitle}</p>
              <p className="text-xs text-ink-muted">{copy.states.loadingDescription}</p>
            </div>
          ) : null}

          {listStatus === 'unavailable' ? (
            <div data-directory-state="unavailable" className="space-y-3 p-6">
              <h3 className="text-base font-semibold text-ink">{copy.states.unavailableTitle}</h3>
              <p className="text-sm text-ink-muted">{copy.states.unavailableDescription}</p>
              <Button
                type="button"
                variant="outline"
                data-action="retry-contacts"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="ui-press-outline min-h-11"
              >
                {copy.states.retryLoad}
              </Button>
            </div>
          ) : null}

          {listStatus === 'unauthenticated' ? (
            <div data-directory-state="unauthenticated" className="space-y-3 p-6">
              <h3 className="text-base font-semibold text-ink">{copy.states.unauthenticatedTitle}</h3>
              <p className="text-sm text-ink-muted">{copy.states.unauthenticatedDescription}</p>
              <Button asChild className="ui-press-primary min-h-11">
                <Link href="/login" className="min-h-11">
                  {copy.states.goToLogin}
                </Link>
              </Button>
            </div>
          ) : null}

          {listStatus === 'error' ? (
            <div data-directory-state="error" role="alert" className="space-y-3 p-6">
              <p className="text-xs font-medium text-danger">{copy.states.errorBadge}</p>
              <h3 className="text-base font-semibold text-ink">{copy.states.errorTitle}</h3>
              <p className="text-sm text-ink-muted">{copy.states.errorDescription}</p>
              <Button
                type="button"
                variant="default"
                data-action="retry-contacts"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="ui-press-primary min-h-11"
              >
                {copy.states.retryLoad}
              </Button>
            </div>
          ) : null}

          {listStatus === 'ready' && visibleContacts.length === 0 ? (
            <div data-directory-state="empty" className="space-y-2 p-6">
              <h3 className="text-base font-semibold text-ink">{copy.states.emptyTitle}</h3>
              <p className="text-sm text-ink-muted">{copy.states.emptyDescription}</p>
            </div>
          ) : null}

          {listStatus === 'ready' && visibleContacts.length > 0 ? (
            <div className="min-w-0">
              {/* 1440 桌面语义化数据表格 */}
              <div className="hidden overflow-x-auto md:block">
                <table data-contacts-table="true" className="w-full min-w-0 border-collapse text-left text-sm">
                  <caption className="sr-only">{copy.table.caption}</caption>
                  <thead>
                    <tr className="border-b border-line bg-canvas text-xs font-semibold text-ink-muted">
                      <th scope="col" className="px-4 py-3">
                        {copy.table.colCustomer}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.table.colContact}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.table.colRegionSource}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.table.colOwnerStage}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.table.colNextFollowUp}
                      </th>
                      <th scope="col" className="px-4 py-3 text-right">
                        {copy.table.colActions}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {visibleContacts.map((contact) => (
                      <tr key={contact.id} data-contact-row="true" className="hover:bg-surface-hover">
                        <td className="px-4 py-3 align-top">
                          <div className="font-semibold text-ink [overflow-wrap:anywhere]">{contact.company}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-xs text-ink-subtle">
                            <span>{contact.shortRef}</span>
                            {contact.erasurePending ? (
                              <span className="rounded-full bg-danger-soft px-2 py-0.5 font-sans text-xs font-medium text-danger">
                                {copy.table.erasurePendingBadge}
                              </span>
                            ) : null}
                          </div>
                          {groupTags(contact)}
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="text-ink [overflow-wrap:anywhere]">{contact.contactName}</div>
                          <div className="text-xs text-ink-muted [overflow-wrap:anywhere]">{contact.email}</div>
                          {contact.phone ? <div className="text-xs text-ink-muted [overflow-wrap:anywhere]">{contact.phone}</div> : null}
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="text-ink">{formatCountryLabel(contact.country, locale)}</div>
                          <div className="text-xs text-ink-muted">{formatSourceLabel(contact.source)}</div>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="text-ink">{contact.ownerName}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                            <span>{formatStageLabel(contact.stage)}</span>
                            {contact.handoffFromName ? (
                              <span className="rounded-full bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand">
                                {copy.table.handoffBadgePrefix} {contact.handoffFromName}
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top font-mono text-xs text-ink-muted">{contact.nextFollowUpOn ?? copy.table.unscheduled}</td>
                        <td className="px-4 py-3 align-top">
                          <div className="flex flex-wrap justify-end gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              data-action="open-contact-detail"
                              onClick={() => openContactDetail(contact)}
                              className="ui-press-outline min-h-11"
                            >
                              {copy.table.viewDetail}
                            </Button>
                            {access.canHandoff ? (
                              <Button
                                type="button"
                                variant="outline"
                                data-action="open-handoff"
                                onClick={() => setHandoffTarget(contact)}
                                className="ui-press-outline min-h-11"
                              >
                                {copy.table.handoffAction}
                              </Button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* 390 移动视口卡片化列表（零横向溢出） */}
              <div className="space-y-3 p-4 md:hidden">
                {visibleContacts.map((contact) => (
                  <article
                    key={contact.id}
                    data-contact-card="true"
                    className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{contact.company}</h3>
                        <span className="font-mono text-xs text-ink-subtle">{contact.shortRef}</span>
                      </div>
                      <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                        {contact.contactName} · {contact.email}
                        {contact.phone ? ` · ${contact.phone}` : null}
                      </p>
                      {groupTags(contact)}
                    </div>

                    <dl className="grid grid-cols-2 gap-2 text-xs">
                      <div className="min-w-0">
                        <dt className="text-ink-subtle">{copy.table.colRegionSource}</dt>
                        <dd className="text-ink [overflow-wrap:anywhere]">
                          {formatCountryLabel(contact.country, locale)} · {formatSourceLabel(contact.source)}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-ink-subtle">{copy.table.colOwnerStage}</dt>
                        <dd className="text-ink [overflow-wrap:anywhere]">
                          {contact.ownerName} · {formatStageLabel(contact.stage)}
                        </dd>
                      </div>
                    </dl>

                    <div className="flex flex-wrap gap-2 border-t border-line pt-3">
                      <Button
                        type="button"
                        variant="outline"
                        data-action="open-contact-detail-mobile"
                        onClick={() => openContactDetail(contact)}
                        className="ui-press-outline min-h-11 flex-1"
                      >
                        {copy.table.viewDetail}
                      </Button>
                      {access.canHandoff ? (
                        <Button
                          type="button"
                          variant="outline"
                          data-action="open-handoff-mobile"
                          onClick={() => setHandoffTarget(contact)}
                          className="ui-press-outline min-h-11 flex-1"
                        >
                          {copy.table.handoffAction}
                        </Button>
                      ) : null}
                    </div>
                  </article>
                ))}
              </div>

              {/* 分页导航栏 */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-xs text-ink-muted">
                <p>
                  {copy.table.pageSummaryPrefix} <span className="font-mono font-semibold text-ink">{page}</span> /{' '}
                  <span className="font-mono text-ink">{totalPages}</span> {copy.table.pageSummaryMiddle}{' '}
                  <span className="font-mono font-semibold text-ink">{total}</span> {copy.table.pageSummarySuffix}
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    data-pagination="prev"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="ui-press-outline min-h-11"
                  >
                    {copy.table.prevPage}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    data-pagination="next"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="ui-press-outline min-h-11"
                  >
                    {copy.table.nextPage}
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
        </section>

        {/* 客户档案详情抽屉 / 侧栏面板 */}
        {selectedContact ? (
          <aside
            data-testid="contact-detail-drawer"
            aria-labelledby={drawerHeadingId}
            className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="flex items-start justify-between gap-3 border-b border-line pb-4">
              <div className="min-w-0 space-y-1">
                <p className="text-xs font-medium text-brand">{copy.drawer.heading}</p>
                <h2 id={drawerHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
                  {selectedContact.company}
                </h2>
                <p className="font-mono text-xs text-ink-subtle">
                  {copy.drawer.customerRefLabel}: {selectedContact.shortRef}
                </p>
              </div>
              <button
                type="button"
                aria-label={copy.drawer.close}
                onClick={() => {
                  setSelectedContactId(null)
                  setContactDetail(null)
                }}
                className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <Icon name="x" size={16} />
              </button>
            </div>

            <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-ink-subtle">{copy.drawer.contactLabel}</dt>
                <dd className="font-medium text-ink [overflow-wrap:anywhere]">{selectedContact.contactName}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-ink-subtle">{copy.drawer.emailLabel}</dt>
                <dd className="font-medium text-ink [overflow-wrap:anywhere]">{selectedContact.email}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-ink-subtle">{copy.drawer.phoneLabel}</dt>
                <dd className="font-medium text-ink [overflow-wrap:anywhere]">{selectedContact.phone || '-'}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-ink-subtle">{copy.drawer.countryLabel}</dt>
                <dd className="text-ink">{formatCountryLabel(selectedContact.country, locale)}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-ink-subtle">{copy.drawer.sourceLabel}</dt>
                <dd className="text-ink">{formatSourceLabel(selectedContact.source)}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-ink-subtle">{copy.drawer.ownerLabel}</dt>
                <dd className="text-ink">{selectedContact.ownerName}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-ink-subtle">{copy.drawer.nextFollowUpLabel}</dt>
                <dd className="font-mono text-ink">{selectedContact.nextFollowUpOn ?? copy.table.unscheduled}</dd>
              </div>
            </dl>

            {/* 隐私导出 / 隐私删除 / 跟进移交写操作区（403 只读成员自动隐藏删除与移交） */}
            <div className="flex flex-wrap gap-2 border-y border-line py-4">
              {access.canPrivacyExport ? (
                <Button
                  type="button"
                  variant="outline"
                  data-action="open-privacy-export"
                  onClick={() => setPrivacyDialogState({ open: true, action: 'export', contact: selectedContact })}
                  className="ui-press-outline min-h-11"
                >
                  {copy.drawer.privacyExportButton}
                </Button>
              ) : null}
              {access.canPrivacyErase ? (
                <Button
                  type="button"
                  variant="danger"
                  data-action="open-privacy-erase"
                  onClick={() => setPrivacyDialogState({ open: true, action: 'erase', contact: selectedContact })}
                  className="min-h-11"
                >
                  {copy.drawer.privacyEraseButton}
                </Button>
              ) : null}
              {access.canHandoff ? (
                <Button
                  type="button"
                  variant="outline"
                  data-action="open-handoff"
                  onClick={() => setHandoffTarget(selectedContact)}
                  className="ui-press-outline min-h-11"
                >
                  {copy.drawer.handoffButton}
                </Button>
              ) : null}
            </div>

            {access.canHandoff ? (
              <ContactRecordForms
                key={selectedContact.id}
                contact={selectedContact}
                categories={visibleGroups.categories.map((g) => g.value)}
                copy={copy.groups}
                onGroupsSaved={(saved) => {
                  setContacts((prev) => prev.map((item) => (item.id === selectedContact.id ? { ...item, ...saved } : item)))
                  setReloadNonce((n) => n + 1)
                }}
                onNoteAdded={() => openContactDetail(selectedContact)}
              />
            ) : null}

            {access.canHandoff ? (
              <ContactMerge
                key={`merge-${selectedContact.id}`}
                contact={selectedContact}
                locale={locale}
                copy={copy.merge}
                onMerged={() => {
                  setReloadNonce((n) => n + 1)
                  openContactDetail(selectedContact)
                }}
              />
            ) : null}

            {filedPrivacy?.contactId === selectedContact.id && filedPrivacy.requests.length > 0 ? (
              <div data-section="filed-privacy-requests" className="min-w-0 space-y-1.5 text-xs">
                <h3 className="font-semibold text-ink">{copy.privacyDialog.filedHeading}</h3>
                <ul className="space-y-1">
                  {filedPrivacy.requests.map((request) => (
                    <li key={request.receiptShortRef} className="text-ink-muted [overflow-wrap:anywhere]">
                      <span className="font-mono text-ink">{request.receiptShortRef}</span> ·{' '}
                      {request.action === 'erase' ? copy.privacyDialog.receiptActionErase : copy.privacyDialog.receiptActionExport} ·{' '}
                      <span className="font-mono">
                        {request.status} · {request.requestedAtIso}
                      </span>
                      {request.replies.map((reply) => (
                        <p key={reply} className="mt-1 whitespace-pre-wrap text-ink">
                          {reply}
                        </p>
                      ))}
                      {request.downloadRequestId ? (
                        <div className="mt-1 space-y-1">
                          <p>
                            {dsarCopy.detail.ready.expiresAtLabel}: <time dateTime={request.exportFileUntil ?? ''}>{request.exportFileUntil}</time>
                          </p>
                          <ExportFileDownload requestId={request.downloadRequestId} fieldKey={request.receiptShortRef} copy={dsarCopy.detail.ready.file} />
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {/* 关联询盘、报价与商机统一时间线 */}
            <div className="space-y-3">
              <h3 className="text-sm font-semibold text-ink">{copy.drawer.timelineHeading}</h3>
              {detailLoading ? (
                <p className="text-xs text-ink-muted">{copy.drawer.timelineLoading}</p>
              ) : visibleDetail && visibleDetail.timeline.length > 0 ? (
                <ol className="space-y-3">
                  {visibleDetail.timeline.map((item) => (
                    <li
                      key={`${item.kind}-${item.shortRef}`}
                      data-timeline-kind={item.kind}
                      className="min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-brand">
                          <span>{copy.drawer.timelineKinds[item.kind]}</span>
                          {item.kind === 'inquiry' || item.kind === 'quote' || item.kind === 'deal' ? (
                            <span className="font-mono text-ink-subtle">{item.shortRef}</span>
                          ) : null}
                        </span>
                        <time dateTime={item.occurredAtIso} className="text-ink-subtle">
                          <ReaderTime value={item.occurredAtIso} />
                        </time>
                      </div>
                      <p className="text-sm font-medium whitespace-pre-line text-ink [overflow-wrap:anywhere]">
                        {item.kind === 'payment' ? shownPaymentLabel(item.title, locale) : item.title}
                      </p>
                      {item.kind === 'reply' || item.kind === 'payment' ? (
                        <p className="text-ink-muted">{(copy.drawer.timelineStatuses as Record<string, string>)[item.status] ?? item.status}</p>
                      ) : null}
                      {item.kind === 'note' && item.subtitle ? <p className="text-ink-subtle">{item.subtitle}</p> : null}
                      {item.summary ? <p className="whitespace-pre-line text-ink-muted [overflow-wrap:anywhere]">{item.summary}</p> : null}
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-xs text-ink-muted">{copy.drawer.timelineEmpty}</p>
              )}
            </div>
          </aside>
        ) : null}
      </div>

      {/* 批量导入结果失败行分页诊断与防公式注入 CSV 导出面板 */}
      <section
        data-section="import-failures"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h2 className="text-sm font-semibold text-ink">{copy.importFailures.heading}</h2>
            <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.importFailures.subtitle}</p>
          </div>
          {visibleFailuresPage && visibleFailuresPage.items.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              data-action="download-failures-csv"
              onClick={handleDownloadFailuresCsv}
              className="ui-press-outline min-h-11"
            >
              {copy.importFailures.downloadCsvButton}
            </Button>
          ) : null}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault()
            setFailurePage(1)
            setActiveJobId(jobIdInput.trim())
          }}
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <label htmlFor={importJobInputId} className="block text-xs font-medium text-ink-muted">
              {copy.importFailures.jobInputLabel}
            </label>
            <input
              id={importJobInputId}
              name="importJobId"
              type="text"
              value={jobIdInput}
              placeholder={copy.importFailures.jobInputPlaceholder}
              onChange={(e) => setJobIdInput(e.target.value)}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono text-xs text-ink"
            />
          </div>
          <Button type="submit" variant="outline" data-action="load-import-failures" className="ui-press-outline min-h-11">
            {copy.importFailures.loadJobButton}
          </Button>
        </form>

        {failuresStatus === 'idle' ? <p className="text-xs text-ink-muted">{copy.importFailures.emptyJobHint}</p> : null}

        {failuresStatus === 'unavailable' ? <p className="text-xs text-ink-muted">{copy.importFailures.unavailableNotice}</p> : null}

        {failuresStatus === 'error' ? (
          <p role="alert" className="text-xs text-danger">
            {copy.importFailures.errorNotice}
          </p>
        ) : null}

        {failuresStatus === 'ready' && visibleFailuresPage ? (
          visibleFailuresPage.items.length === 0 ? (
            <p className="text-xs text-ink-muted">{copy.importFailures.noFailuresTitle}</p>
          ) : (
            <div className="space-y-3">
              <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
                <table className="w-full min-w-0 border-collapse text-left text-xs">
                  <caption className="sr-only">
                    {copy.importFailures.heading} ({visibleFailuresPage.jobShortRef})
                  </caption>
                  <thead>
                    <tr className="border-b border-line bg-canvas font-semibold text-ink-muted">
                      <th scope="col" className="px-3 py-2.5">
                        {copy.importFailures.colRowNumber}
                      </th>
                      <th scope="col" className="px-3 py-2.5">
                        {copy.importFailures.colContact}
                      </th>
                      <th scope="col" className="px-3 py-2.5">
                        {copy.importFailures.colField}
                      </th>
                      <th scope="col" className="px-3 py-2.5">
                        {copy.importFailures.colReason}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {visibleFailuresPage.items.map((row) => (
                      <tr key={`${row.rowNumber}-${row.field}`} data-failure-row="true">
                        <td className="px-3 py-2.5 font-mono text-ink">{row.rowNumber}</td>
                        <td className="px-3 py-2.5 text-ink [overflow-wrap:anywhere]">
                          <div>{row.contactName || '-'}</div>
                          <div className="text-ink-muted">{row.email || '-'}</div>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-warn">{(copy.importFailures.fields as Record<string, string>)[row.field] ?? row.field}</td>
                        <td className="px-3 py-2.5 text-ink-muted [overflow-wrap:anywhere]">
                          {(copy.importFailures.reasons as Record<string, string>)[row.reason] ?? row.reason}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                <span className="font-mono">
                  {visibleFailuresPage.jobShortRef} · {visibleFailuresPage.page} / {visibleFailuresPage.totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    data-failures-pagination="prev"
                    disabled={visibleFailuresPage.page <= 1}
                    onClick={() => setFailurePage((p) => Math.max(1, p - 1))}
                    className="ui-press-outline min-h-11"
                  >
                    {copy.importFailures.prevPage}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    data-failures-pagination="next"
                    disabled={visibleFailuresPage.page >= visibleFailuresPage.totalPages}
                    onClick={() => setFailurePage((p) => Math.min(visibleFailuresPage.totalPages, p + 1))}
                    className="ui-press-outline min-h-11"
                  >
                    {copy.importFailures.nextPage}
                  </Button>
                </div>
              </div>
            </div>
          )
        ) : null}
      </section>

      {/* 原生 <dialog> 隐私导出 / 隐私删除二次验证弹窗 */}
      <ContactPrivacyDialog
        open={privacyDialogState.open}
        activeTenantId={activeTenantId}
        action={privacyDialogState.action}
        contact={privacyDialogState.contact}
        copy={copy.privacyDialog}
        onClose={() => setPrivacyDialogState((prev) => ({ ...prev, open: false }))}
        onSuccess={handlePrivacySuccess}
        onForbidden={() => setForbiddenByApi(true)}
      />

      {/* 原生 <dialog> 跟进移交弹窗 */}
      <ContactHandoffDialog
        open={handoffTarget !== null}
        activeTenantId={activeTenantId}
        contact={handoffTarget}
        teamMembers={handoffCandidates}
        copy={copy.handoffDialog}
        onClose={() => setHandoffTarget(null)}
        onSuccess={handleHandoffSuccess}
        onForbidden={() => setForbiddenByApi(true)}
      />
    </div>
  )
}
