'use client'

import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ComplianceRegistryDialog } from './compliance-registry-dialog'
import {
  approveTaxConfigByFinance,
  buildComplianceSnapshotUrl,
  COMPLIANCE_CONTACT_ROLES,
  type ComplianceContactRole,
  type ComplianceRegistryErrorCode,
  type ComplianceRegistryFilterParams,
  type ComplianceRegistrySnapshot,
  canRoleApproveFinanceTax,
  canRoleMutateComplianceRegistry,
  classifyHttpFailureStatus,
  computeSubprocessorNoticeLeadDays,
  createDefaultComplianceRegistrySnapshot,
  type DataMapActivityItem,
  enableTaxInvoicingConfig,
  filterComplianceItemsByJurisdictionAndKeyword,
  isComplianceSnapshotEmpty,
  JURISDICTION_CODES,
  type JurisdictionCode,
  LAWFUL_BASIS_CODES,
  type LawfulBasisCode,
  MIN_CHANGE_REASON_LENGTH,
  type OpsViewModeState,
  POLICY_DOCUMENT_TYPES,
  type PolicyDocumentType,
  parseComplianceRegistrySnapshotPayload,
  RECIPIENT_CATEGORY_CODES,
  type RecipientCategoryCode,
  retainSubprocessorHoldDraft,
  SUBPROCESSOR_MIN_NOTICE_DAYS,
  type SubprocessorItem,
  submitSubprocessorNoticeOrDraft,
  updateComplianceContactByRole,
  upsertDataMapActivity,
  upsertPolicyConsentVersion,
  upsertTaxInvoicingDraft,
  validateChangeReason,
  validateComplianceContactDraft,
} from './compliance-registry-model'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'

export interface ComplianceRegistryWorkbenchProps {
  readonly locale: string
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly viewState?: OpsViewModeState | null
  readonly initialSnapshot?: ComplianceRegistrySnapshot
  readonly initialFilters?: Partial<ComplianceRegistryFilterParams>
  readonly autoFetchOnMount?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowProvider?: () => number
}

type PendingConfirmIntent =
  | {
      readonly kind: 'UPSERT_DATA_MAP'
      readonly summaryLabel: string
      readonly idempotencyKey: string
      readonly payload: {
        readonly targetSafeKey?: string
        readonly activityName: string
        readonly processingPurpose: string
        readonly lawfulBasis: LawfulBasisCode
        readonly storageJurisdiction: JurisdictionCode
        readonly storageLocation: string
        readonly recipientCategory: RecipientCategoryCode
        readonly retentionPeriod: string
      }
    }
  | {
      readonly kind: 'SUBMIT_SUBPROCESSOR'
      readonly summaryLabel: string
      readonly idempotencyKey: string
      readonly payload: {
        readonly targetSafeKey?: string
        readonly vendorName: string
        readonly serviceScope: string
        readonly jurisdiction: JurisdictionCode
        readonly plannedEffectiveDate: string
        readonly intent: 'SAVE_DRAFT' | 'PUBLISH_NOTICE'
      }
    }
  | {
      readonly kind: 'UPSERT_TAX_DRAFT'
      readonly summaryLabel: string
      readonly idempotencyKey: string
      readonly payload: {
        readonly targetSafeKey?: string
        readonly jurisdiction: JurisdictionCode
        readonly legalEntityName: string
        readonly taxSchemeLabel: string
        readonly registrationNumber: string
        readonly invoicePrefix: string
      }
    }
  | {
      readonly kind: 'FINANCE_APPROVE_TAX'
      readonly summaryLabel: string
      readonly idempotencyKey: string
      readonly targetSafeKey: string
    }
  | {
      readonly kind: 'TOGGLE_ENABLE_TAX'
      readonly summaryLabel: string
      readonly idempotencyKey: string
      readonly targetSafeKey: string
    }
  | {
      readonly kind: 'UPSERT_POLICY_VERSION'
      readonly summaryLabel: string
      readonly idempotencyKey: string
      readonly payload: {
        readonly documentType: PolicyDocumentType
        readonly documentTitle: string
        readonly versionTag: string
        readonly consentScopeSummary: string
      }
    }
  | {
      readonly kind: 'UPDATE_CONTACT_ROLE'
      readonly summaryLabel: string
      readonly idempotencyKey: string
      readonly payload: {
        readonly role: ComplianceContactRole
        readonly email: string
        readonly responseNote: string
      }
    }

const ZH_SEED_TO_EN_MAP: ReadonlyMap<string, string> = new Map(
  (Object.keys(zhCopy.seedDefaults) as Array<keyof typeof zhCopy.seedDefaults>).map((key) => [zhCopy.seedDefaults[key], enCopy.seedDefaults[key]]),
)

export function ComplianceRegistryWorkbench({
  locale,
  currentStaffId,
  currentStaffRole,
  viewState = null,
  initialSnapshot,
  initialFilters,
  autoFetchOnMount = false,
  viewportMode = 'auto',
  nowProvider,
}: ComplianceRegistryWorkbenchProps) {
  const isEn = locale === 'en'
  const copy = isEn ? enCopy : zhCopy
  const getNowMs = useCallback(() => (nowProvider ? nowProvider() : Date.now()), [nowProvider])

  const localizeText = useCallback(
    (raw: string): string => {
      if (!isEn) return raw
      return ZH_SEED_TO_EN_MAP.get(raw) ?? raw
    },
    [isEn],
  )

  const filterHeadingId = useId()
  const filterJurId = useId()
  const filterKeywordId = useId()
  const confirmReasonId = useId()

  const normalizedInitialJurisdiction =
    initialFilters?.jurisdiction && (initialFilters.jurisdiction === 'ALL' || JURISDICTION_CODES.includes(initialFilters.jurisdiction))
      ? initialFilters.jurisdiction
      : 'ALL'

  const [activeFilters, setActiveFilters] = useState<ComplianceRegistryFilterParams>(() => ({
    jurisdiction: normalizedInitialJurisdiction,
    keyword: initialFilters?.keyword?.trim() ?? '',
  }))
  const [draftJurisdiction, setDraftJurisdiction] = useState<'ALL' | JurisdictionCode>(normalizedInitialJurisdiction)
  const [draftKeyword, setDraftKeyword] = useState<string>(() => initialFilters?.keyword?.trim() ?? '')

  const [runtimeState, setRuntimeState] = useState<'ready' | OpsViewModeState>(() => {
    if (viewState) return viewState
    if (autoFetchOnMount && !initialSnapshot) return 'loading'
    if (initialSnapshot && isComplianceSnapshotEmpty(initialSnapshot)) return 'empty'
    return 'ready'
  })

  const [snapshot, setSnapshot] = useState<ComplianceRegistrySnapshot>(
    () =>
      initialSnapshot ??
      createDefaultComplianceRegistrySnapshot({
        currentRole: currentStaffRole,
        nowMs: nowProvider ? nowProvider() : undefined,
      }),
  )

  const [liveAnnouncement, setLiveAnnouncement] = useState('')

  // 1. 五维数据地图编辑器状态
  const [dataMapEditorOpen, setDataMapEditorOpen] = useState(false)
  const [editingMapSafeKey, setEditingMapSafeKey] = useState<string | undefined>(undefined)
  const [mapActivityName, setMapActivityName] = useState('')
  const [mapPurpose, setMapPurpose] = useState('')
  const [mapLawfulBasis, setMapLawfulBasis] = useState<LawfulBasisCode>('CONTRACT_PERFORMANCE')
  const [mapJurisdiction, setMapJurisdiction] = useState<JurisdictionCode>('MY')
  const [mapLocation, setMapLocation] = useState('')
  const [mapRecipient, setMapRecipient] = useState<RecipientCategoryCode>('INTERNAL_CORE')
  const [mapRetention, setMapRetention] = useState('')
  const [mapFormError, setMapFormError] = useState<ComplianceRegistryErrorCode | null>(null)

  // 2. 子处理方与 30 天公告门禁表单状态
  const [editingSubSafeKey, setEditingSubSafeKey] = useState<string | undefined>(undefined)
  const [subVendorName, setSubVendorName] = useState('')
  const [subServiceScope, setSubServiceScope] = useState('')
  const [subJurisdiction, setSubJurisdiction] = useState<JurisdictionCode>('MY')
  const [subEffectiveDate, setSubEffectiveDate] = useState('')
  const [subGateBlockState, setSubGateBlockState] = useState<{
    readonly errorCode: ComplianceRegistryErrorCode
    readonly leadCalendarDays?: number
  } | null>(null)

  // 3. 税务与开票主体财务核定表单状态
  const [taxJurisdiction, setTaxJurisdiction] = useState<JurisdictionCode>('MY')
  const [taxLegalEntity, setTaxLegalEntity] = useState('')
  const [taxScheme, setTaxScheme] = useState('')
  const [taxRegNumber, setTaxRegNumber] = useState('')
  const [taxInvoicePrefix, setTaxInvoicePrefix] = useState('')
  const [taxEnableImmediately, setTaxEnableImmediately] = useState(false)
  const [taxGateError, setTaxGateError] = useState<ComplianceRegistryErrorCode | null>(null)

  // 4. 条款与同意版本表单状态
  const [policyDocType, setPolicyDocType] = useState<PolicyDocumentType>('PRIVACY_POLICY')
  const [policyTitle, setPolicyTitle] = useState('')
  const [policyVersionTag, setPolicyVersionTag] = useState('')
  const [policyScopeSummary, setPolicyScopeSummary] = useState('')
  const [policyFormError, setPolicyFormError] = useState<ComplianceRegistryErrorCode | null>(null)

  // 5. 三角色公开合规联系方式独立草稿与独立校验状态
  const [contactDrafts, setContactDrafts] = useState<Record<ComplianceContactRole, { email: string; responseNote: string }>>(() => {
    const base: Record<ComplianceContactRole, { email: string; responseNote: string }> = {
      DPO: { email: '', responseNote: '' },
      SECURITY_RESPONSE: { email: '', responseNote: '' },
      LEGAL_COMPLIANCE: { email: '', responseNote: '' },
    }
    for (const c of snapshot.complianceContacts) {
      base[c.role] = {
        email: c.email,
        responseNote: isEn ? (ZH_SEED_TO_EN_MAP.get(c.responseNote) ?? c.responseNote) : c.responseNote,
      }
    }
    return base
  })
  const [contactErrors, setContactErrors] = useState<
    Partial<Record<ComplianceContactRole, { readonly errorCode: ComplianceRegistryErrorCode; readonly field: 'email' | 'responseNote' }>>
  >({})

  // 6. 原生 <dialog> 审计确认状态与防连点锁
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmIntent | null>(null)
  const [changeReason, setChangeReason] = useState('')
  const [confirmReasonError, setConfirmReasonError] = useState<ComplianceRegistryErrorCode | null>(null)
  const confirmReasonRef = useRef<HTMLTextAreaElement>(null)
  const confirmSubmittingLockRef = useRef(false)
  const idemSeqRef = useRef(0)
  const initialMountFetchedRef = useRef(false)
  const initialFiltersRef = useRef(activeFilters)

  const nextIdempotencyKey = useCallback((prefix: string): string => {
    idemSeqRef.current += 1
    return `${prefix}-${idemSeqRef.current}`
  }, [])

  const syncContactDraftsFromSnapshot = useCallback(
    (snap: ComplianceRegistrySnapshot) => {
      setContactDrafts((prev) => {
        const next = { ...prev }
        for (const c of snap.complianceContacts) {
          next[c.role] = {
            email: c.email,
            responseNote: isEn ? (ZH_SEED_TO_EN_MAP.get(c.responseNote) ?? c.responseNote) : c.responseNote,
          }
        }
        return next
      })
    },
    [isEn],
  )

  const loadSnapshotFromApi = useCallback(
    async (filtersToFetch: ComplianceRegistryFilterParams) => {
      setRuntimeState('loading')
      try {
        const resp = await fetch(buildComplianceSnapshotUrl(filtersToFetch), {
          method: 'GET',
          headers: { Accept: 'application/json' },
        })
        if (!resp.ok) {
          setRuntimeState(classifyHttpFailureStatus(resp.status))
          return
        }
        const json = (await resp.json()) as unknown
        const parsed = parseComplianceRegistrySnapshotPayload(json, {
          currentRole: currentStaffRole,
          nowMs: getNowMs(),
        })
        if (!parsed.ok) {
          setRuntimeState('error')
          return
        }
        setSnapshot(parsed.snapshot)
        syncContactDraftsFromSnapshot(parsed.snapshot)
        setRuntimeState(isComplianceSnapshotEmpty(parsed.snapshot) ? 'empty' : 'ready')
      } catch {
        setRuntimeState('error')
      }
    },
    [currentStaffRole, getNowMs, syncContactDraftsFromSnapshot],
  )

  useEffect(() => {
    if (!autoFetchOnMount || viewState || initialSnapshot) return
    if (initialMountFetchedRef.current) return
    initialMountFetchedRef.current = true
    void loadSnapshotFromApi(initialFiltersRef.current)
  }, [autoFetchOnMount, viewState, initialSnapshot, loadSnapshotFromApi])

  const effectiveState = viewState ?? runtimeState
  const canWrite = canRoleMutateComplianceRegistry(currentStaffRole) && snapshot.canWrite
  const canApproveFinance = canRoleApproveFinanceTax(currentStaffRole) && canWrite

  const filtered = useMemo(() => filterComplianceItemsByJurisdictionAndKeyword(snapshot, activeFilters), [snapshot, activeFilters])

  const showDesktopTable = viewportMode !== 'mobile'
  const showMobileCards = viewportMode !== 'desktop'
  const desktopContainerClass = viewportMode === 'desktop' ? 'block' : 'hidden md:block'
  const mobileContainerClass = viewportMode === 'mobile' ? 'block' : 'md:hidden'

  function openConfirmDialog(intent: PendingConfirmIntent) {
    confirmSubmittingLockRef.current = false
    setPendingConfirm(intent)
    setChangeReason('')
    setConfirmReasonError(null)
  }

  function handleFilterSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const next: ComplianceRegistryFilterParams = {
      jurisdiction: draftJurisdiction,
      keyword: draftKeyword.trim(),
    }
    setActiveFilters(next)
    setLiveAnnouncement(copy.liveAnnouncer.filterApplied)
    if (autoFetchOnMount) {
      void loadSnapshotFromApi(next)
    }
  }

  function handleFilterReset() {
    const reset: ComplianceRegistryFilterParams = { jurisdiction: 'ALL', keyword: '' }
    setDraftJurisdiction('ALL')
    setDraftKeyword('')
    setActiveFilters(reset)
    setLiveAnnouncement(copy.liveAnnouncer.filterApplied)
    if (autoFetchOnMount) {
      void loadSnapshotFromApi(reset)
    }
  }

  function loadDataMapItemIntoEditor(item: DataMapActivityItem) {
    setEditingMapSafeKey(item.safeKey)
    setMapActivityName(localizeText(item.activityName))
    setMapPurpose(localizeText(item.processingPurpose))
    setMapLawfulBasis(item.lawfulBasis)
    setMapJurisdiction(item.storageJurisdiction)
    setMapLocation(item.storageLocation)
    setMapRecipient(item.recipientCategory)
    setMapRetention(localizeText(item.retentionPeriod))
    setMapFormError(null)
    setDataMapEditorOpen(true)
  }

  function handleDataMapFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canWrite) {
      setMapFormError('forbidden_readonly_role')
      return
    }
    if (!mapActivityName.trim() || !mapPurpose.trim() || !mapLocation.trim() || !mapRetention.trim()) {
      setMapFormError('missing_required_field')
      return
    }
    setMapFormError(null)
    openConfirmDialog({
      kind: 'UPSERT_DATA_MAP',
      summaryLabel: `${mapActivityName.trim()} (${mapJurisdiction})`,
      idempotencyKey: nextIdempotencyKey('idem-datamap'),
      payload: {
        targetSafeKey: editingMapSafeKey,
        activityName: mapActivityName.trim(),
        processingPurpose: mapPurpose.trim(),
        lawfulBasis: mapLawfulBasis,
        storageJurisdiction: mapJurisdiction,
        storageLocation: mapLocation.trim(),
        recipientCategory: mapRecipient,
        retentionPeriod: mapRetention.trim(),
      },
    })
  }

  function loadSubprocessorIntoForm(item: SubprocessorItem) {
    setEditingSubSafeKey(item.safeKey)
    setSubVendorName(item.vendorName)
    setSubServiceScope(localizeText(item.serviceScope))
    setSubJurisdiction(item.jurisdiction)
    setSubEffectiveDate(item.plannedEffectiveDate)
    setSubGateBlockState(null)
  }

  function handleSubprocessorIntent(intent: 'SAVE_DRAFT' | 'PUBLISH_NOTICE') {
    if (!canWrite) {
      setSubGateBlockState({ errorCode: 'forbidden_readonly_role' })
      return
    }
    const vendor = subVendorName.trim()
    const scope = subServiceScope.trim()
    if (!vendor || !scope) {
      setSubGateBlockState({ errorCode: 'missing_required_field' })
      return
    }
    const nowMs = getNowMs()
    const leadDays = computeSubprocessorNoticeLeadDays(nowMs, subEffectiveDate)
    if (leadDays === null) {
      setSubGateBlockState({ errorCode: 'invalid_effective_date' })
      return
    }

    // 硬性验收规则：距离拟生效日期不足 30 个日历日时，发送变更公告必须被拒绝（subprocessor_notice_window_short），保留草稿并禁用启用
    if (intent === 'PUBLISH_NOTICE' && leadDays < SUBPROCESSOR_MIN_NOTICE_DAYS) {
      setSnapshot((prev) =>
        retainSubprocessorHoldDraft(prev, {
          targetSafeKey: editingSubSafeKey,
          vendorName: vendor,
          serviceScope: scope,
          jurisdiction: subJurisdiction,
          plannedEffectiveDate: subEffectiveDate.trim(),
          leadCalendarDays: leadDays,
          nowMs,
        }),
      )
      setSubGateBlockState({
        errorCode: 'subprocessor_notice_window_short',
        leadCalendarDays: leadDays,
      })
      setLiveAnnouncement(copy.liveAnnouncer.gateBlocked)
      return
    }

    setSubGateBlockState(null)
    openConfirmDialog({
      kind: 'SUBMIT_SUBPROCESSOR',
      summaryLabel: `${vendor} (${subEffectiveDate.trim()})`,
      idempotencyKey: nextIdempotencyKey('idem-subprocessor'),
      payload: {
        targetSafeKey: editingSubSafeKey,
        vendorName: vendor,
        serviceScope: scope,
        jurisdiction: subJurisdiction,
        plannedEffectiveDate: subEffectiveDate.trim(),
        intent,
      },
    })
  }

  function handleTaxFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canWrite) {
      setTaxGateError('forbidden_readonly_role')
      return
    }
    if (!taxLegalEntity.trim() || !taxScheme.trim() || !taxRegNumber.trim() || !taxInvoicePrefix.trim()) {
      setTaxGateError('missing_required_field')
      return
    }
    // 硬性验收规则：未经 FINANCE_OPS 核定前严禁直接启用税务配置（尝试直接启用立即拒绝报 finance_approval_required）
    const checkboxEl = event.currentTarget.querySelector<HTMLInputElement>('input[name="enableImmediately"]')
    const requestedEnableImmediately = taxEnableImmediately || Boolean(checkboxEl?.checked)
    if (requestedEnableImmediately) {
      setTaxGateError('finance_approval_required')
      setLiveAnnouncement(copy.liveAnnouncer.gateBlocked)
      return
    }
    setTaxGateError(null)
    openConfirmDialog({
      kind: 'UPSERT_TAX_DRAFT',
      summaryLabel: `${taxLegalEntity.trim()} (${taxJurisdiction})`,
      idempotencyKey: nextIdempotencyKey('idem-tax-draft'),
      payload: {
        jurisdiction: taxJurisdiction,
        legalEntityName: taxLegalEntity.trim(),
        taxSchemeLabel: taxScheme.trim(),
        registrationNumber: taxRegNumber.trim(),
        invoicePrefix: taxInvoicePrefix.trim(),
      },
    })
  }

  function handlePolicyFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canWrite) {
      setPolicyFormError('forbidden_readonly_role')
      return
    }
    if (!policyTitle.trim() || !policyVersionTag.trim() || !policyScopeSummary.trim()) {
      setPolicyFormError('missing_required_field')
      return
    }
    setPolicyFormError(null)
    openConfirmDialog({
      kind: 'UPSERT_POLICY_VERSION',
      summaryLabel: `${policyTitle.trim()} ${policyVersionTag.trim()}`,
      idempotencyKey: nextIdempotencyKey('idem-policy'),
      payload: {
        documentType: policyDocType,
        documentTitle: policyTitle.trim(),
        versionTag: policyVersionTag.trim(),
        consentScopeSummary: policyScopeSummary.trim(),
      },
    })
  }

  function handleContactRoleSubmit(event: FormEvent<HTMLFormElement>, role: ComplianceContactRole) {
    event.preventDefault()
    if (!canWrite) return
    const draft = contactDrafts[role]
    const validation = validateComplianceContactDraft(snapshot.complianceContacts, role, draft.email, draft.responseNote)
    if (!validation.ok) {
      setContactErrors((prev) => ({
        ...prev,
        [role]: { errorCode: validation.errorCode, field: validation.field },
      }))
      return
    }
    setContactErrors((prev) => {
      const next = { ...prev }
      delete next[role]
      return next
    })
    openConfirmDialog({
      kind: 'UPDATE_CONTACT_ROLE',
      summaryLabel: `${copy.contacts.roles[role].title}: ${draft.email.trim()}`,
      idempotencyKey: nextIdempotencyKey(`idem-contact-${role.toLowerCase()}`),
      payload: {
        role,
        email: draft.email.trim(),
        responseNote: draft.responseNote.trim(),
      },
    })
  }

  function handleConfirmAuditSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!pendingConfirm || confirmSubmittingLockRef.current) return

    const reasonCheck = validateChangeReason(changeReason)
    if (!reasonCheck.ok) {
      setConfirmReasonError(reasonCheck.errorCode)
      confirmReasonRef.current?.focus()
      return
    }

    confirmSubmittingLockRef.current = true
    const nowMs = getNowMs()
    const activeIntent = pendingConfirm

    let blockedError: ComplianceRegistryErrorCode | null = null

    setSnapshot((prev) => {
      switch (activeIntent.kind) {
        case 'UPSERT_DATA_MAP': {
          const res = upsertDataMapActivity(prev, {
            ...activeIntent.payload,
            reason: reasonCheck.sanitizedReason,
            operatorStaffId: currentStaffId,
            operatorRole: currentStaffRole,
            idempotencyKey: activeIntent.idempotencyKey,
            nowMs,
          })
          if (!res.ok) {
            blockedError = res.errorCode
            return prev
          }
          return res.snapshot
        }
        case 'SUBMIT_SUBPROCESSOR': {
          const res = submitSubprocessorNoticeOrDraft(prev, {
            ...activeIntent.payload,
            reason: reasonCheck.sanitizedReason,
            operatorStaffId: currentStaffId,
            operatorRole: currentStaffRole,
            idempotencyKey: activeIntent.idempotencyKey,
            nowMs,
          })
          if (!res.ok) {
            blockedError = res.errorCode
            return res.preservedDraftSnapshot
          }
          return res.snapshot
        }
        case 'UPSERT_TAX_DRAFT': {
          const res = upsertTaxInvoicingDraft(prev, {
            ...activeIntent.payload,
            reason: reasonCheck.sanitizedReason,
            operatorStaffId: currentStaffId,
            operatorRole: currentStaffRole,
            idempotencyKey: activeIntent.idempotencyKey,
            nowMs,
          })
          if (!res.ok) {
            blockedError = res.errorCode
            return prev
          }
          return res.snapshot
        }
        case 'FINANCE_APPROVE_TAX': {
          const res = approveTaxConfigByFinance(prev, {
            targetSafeKey: activeIntent.targetSafeKey,
            reason: reasonCheck.sanitizedReason,
            operatorStaffId: currentStaffId,
            operatorRole: currentStaffRole,
            idempotencyKey: activeIntent.idempotencyKey,
            nowMs,
          })
          if (!res.ok) {
            blockedError = res.errorCode
            return prev
          }
          return res.snapshot
        }
        case 'TOGGLE_ENABLE_TAX': {
          const res = enableTaxInvoicingConfig(prev, {
            targetSafeKey: activeIntent.targetSafeKey,
            reason: reasonCheck.sanitizedReason,
            operatorStaffId: currentStaffId,
            operatorRole: currentStaffRole,
            idempotencyKey: activeIntent.idempotencyKey,
            nowMs,
          })
          if (!res.ok) {
            blockedError = res.errorCode
            return prev
          }
          return res.snapshot
        }
        case 'UPSERT_POLICY_VERSION': {
          const res = upsertPolicyConsentVersion(prev, {
            ...activeIntent.payload,
            legalFinalized: false,
            reason: reasonCheck.sanitizedReason,
            operatorStaffId: currentStaffId,
            operatorRole: currentStaffRole,
            idempotencyKey: activeIntent.idempotencyKey,
            nowMs,
          })
          if (!res.ok) {
            blockedError = res.errorCode
            return prev
          }
          return res.snapshot
        }
        case 'UPDATE_CONTACT_ROLE': {
          const res = updateComplianceContactByRole(prev, {
            ...activeIntent.payload,
            reason: reasonCheck.sanitizedReason,
            operatorStaffId: currentStaffId,
            operatorRole: currentStaffRole,
            idempotencyKey: activeIntent.idempotencyKey,
            nowMs,
          })
          if (!res.ok) {
            blockedError = res.errorCode
            return prev
          }
          return res.snapshot
        }
      }
    })

    if (blockedError) {
      confirmSubmittingLockRef.current = false
      setConfirmReasonError(blockedError)
      return
    }

    if (activeIntent.kind === 'UPSERT_DATA_MAP') {
      setDataMapEditorOpen(false)
      setEditingMapSafeKey(undefined)
      setMapActivityName('')
      setMapPurpose('')
      setMapLocation('')
      setMapRetention('')
    } else if (activeIntent.kind === 'SUBMIT_SUBPROCESSOR') {
      setEditingSubSafeKey(undefined)
      setSubVendorName('')
      setSubServiceScope('')
      setSubEffectiveDate('')
    } else if (activeIntent.kind === 'UPSERT_TAX_DRAFT') {
      setTaxLegalEntity('')
      setTaxScheme('')
      setTaxRegNumber('')
      setTaxInvoicePrefix('')
      setTaxEnableImmediately(false)
    } else if (activeIntent.kind === 'UPSERT_POLICY_VERSION') {
      setPolicyTitle('')
      setPolicyVersionTag('')
      setPolicyScopeSummary('')
    }

    setPendingConfirm(null)
    setChangeReason('')
    setConfirmReasonError(null)
    setLiveAnnouncement(copy.liveAnnouncer.configSaved)
  }

  if (effectiveState === 'loading') {
    return (
      <section
        data-compliance-registry-state="loading"
        aria-busy="true"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="flex items-center gap-3 text-xs text-ink-muted">
          <progress aria-label={copy.states.loadingTitle} className="h-2 w-28 accent-brand" />
          <span>{copy.states.loadingTitle}</span>
        </div>
        <div className="space-y-3">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} aria-hidden="true" className="flex items-center justify-between gap-4 rounded-[var(--radius-control)] border border-line p-4">
              <div className="h-4 w-1/3 rounded bg-surface-muted motion-safe:animate-pulse" />
              <div className="h-4 w-1/4 rounded bg-surface-muted motion-safe:animate-pulse" />
              <div className="h-4 w-20 rounded bg-surface-muted motion-safe:animate-pulse" />
            </div>
          ))}
        </div>
      </section>
    )
  }

  if (effectiveState === 'forbidden') {
    return (
      <section
        data-compliance-registry-state="forbidden"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-warn bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <h2 className="type-h2 text-ink">{copy.states.forbiddenTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.forbiddenBody}</p>
        <div>
          <a
            href="/"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.states.backToOverview}
          </a>
        </div>
      </section>
    )
  }

  if (effectiveState === 'error') {
    return (
      <section
        data-compliance-registry-state="error"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-danger">
          <h2 className="type-h3 font-semibold">{copy.states.errorTitle}</h2>
          <p className="text-xs [overflow-wrap:anywhere]">{copy.states.errorBody}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-compliance-action="retry"
            onClick={() => {
              void loadSnapshotFromApi(activeFilters)
            }}
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.states.retryAction}
          </button>
          <a
            href="/"
            className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-3 py-2 text-sm font-medium text-brand hover:text-brand-strong"
          >
            {copy.states.backToOverview}
          </a>
        </div>
      </section>
    )
  }

  if (effectiveState === 'empty') {
    return (
      <section
        data-compliance-registry-state="empty"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <h2 className="type-h2 text-ink">{copy.states.emptyTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.emptyBody}</p>
        <div>
          <a
            href="/"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.states.backToOverview}
          </a>
        </div>
      </section>
    )
  }

  return (
    <div data-compliance-registry-state="ready" className="min-w-0 space-y-6">
      <div aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </div>

      <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.page.subtitle}</p>

      {!canWrite ? (
        <section
          data-readonly-guard="true"
          aria-label={copy.states.readonlyBannerTitle}
          className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-warn bg-warn-soft px-4 py-3"
        >
          <h2 className="type-h3 text-warn">{copy.states.readonlyBannerTitle}</h2>
          <p className="text-xs text-ink [overflow-wrap:anywhere]">{copy.states.readonlyBannerBody}</p>
        </section>
      ) : null}

      {/* 司法辖区与关键词检索栏 */}
      <search className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <form data-filter-form="compliance-registry" aria-labelledby={filterHeadingId} onSubmit={handleFilterSubmit} className="space-y-3">
          <h2 id={filterHeadingId} className="type-h3 text-ink">
            {copy.filters.heading}
          </h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="min-w-0 space-y-1">
              <label htmlFor={filterJurId} className="block text-xs font-medium text-ink">
                {copy.filters.jurisdictionLabel}
              </label>
              <select
                id={filterJurId}
                name="jurisdiction"
                value={draftJurisdiction}
                onChange={(e) => setDraftJurisdiction(e.target.value as 'ALL' | JurisdictionCode)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="ALL">{copy.filters.allJurisdictions}</option>
                {JURISDICTION_CODES.map((jur) => (
                  <option key={jur} value={jur}>
                    {copy.jurisdictions[jur]}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0 space-y-1">
              <label htmlFor={filterKeywordId} className="block text-xs font-medium text-ink">
                {copy.filters.keywordLabel}
              </label>
              <input
                id={filterKeywordId}
                name="q"
                type="search"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draftKeyword}
                placeholder={copy.filters.keywordPlaceholder}
                onChange={(e) => setDraftKeyword(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              />
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <button
                type="submit"
                className="ui-interactive ui-press-primary inline-flex min-h-11 flex-1 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.filters.applyButton}
              </button>
              <button
                type="button"
                data-filter-reset
                onClick={handleFilterReset}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.filters.resetButton}
              </button>
            </div>
          </div>
        </form>
      </search>

      {/* 一、五维合规数据地图与辖区处理活动登记 */}
      <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h2 className="type-h2 text-ink">{copy.dataMap.heading}</h2>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.dataMap.description}</p>
          </div>
          <button
            type="button"
            data-datamap-action="open-create"
            disabled={!canWrite}
            onClick={() => {
              if (dataMapEditorOpen) {
                setDataMapEditorOpen(false)
              } else {
                setEditingMapSafeKey(undefined)
                setMapActivityName('')
                setMapPurpose('')
                setMapLawfulBasis('CONTRACT_PERFORMANCE')
                setMapJurisdiction('MY')
                setMapLocation('')
                setMapRecipient('INTERNAL_CORE')
                setMapRetention('')
                setMapFormError(null)
                setDataMapEditorOpen(true)
              }
            }}
            className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:pointer-events-none disabled:opacity-45"
          >
            {dataMapEditorOpen ? copy.dataMap.closeEditorButton : copy.dataMap.openCreateButton}
          </button>
        </div>

        {dataMapEditorOpen ? (
          <form
            data-datamap-form
            onSubmit={handleDataMapFormSubmit}
            className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
          >
            <h3 className="type-h3 text-ink">{editingMapSafeKey ? copy.dataMap.form.editTitle : copy.dataMap.form.createTitle}</h3>
            {mapFormError ? (
              <div role="alert" data-error-code={mapFormError} className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                {copy.errors[mapFormError]}
              </div>
            ) : null}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
                <span>{copy.dataMap.form.activityNameLabel}</span>
                <input
                  name="activityName"
                  type="text"
                  value={mapActivityName}
                  onChange={(e) => setMapActivityName(e.target.value)}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                />
              </label>
              <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
                <span>{copy.dataMap.form.purposeLabel}</span>
                <input
                  name="processingPurpose"
                  type="text"
                  value={mapPurpose}
                  onChange={(e) => setMapPurpose(e.target.value)}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                />
              </label>
              <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
                <span>{copy.dataMap.form.lawfulBasisLabel}</span>
                <select
                  name="lawfulBasis"
                  value={mapLawfulBasis}
                  onChange={(e) => setMapLawfulBasis(e.target.value as LawfulBasisCode)}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                >
                  {LAWFUL_BASIS_CODES.map((code) => (
                    <option key={code} value={code}>
                      {copy.lawfulBases[code]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
                <span>{copy.dataMap.form.jurisdictionLabel}</span>
                <select
                  name="storageJurisdiction"
                  value={mapJurisdiction}
                  onChange={(e) => setMapJurisdiction(e.target.value as JurisdictionCode)}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                >
                  {JURISDICTION_CODES.map((jur) => (
                    <option key={jur} value={jur}>
                      {copy.jurisdictions[jur]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
                <span>{copy.dataMap.form.locationLabel}</span>
                <input
                  name="storageLocation"
                  type="text"
                  value={mapLocation}
                  onChange={(e) => setMapLocation(e.target.value)}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                />
              </label>
              <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
                <span>{copy.dataMap.form.recipientLabel}</span>
                <select
                  name="recipientCategory"
                  value={mapRecipient}
                  onChange={(e) => setMapRecipient(e.target.value as RecipientCategoryCode)}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                >
                  {RECIPIENT_CATEGORY_CODES.map((rec) => (
                    <option key={rec} value={rec}>
                      {copy.recipientCategories[rec]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block min-w-0 space-y-1 text-xs font-medium text-ink md:col-span-2">
                <span>{copy.dataMap.form.retentionLabel}</span>
                <input
                  name="retentionPeriod"
                  type="text"
                  value={mapRetention}
                  onChange={(e) => setMapRetention(e.target.value)}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                />
              </label>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={!canWrite}
                className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:pointer-events-none disabled:opacity-45"
              >
                {copy.dataMap.saveDraftToConfirm}
              </button>
            </div>
          </form>
        ) : null}

        {showDesktopTable ? (
          <div className={`${desktopContainerClass} overflow-x-auto rounded-[var(--radius-control)] border border-line`}>
            <table data-table="data-map" className="w-full min-w-0 border-collapse text-left text-sm">
              <caption className="sr-only">{copy.dataMap.caption}</caption>
              <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                <tr>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.dataMap.cols.activity}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.dataMap.cols.purpose}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.dataMap.cols.lawfulBasis}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.dataMap.cols.storage}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.dataMap.cols.recipient}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.dataMap.cols.retention}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.dataMap.cols.actions}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filtered.dataMapActivities.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-6 text-center text-xs text-ink-muted">
                      {copy.states.filterEmptyBody}
                    </td>
                  </tr>
                ) : (
                  filtered.dataMapActivities.map((item) => (
                    <tr key={item.safeKey} data-datamap-row={item.safeKey} className="align-top">
                      <td className="px-3 py-3">
                        <div className="font-medium text-ink [overflow-wrap:anywhere]">{localizeText(item.activityName)}</div>
                        <div className="text-xs text-ink-muted">
                          {item.shortRef} · {item.updatedAtUtc8}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-xs text-ink [overflow-wrap:anywhere]">{localizeText(item.processingPurpose)}</td>
                      <td className="px-3 py-3 text-xs text-ink">{copy.lawfulBases[item.lawfulBasis]}</td>
                      <td className="px-3 py-3 text-xs text-ink [overflow-wrap:anywhere]">
                        <span className="inline-flex rounded-full bg-brand-soft px-2 py-0.5 font-medium text-brand">
                          {copy.jurisdictions[item.storageJurisdiction]}
                        </span>
                        <div className="mt-1 text-ink-muted">{item.storageLocation}</div>
                      </td>
                      <td className="px-3 py-3 text-xs text-ink">{copy.recipientCategories[item.recipientCategory]}</td>
                      <td className="px-3 py-3 text-xs text-ink [overflow-wrap:anywhere]">{localizeText(item.retentionPeriod)}</td>
                      <td className="px-3 py-3">
                        <button
                          type="button"
                          data-datamap-edit={item.safeKey}
                          disabled={!canWrite}
                          onClick={() => loadDataMapItemIntoEditor(item)}
                          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-45"
                        >
                          {copy.dataMap.editRowButton}
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : null}

        {showMobileCards ? (
          <div className={`${mobileContainerClass} space-y-3`}>
            {filtered.dataMapActivities.map((item) => (
              <article
                key={item.safeKey}
                data-mobile-card="datamap-item"
                className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink [overflow-wrap:anywhere]">{localizeText(item.activityName)}</span>
                  <span className="text-xs text-brand">{copy.jurisdictions[item.storageJurisdiction]}</span>
                </div>
                <dl className="space-y-1 text-xs">
                  <div>
                    <dt className="text-ink-muted">{copy.dataMap.cols.purpose}</dt>
                    <dd className="text-ink [overflow-wrap:anywhere]">{localizeText(item.processingPurpose)}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">{copy.dataMap.cols.lawfulBasis}</dt>
                    <dd className="text-ink">{copy.lawfulBases[item.lawfulBasis]}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">{copy.dataMap.cols.recipient}</dt>
                    <dd className="text-ink">{copy.recipientCategories[item.recipientCategory]}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">{copy.dataMap.cols.retention}</dt>
                    <dd className="text-ink [overflow-wrap:anywhere]">{localizeText(item.retentionPeriod)}</dd>
                  </div>
                </dl>
                <button
                  type="button"
                  disabled={!canWrite}
                  onClick={() => loadDataMapItemIntoEditor(item)}
                  className="ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-45"
                >
                  {copy.dataMap.editRowButton}
                </button>
              </article>
            ))}
          </div>
        ) : null}
      </section>

      {/* 二、子处理方名录与提前 30 天公告硬门禁 */}
      <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink">{copy.subprocessors.heading}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.subprocessors.description}</p>
        </div>

        {subGateBlockState ? (
          <div
            role="alert"
            data-subprocessor-gate="blocked"
            data-error-code={subGateBlockState.errorCode}
            className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-danger bg-danger-soft px-4 py-3 text-danger"
          >
            <p className="type-body-strong [overflow-wrap:anywhere]">
              {subGateBlockState.errorCode === 'subprocessor_notice_window_short' ? copy.subprocessors.blockedTitle : copy.errors[subGateBlockState.errorCode]}
            </p>
            {subGateBlockState.errorCode === 'subprocessor_notice_window_short' && typeof subGateBlockState.leadCalendarDays === 'number' ? (
              <p className="text-xs [overflow-wrap:anywhere]">
                {copy.subprocessors.blockedDetailPrefix} {subGateBlockState.leadCalendarDays} {copy.subprocessors.daysUnit}
              </p>
            ) : null}
          </div>
        ) : null}

        <form
          data-subprocessor-form
          onSubmit={(e) => {
            e.preventDefault()
            handleSubprocessorIntent('SAVE_DRAFT')
          }}
          className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
        >
          <h3 className="type-h3 text-ink">{copy.subprocessors.form.heading}</h3>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
              <span>{copy.subprocessors.form.vendorNameLabel}</span>
              <input
                name="vendorName"
                type="text"
                value={subVendorName}
                onChange={(e) => setSubVendorName(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              />
            </label>
            <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
              <span>{copy.subprocessors.form.serviceScopeLabel}</span>
              <input
                name="serviceScope"
                type="text"
                value={subServiceScope}
                onChange={(e) => setSubServiceScope(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              />
            </label>
            <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
              <span>{copy.subprocessors.form.jurisdictionLabel}</span>
              <select
                name="subJurisdiction"
                value={subJurisdiction}
                onChange={(e) => setSubJurisdiction(e.target.value as JurisdictionCode)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              >
                {JURISDICTION_CODES.map((jur) => (
                  <option key={jur} value={jur}>
                    {copy.jurisdictions[jur]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
              <span>{copy.subprocessors.form.effectiveDateLabel}</span>
              <input
                name="plannedEffectiveDate"
                type="date"
                value={subEffectiveDate}
                onChange={(e) => setSubEffectiveDate(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              />
            </label>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="submit"
              data-subprocessor-action="save-draft"
              disabled={!canWrite}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-45"
            >
              {copy.subprocessors.saveDraftButton}
            </button>
            <button
              type="button"
              data-subprocessor-action="request-publish-notice"
              disabled={!canWrite}
              onClick={() => handleSubprocessorIntent('PUBLISH_NOTICE')}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:pointer-events-none disabled:opacity-45"
            >
              {copy.subprocessors.publishNoticeButton}
            </button>
          </div>
        </form>

        {showDesktopTable ? (
          <div className={`${desktopContainerClass} overflow-x-auto rounded-[var(--radius-control)] border border-line`}>
            <table data-table="subprocessors" className="w-full min-w-0 border-collapse text-left text-sm">
              <caption className="sr-only">{copy.subprocessors.caption}</caption>
              <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                <tr>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.subprocessors.cols.vendor}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.subprocessors.cols.jurisdiction}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.subprocessors.cols.effectiveDate}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.subprocessors.cols.status}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.subprocessors.cols.actions}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filtered.subprocessors.map((item) => {
                  const statusTone =
                    item.status === 'ACTIVE' ? 'bg-ok-soft text-ok' : item.status === 'NOTICE_PUBLISHED' ? 'bg-info-soft text-info' : 'bg-warn-soft text-warn'
                  const activationLocked = !canWrite || item.status === 'NOTICE_HOLD' || item.status === 'ACTIVE'
                  return (
                    <tr key={item.safeKey} data-subprocessor-row={item.safeKey} className="align-top">
                      <td className="px-3 py-3">
                        <div className="font-medium text-ink [overflow-wrap:anywhere]">{item.vendorName}</div>
                        <div className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                          {item.shortRef} · {localizeText(item.serviceScope)}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-xs text-ink">{copy.jurisdictions[item.jurisdiction]}</td>
                      <td className="px-3 py-3 text-xs tabular-nums text-ink">
                        <div>{item.plannedEffectiveDate}</div>
                        <div className="text-ink-muted">
                          {item.leadCalendarDays} {copy.subprocessors.daysUnit}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-xs">
                        <span className={`inline-flex rounded-full px-2.5 py-0.5 font-medium ${statusTone}`}>{copy.subprocessors.statuses[item.status]}</span>
                        {item.status === 'NOTICE_PUBLISHED' && item.publicStatusReceiptRef ? (
                          <div className="mt-1 text-ink-muted">
                            {copy.subprocessors.receiptPrefix}{' '}
                            <span data-public-status-receipt={item.publicStatusReceiptRef} className="font-medium text-ink">
                              {item.publicStatusReceiptRef}
                            </span>
                            {item.noticePublishedAtUtc8 ? ` · ${item.noticePublishedAtUtc8}` : ''}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            data-subprocessor-activate={item.safeKey}
                            data-subprocessor-status={item.status}
                            disabled={activationLocked}
                            onClick={() => loadSubprocessorIntoForm(item)}
                            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-45"
                          >
                            {item.status === 'NOTICE_HOLD' ? copy.subprocessors.activateLockedLabel : copy.subprocessors.activateButtonLabel}
                          </button>
                          <button
                            type="button"
                            data-subprocessor-edit={item.safeKey}
                            disabled={!canWrite}
                            onClick={() => loadSubprocessorIntoForm(item)}
                            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-45"
                          >
                            {copy.subprocessors.editRowButton}
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : null}

        {showMobileCards ? (
          <div className={`${mobileContainerClass} space-y-3`}>
            {filtered.subprocessors.map((item) => (
              <article
                key={item.safeKey}
                data-mobile-card="subprocessor-item"
                className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink [overflow-wrap:anywhere]">{item.vendorName}</span>
                  <span className="text-xs text-ink-muted">{item.plannedEffectiveDate}</span>
                </div>
                <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{localizeText(item.serviceScope)}</p>
                <div className="text-xs font-medium text-ink">{copy.subprocessors.statuses[item.status]}</div>
              </article>
            ))}
          </div>
        ) : null}
      </section>

      {/* 三、各辖区税务与开票主体配置（FINANCE_OPS 核定硬门禁） */}
      <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink">{copy.tax.heading}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.tax.description}</p>
        </div>

        {taxGateError ? (
          <div
            role="alert"
            data-tax-gate="blocked"
            data-error-code={taxGateError}
            className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-danger bg-danger-soft px-4 py-3 text-danger"
          >
            <p className="type-body-strong [overflow-wrap:anywhere]">
              {taxGateError === 'finance_approval_required' ? copy.tax.blockedTitle : copy.errors[taxGateError]}
            </p>
            {taxGateError === 'finance_approval_required' ? <p className="text-xs [overflow-wrap:anywhere]">{copy.tax.blockedBody}</p> : null}
          </div>
        ) : null}

        <form data-tax-form onSubmit={handleTaxFormSubmit} className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <h3 className="type-h3 text-ink">{copy.tax.form.heading}</h3>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
              <span>{copy.tax.form.jurisdictionLabel}</span>
              <select
                name="taxJurisdiction"
                value={taxJurisdiction}
                onChange={(e) => setTaxJurisdiction(e.target.value as JurisdictionCode)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              >
                {JURISDICTION_CODES.map((jur) => (
                  <option key={jur} value={jur}>
                    {copy.jurisdictions[jur]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
              <span>{copy.tax.form.legalEntityLabel}</span>
              <input
                name="legalEntityName"
                type="text"
                value={taxLegalEntity}
                onChange={(e) => setTaxLegalEntity(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              />
            </label>
            <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
              <span>{copy.tax.form.taxSchemeLabel}</span>
              <input
                name="taxSchemeLabel"
                type="text"
                value={taxScheme}
                onChange={(e) => setTaxScheme(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              />
            </label>
            <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
              <span>{copy.tax.form.regNumberLabel}</span>
              <input
                name="registrationNumber"
                type="text"
                value={taxRegNumber}
                onChange={(e) => setTaxRegNumber(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              />
            </label>
            <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
              <span>{copy.tax.form.invoicePrefixLabel}</span>
              <input
                name="invoicePrefix"
                type="text"
                value={taxInvoicePrefix}
                onChange={(e) => setTaxInvoicePrefix(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              />
            </label>
            <label className="flex min-h-11 items-center gap-2.5 pt-4 text-xs font-medium text-ink">
              <input
                name="enableImmediately"
                type="checkbox"
                checked={taxEnableImmediately}
                onChange={(e) => setTaxEnableImmediately(e.target.checked)}
                className="size-4 accent-brand"
              />
              <span>{copy.tax.form.enableImmediatelyLabel}</span>
            </label>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={!canWrite}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:pointer-events-none disabled:opacity-45"
            >
              {copy.tax.form.submitDraftButton}
            </button>
          </div>
        </form>

        {showDesktopTable ? (
          <div className={`${desktopContainerClass} overflow-x-auto rounded-[var(--radius-control)] border border-line`}>
            <table data-table="tax-configs" className="w-full min-w-0 border-collapse text-left text-sm">
              <caption className="sr-only">{copy.tax.caption}</caption>
              <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                <tr>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.tax.cols.entity}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.tax.cols.scheme}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.tax.cols.prefix}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.tax.cols.financeStatus}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.tax.cols.enableControl}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filtered.taxConfigs.map((item) => (
                  <tr key={item.safeKey} data-tax-row={item.safeKey} className="align-top">
                    <td className="px-3 py-3">
                      <div className="font-medium text-ink [overflow-wrap:anywhere]">{item.legalEntityName}</div>
                      <div className="text-xs text-ink-muted">
                        {item.shortRef} · {copy.jurisdictions[item.jurisdiction]}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-xs text-ink">
                      <div>{item.taxSchemeLabel}</div>
                      <div className="text-ink-muted">{item.registrationNumber}</div>
                    </td>
                    <td className="px-3 py-3 text-xs font-medium text-ink">{item.invoicePrefix}</td>
                    <td className="px-3 py-3 text-xs">
                      {!item.financeApproved ? (
                        <span data-tax-hold-state="pending_finance" className="inline-flex rounded-full bg-warn-soft px-2.5 py-0.5 font-medium text-warn">
                          {copy.tax.financeHoldBadge}
                        </span>
                      ) : item.enabled ? (
                        <span className="inline-flex rounded-full bg-ok-soft px-2.5 py-0.5 font-medium text-ok">{copy.tax.activeBadge}</span>
                      ) : (
                        <span className="inline-flex rounded-full bg-info-soft px-2.5 py-0.5 font-medium text-info">{copy.tax.financeApprovedBadge}</span>
                      )}
                      {item.financeApprovedByLabel ? (
                        <div className="mt-1 text-ink-muted">
                          {item.financeApprovedByLabel}
                          {item.financeApprovedAtUtc8 ? ` · ${item.financeApprovedAtUtc8}` : ''}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={item.enabled}
                          data-tax-enable-switch={item.safeKey}
                          disabled={!canWrite || !item.financeApproved}
                          onClick={() => {
                            openConfirmDialog({
                              kind: 'TOGGLE_ENABLE_TAX',
                              summaryLabel: `${item.legalEntityName} (${item.jurisdiction})`,
                              idempotencyKey: nextIdempotencyKey(`idem-tax-enable-${item.safeKey}`),
                              targetSafeKey: item.safeKey,
                            })
                          }}
                          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-45"
                        >
                          {!item.financeApproved ? copy.tax.enableSwitchLocked : item.enabled ? copy.tax.enableSwitchOn : copy.tax.enableSwitchOff}
                        </button>
                        <button
                          type="button"
                          data-tax-finance-approve={item.safeKey}
                          disabled={!canApproveFinance || item.financeApproved}
                          onClick={() => {
                            openConfirmDialog({
                              kind: 'FINANCE_APPROVE_TAX',
                              summaryLabel: `${item.legalEntityName} (${item.jurisdiction})`,
                              idempotencyKey: nextIdempotencyKey(`idem-tax-approve-${item.safeKey}`),
                              targetSafeKey: item.safeKey,
                            })
                          }}
                          className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-3 py-1.5 text-xs font-medium text-on-brand hover:bg-brand-strong disabled:pointer-events-none disabled:opacity-45"
                        >
                          {copy.tax.financeApproveButton}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {showMobileCards ? (
          <div className={`${mobileContainerClass} space-y-3`}>
            {filtered.taxConfigs.map((item) => (
              <article
                key={item.safeKey}
                data-mobile-card="tax-item"
                className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink [overflow-wrap:anywhere]">{item.legalEntityName}</span>
                  <span className="text-xs text-ink-muted">{item.taxSchemeLabel}</span>
                </div>
                <div className="text-xs text-ink">
                  {!item.financeApproved ? copy.tax.financeHoldBadge : item.enabled ? copy.tax.activeBadge : copy.tax.financeApprovedBadge}
                </div>
              </article>
            ))}
          </div>
        ) : null}
      </section>

      {/* 四、条款与同意版本对照表（未定稿诚实标注「草案待审定」） */}
      <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink">{copy.policies.heading}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.policies.description}</p>
        </div>

        <form data-policy-form onSubmit={handlePolicyFormSubmit} className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <h3 className="type-h3 text-ink">{copy.policies.form.heading}</h3>
          {policyFormError ? (
            <div role="alert" data-error-code={policyFormError} className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
              {copy.errors[policyFormError]}
            </div>
          ) : null}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
              <span>{copy.policies.form.docTypeLabel}</span>
              <select
                name="documentType"
                value={policyDocType}
                onChange={(e) => setPolicyDocType(e.target.value as PolicyDocumentType)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              >
                {POLICY_DOCUMENT_TYPES.map((dt) => (
                  <option key={dt} value={dt}>
                    {copy.policies.docTypes[dt]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
              <span>{copy.policies.form.docTitleLabel}</span>
              <input
                name="documentTitle"
                type="text"
                value={policyTitle}
                onChange={(e) => setPolicyTitle(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              />
            </label>
            <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
              <span>{copy.policies.form.versionTagLabel}</span>
              <input
                name="versionTag"
                type="text"
                value={policyVersionTag}
                onChange={(e) => setPolicyVersionTag(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              />
            </label>
            <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
              <span>{copy.policies.form.scopeSummaryLabel}</span>
              <input
                name="consentScopeSummary"
                type="text"
                value={policyScopeSummary}
                onChange={(e) => setPolicyScopeSummary(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              />
            </label>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={!canWrite}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:pointer-events-none disabled:opacity-45"
            >
              {copy.policies.form.submitButton}
            </button>
          </div>
        </form>

        {showDesktopTable ? (
          <div className={`${desktopContainerClass} overflow-x-auto rounded-[var(--radius-control)] border border-line`}>
            <table data-table="policy-versions" className="w-full min-w-0 border-collapse text-left text-sm">
              <caption className="sr-only">{copy.policies.caption}</caption>
              <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                <tr>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.policies.cols.document}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.policies.cols.version}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.policies.cols.scope}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.policies.cols.status}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.policies.cols.effectiveAt}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filtered.policyVersions.map((item) => (
                  <tr key={item.safeKey} data-policy-row={item.safeKey} className="align-top">
                    <td className="px-3 py-3">
                      <div className="font-medium text-ink [overflow-wrap:anywhere]">{localizeText(item.documentTitle)}</div>
                      <div className="text-xs text-ink-muted">
                        {item.shortRef} · {copy.policies.docTypes[item.documentType]}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-xs font-medium text-ink">{item.versionTag}</td>
                    <td className="px-3 py-3 text-xs text-ink [overflow-wrap:anywhere]">{localizeText(item.consentScopeSummary)}</td>
                    <td className="px-3 py-3 text-xs">
                      {item.legalFinalized ? (
                        <span className="inline-flex rounded-full bg-ok-soft px-2.5 py-0.5 font-medium text-ok">{copy.policies.effectiveBadge}</span>
                      ) : (
                        <span data-policy-degraded="draft" className="inline-flex rounded-full bg-warn-soft px-2.5 py-0.5 font-medium text-warn">
                          {copy.policies.draftDegradedBadge}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-xs text-ink-muted">
                      {item.legalFinalized && item.effectiveAtUtc8 ? (
                        <div>
                          <div className="text-ink">{item.effectiveAtUtc8}</div>
                          <div>{item.legalDigestRef}</div>
                        </div>
                      ) : (
                        <div>
                          <div>—</div>
                          <div className="[overflow-wrap:anywhere]">{copy.policies.pendingLegalTextNotice}</div>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {showMobileCards ? (
          <div className={`${mobileContainerClass} space-y-3`}>
            {filtered.policyVersions.map((item) => (
              <article
                key={item.safeKey}
                data-mobile-card="policy-item"
                className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink [overflow-wrap:anywhere]">{localizeText(item.documentTitle)}</span>
                  <span className="text-xs font-medium text-ink">{item.versionTag}</span>
                </div>
                <div className="text-xs text-warn">{item.legalFinalized ? copy.policies.effectiveBadge : copy.policies.draftDegradedBadge}</div>
              </article>
            ))}
          </div>
        ) : null}
      </section>

      {/* 五、公开合规联系方式登记（数据保护官 / 安全响应 / 法务合规三角色强制区分与独立校验） */}
      <section
        data-section="compliance-contacts"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink">{copy.contacts.heading}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.contacts.description}</p>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {COMPLIANCE_CONTACT_ROLES.map((role) => {
            const committed = snapshot.complianceContacts.find((c) => c.role === role)
            const draft = contactDrafts[role]
            const roleErr = contactErrors[role]
            return (
              <article key={role} data-contact-role={role} className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <div className="space-y-1">
                  <span className="inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{copy.contacts.roles[role].badge}</span>
                  <h3 className="type-h3 text-ink">{copy.contacts.roles[role].title}</h3>
                  {committed ? (
                    <p className="text-xs text-ink-muted">
                      {committed.shortRef} · {copy.contacts.updatedAtPrefix} {committed.updatedAtUtc8}
                    </p>
                  ) : null}
                </div>

                {roleErr ? (
                  <div
                    role="alert"
                    data-error-code={roleErr.errorCode}
                    className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger [overflow-wrap:anywhere]"
                  >
                    {copy.errors[roleErr.errorCode]}
                  </div>
                ) : null}

                <form onSubmit={(e) => handleContactRoleSubmit(e, role)} className="space-y-3">
                  <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
                    <span>{copy.contacts.emailLabel}</span>
                    <input
                      type="email"
                      data-contact-email={role}
                      aria-invalid={roleErr?.field === 'email' ? 'true' : undefined}
                      value={draft.email}
                      onChange={(e) =>
                        setContactDrafts((prev) => ({
                          ...prev,
                          [role]: { ...prev[role], email: e.target.value },
                        }))
                      }
                      className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                    />
                  </label>
                  <label className="block min-w-0 space-y-1 text-xs font-medium text-ink">
                    <span>{copy.contacts.noteLabel}</span>
                    <textarea
                      rows={3}
                      data-contact-note={role}
                      aria-invalid={roleErr?.field === 'responseNote' ? 'true' : undefined}
                      value={draft.responseNote}
                      onChange={(e) =>
                        setContactDrafts((prev) => ({
                          ...prev,
                          [role]: { ...prev[role], responseNote: e.target.value },
                        }))
                      }
                      className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                    />
                  </label>
                  <button
                    type="submit"
                    data-contact-save={role}
                    disabled={!canWrite}
                    className="ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-xs font-medium text-ink hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-45"
                  >
                    {copy.contacts.saveRoleButton}
                  </button>
                </form>
              </article>
            )
          })}
        </div>
      </section>

      {/* 六、统一合规配置变更审计台账 */}
      <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink">{copy.audit.heading}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.audit.description}</p>
        </div>

        {showDesktopTable ? (
          <div className={`${desktopContainerClass} overflow-x-auto rounded-[var(--radius-control)] border border-line`}>
            <table data-table="compliance-audit" className="w-full min-w-0 border-collapse text-left text-sm">
              <caption className="sr-only">{copy.audit.caption}</caption>
              <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                <tr>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.audit.cols.auditRef}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.audit.cols.target}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.audit.cols.operator}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.audit.cols.reason}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.audit.cols.summary}
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    {copy.audit.cols.createdAt}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {snapshot.auditLog.map((entry) => (
                  <tr key={entry.auditRef} className="align-top text-xs">
                    <td className="px-3 py-3">
                      <div className="font-medium text-ink">{entry.auditRef}</div>
                      <span
                        data-audit-action-type={entry.actionType}
                        className="mt-1 inline-flex rounded-full bg-surface-muted px-2 py-0.5 font-mono text-[11px] text-ink-muted"
                      >
                        {entry.actionType}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-ink">
                      <div>{copy.audit.domains[entry.targetDomain]}</div>
                      <div className="text-ink-muted">{entry.targetShortRef}</div>
                    </td>
                    <td className="px-3 py-3 text-ink">{entry.operatorLabel}</td>
                    <td className="px-3 py-3 text-ink [overflow-wrap:anywhere]">{localizeText(entry.reason)}</td>
                    <td className="px-3 py-3 text-ink-muted [overflow-wrap:anywhere]">{localizeText(entry.summary)}</td>
                    <td className="px-3 py-3 tabular-nums text-ink-muted">{entry.createdAtUtc8}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {showMobileCards ? (
          <div className={`${mobileContainerClass} space-y-3`}>
            {snapshot.auditLog.map((entry) => (
              <article
                key={entry.auditRef}
                data-mobile-card="audit-item"
                className="min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink">{entry.auditRef}</span>
                  <span data-audit-action-type={entry.actionType} className="font-mono text-ink-muted">
                    {entry.actionType}
                  </span>
                </div>
                <p className="text-ink [overflow-wrap:anywhere]">{localizeText(entry.reason)}</p>
                <p className="text-ink-muted [overflow-wrap:anywhere]">
                  {entry.operatorLabel} · {entry.createdAtUtc8}
                </p>
              </article>
            ))}
          </div>
        ) : null}
      </section>

      {/* 原生模态 <dialog> 审计确认弹窗（必填原因 >= 4 字） */}
      <ComplianceRegistryDialog
        id="compliance-confirm-dialog"
        open={pendingConfirm !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            confirmSubmittingLockRef.current = false
            setPendingConfirm(null)
            setConfirmReasonError(null)
          }
        }}
        title={copy.dialog.confirmTitle}
        description={copy.dialog.confirmDescription}
        closeLabel={copy.dialog.closeLabel}
        viewportMode={viewportMode}
      >
        <form data-confirm-audit-form onSubmit={handleConfirmAuditSubmit} className="space-y-4">
          {pendingConfirm ? (
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-ink [overflow-wrap:anywhere]">
              <span className="font-medium text-ink-muted">{copy.dialog.pendingSummaryPrefix}</span> {pendingConfirm.summaryLabel}
            </div>
          ) : null}

          {confirmReasonError ? (
            <div
              role="alert"
              data-confirm-reason-error
              data-error-code={confirmReasonError}
              className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger [overflow-wrap:anywhere]"
            >
              {copy.errors[confirmReasonError]}
            </div>
          ) : null}

          <div className="min-w-0 space-y-1.5">
            <label htmlFor={confirmReasonId} className="block text-xs font-medium text-ink">
              {copy.dialog.reasonLabel}
            </label>
            <textarea
              id={confirmReasonId}
              ref={confirmReasonRef}
              name="changeReason"
              data-confirm-reason-input
              rows={3}
              minLength={MIN_CHANGE_REASON_LENGTH}
              aria-invalid={confirmReasonError ? 'true' : undefined}
              value={changeReason}
              placeholder={copy.dialog.reasonPlaceholder}
              onChange={(e) => {
                setChangeReason(e.target.value)
                if (confirmReasonError) setConfirmReasonError(null)
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                confirmSubmittingLockRef.current = false
                setPendingConfirm(null)
                setConfirmReasonError(null)
              }}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.dialog.cancelButton}
            </button>
            <button
              type="submit"
              data-confirm-submit-button
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.dialog.confirmButton}
            </button>
          </div>
        </form>
      </ComplianceRegistryDialog>
    </div>
  )
}
