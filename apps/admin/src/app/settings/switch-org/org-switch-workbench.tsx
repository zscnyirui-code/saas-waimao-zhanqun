'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { KybDraftCleanup } from '@/components/kyb-draft-cleanup'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonLine } from '@/components/ui/skeleton'
import { useToast } from '@/components/ui/toast-viewport'
import { DraftGuardDialog } from './draft-guard-dialog'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  applyOrgSwitchSuccess,
  buildDefaultOrgSwitchSnapshot,
  type CrossTenantPurgeResult,
  classifySwitchOrgError,
  createCleanTenantResidualState,
  deriveRoleCapabilities,
  detectStoredUnsavedDrafts,
  executeCrossTenantResidualPurge,
  normalizeOrgsListPayload,
  type OrgRole,
  type OrgSiteStatus,
  type OrgSwitchSnapshot,
  type RoleCapabilities,
  type SwitchOrgFailureReason,
  shouldRenderOrgSwitchList,
  type TenantResidualState,
  type WorkspaceOrgRecord,
} from './org-switch-model'

export interface OrgSwitchWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: OrgSwitchSnapshot
  readonly initialResidualState?: Partial<TenantResidualState>
  readonly autoFetch?: boolean
  readonly signOutAction?: () => void | Promise<void>
  readonly onSwitchCompleted?: (result: {
    readonly snapshot: OrgSwitchSnapshot
    readonly capabilities: RoleCapabilities
    readonly purgeResult: CrossTenantPurgeResult
  }) => void
}

interface SwitchErrorState {
  readonly reason: SwitchOrgFailureReason
  readonly message: string
}

export function OrgSwitchWorkbench({
  locale,
  initialSnapshot,
  initialResidualState,
  autoFetch = true,
  signOutAction,
  onSwitchCompleted,
}: OrgSwitchWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const { pushToast } = useToast()
  const runtimeFetch = typeof fetch === 'function' ? fetch : undefined

  const [snapshot, setSnapshot] = useState<OrgSwitchSnapshot>(() => initialSnapshot ?? buildDefaultOrgSwitchSnapshot())
  const [residualState, setResidualState] = useState<TenantResidualState>(() => createCleanTenantResidualState(initialResidualState))
  const [loading, setLoading] = useState<boolean>(() => Boolean(autoFetch && runtimeFetch))
  const [loadError, setLoadError] = useState(false)

  const [switchingOrgCode, setSwitchingOrgCode] = useState<string | null>(null)
  const [pendingSwitchTarget, setPendingSwitchTarget] = useState<WorkspaceOrgRecord | null>(null)
  const [pendingDraftLabel, setPendingDraftLabel] = useState<string | null>(null)
  const [switchError, setSwitchError] = useState<SwitchErrorState | null>(null)
  const [switchReceipt, setSwitchReceipt] = useState<string | null>(null)

  const reqSeqRef = useRef(0)
  const snapshotRef = useRef<OrgSwitchSnapshot>(snapshot)
  snapshotRef.current = snapshot
  const activeTriggerRef = useRef<HTMLElement | null>(null)

  const activeWorkspace = useMemo<WorkspaceOrgRecord>(() => {
    return (
      snapshot.organizations.find((org) => org.isCurrent) ??
      snapshot.organizations.find((org) => org.orgCode === snapshot.activeOrgCode) ??
      snapshot.organizations[0] ?? {
        orgCode: snapshot.activeOrgCode,
        name: '',
        slug: snapshot.activeOrgCode.toLowerCase(),
        role: 'owner',
        siteStatus: 'live',
        isCurrent: true,
      }
    )
  }, [snapshot])

  const activeCapabilities = useMemo<RoleCapabilities>(() => deriveRoleCapabilities(activeWorkspace.role), [activeWorkspace.role])
  const showSwitchList = useMemo<boolean>(() => shouldRenderOrgSwitchList(snapshot.organizations), [snapshot.organizations])

  const resolveRoleLabel = useCallback(
    (role: OrgRole): string => {
      return copy.roles[role]
    },
    [copy.roles],
  )

  const resolveSiteStatusLabel = useCallback(
    (status: OrgSiteStatus): string => {
      return copy.siteStatuses[status]
    },
    [copy.siteStatuses],
  )

  const resolveSwitchErrorMessage = useCallback(
    (reason: SwitchOrgFailureReason): string => {
      if (reason === 'member_removed_403') return copy.switchFeedback.errorMemberRemoved403
      if (reason === 'tenant_frozen_423') return copy.switchFeedback.errorTenantFrozen423
      if (reason === 'unconnected_501') return copy.switchFeedback.errorUnconnected501
      return copy.switchFeedback.errorNetwork500
    },
    [copy.switchFeedback],
  )

  const loadOrganizations = useCallback(async () => {
    if (!runtimeFetch) {
      setLoading(false)
      return
    }
    reqSeqRef.current += 1
    const seq = reqSeqRef.current
    setLoading(true)
    setLoadError(false)

    try {
      const res = await runtimeFetch('/api/auth/orgs', { method: 'GET', cache: 'no-store' })
      if (seq !== reqSeqRef.current) return

      if (res.status === 404 || res.status === 501) {
        setSnapshot((prev) => ({ ...prev, backendConnected: false }))
        setLoadError(false)
        return
      }
      if (!res.ok) {
        setLoadError(true)
        return
      }

      const parsed = normalizeOrgsListPayload(await res.json(), snapshotRef.current)
      if (seq !== reqSeqRef.current) return
      if (!parsed.ok) {
        setLoadError(true)
        return
      }

      setSnapshot(parsed.snapshot)
      if (parsed.residualPatch) {
        setResidualState((prev) => createCleanTenantResidualState({ ...prev, ...parsed.residualPatch }))
      }
      setLoadError(false)
    } catch {
      if (seq !== reqSeqRef.current) return
      setLoadError(true)
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false)
      }
    }
  }, [runtimeFetch])

  useEffect(() => {
    if (!autoFetch) return
    void loadOrganizations()
  }, [autoFetch, loadOrganizations])

  const executeSwitchOrg = useCallback(
    async (target: WorkspaceOrgRecord) => {
      if (!runtimeFetch || target.isCurrent) return
      setSwitchingOrgCode(target.orgCode)
      setSwitchError(null)
      setSwitchReceipt(null)

      try {
        const res = await runtimeFetch('/api/auth/switch-org', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(typeof window !== 'undefined' ? { Origin: window.location.origin } : {}),
          },
          cache: 'no-store',
          body: JSON.stringify({ targetOrgCode: target.orgCode }),
        })

        if (!res.ok) {
          const reason = classifySwitchOrgError(res.status)
          setPendingSwitchTarget(null)
          setPendingDraftLabel(null)
          setSwitchError({
            reason,
            message: resolveSwitchErrorMessage(reason),
          })
          return
        }

        let responsePayload: unknown = null
        try {
          responsePayload = await res.json()
        } catch {
          responsePayload = null
        }

        // 换签成功后立即执行跨租户残留清零钩子：清理旧租户本地缓存键、通知未读数、已选站点头像、未保存草稿与临时筛选状态
        const purgeResult = executeCrossTenantResidualPurge({
          localStorage: typeof window !== 'undefined' ? window.localStorage : null,
          sessionStorage: typeof window !== 'undefined' ? window.sessionStorage : null,
        })

        const nextSnapshot = applyOrgSwitchSuccess(snapshotRef.current, target.orgCode, responsePayload)
        const switchedOrg =
          nextSnapshot.organizations.find((item) => item.orgCode === target.orgCode) ?? nextSnapshot.organizations.find((item) => item.isCurrent) ?? target
        const nextCapabilities = deriveRoleCapabilities(switchedOrg.role)

        setSnapshot(nextSnapshot)
        setResidualState(purgeResult.nextResidualState)
        setPendingSwitchTarget(null)
        setPendingDraftLabel(null)

        const displayTargetName = switchedOrg.name || copy.currentWorkspace.defaultWorkspaceName
        const receiptText = `${copy.switchFeedback.successDetailPrefix} ${displayTargetName} (${switchedOrg.orgCode}) · ${resolveRoleLabel(switchedOrg.role)}. ${copy.switchFeedback.successPurgeSuffix}`
        setSwitchReceipt(receiptText)
        pushToast({ tone: 'success', message: `${copy.switchFeedback.successTitle}: ${displayTargetName}` })

        onSwitchCompleted?.({
          snapshot: nextSnapshot,
          capabilities: nextCapabilities,
          purgeResult,
        })
      } catch {
        setPendingSwitchTarget(null)
        setPendingDraftLabel(null)
        setSwitchError({
          reason: 'network_or_server_500',
          message: resolveSwitchErrorMessage('network_or_server_500'),
        })
      } finally {
        setSwitchingOrgCode(null)
      }
    },
    [
      copy.currentWorkspace.defaultWorkspaceName,
      copy.switchFeedback.successDetailPrefix,
      copy.switchFeedback.successPurgeSuffix,
      copy.switchFeedback.successTitle,
      onSwitchCompleted,
      pushToast,
      resolveRoleLabel,
      resolveSwitchErrorMessage,
      runtimeFetch,
    ],
  )

  const handleRequestSwitch = useCallback(
    (target: WorkspaceOrgRecord, triggerEl: HTMLButtonElement) => {
      if (target.isCurrent || switchingOrgCode !== null) return
      activeTriggerRef.current = triggerEl
      setSwitchError(null)

      const storedDraftKeys =
        typeof window !== 'undefined'
          ? detectStoredUnsavedDrafts({
              localStorage: window.localStorage,
              sessionStorage: window.sessionStorage,
            })
          : []
      const hasUnsavedDraft = residualState.hasUnsavedDraft || storedDraftKeys.length > 0

      if (hasUnsavedDraft) {
        const draftSummary = residualState.unsavedDraftLabel || (storedDraftKeys.length > 0 ? storedDraftKeys.join(', ') : null)
        setPendingDraftLabel(draftSummary)
        setPendingSwitchTarget(target)
        return
      }

      void executeSwitchOrg(target)
    },
    [executeSwitchOrg, residualState.hasUnsavedDraft, residualState.unsavedDraftLabel, switchingOrgCode],
  )

  const activeWorkspaceDisplayName = activeWorkspace.name.trim() || copy.currentWorkspace.defaultWorkspaceName
  const accountDisplayName = snapshot.accountName.trim() || copy.accountMenu.defaultAccountName
  const accountDisplayEmail = snapshot.accountEmail.trim() || copy.accountMenu.defaultAccountEmail

  return (
    <div data-workbench="org-switch" className="min-w-0 space-y-6">
      {loading ? (
        <section
          data-slot="org-switch-loading"
          aria-busy="true"
          aria-label={copy.loading.title}
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <p role="status" className="sr-only">
            {copy.loading.title}
          </p>
          <SkeletonLine className="h-6 w-56 max-w-full motion-reduce:animate-none" />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <SkeletonCard lines={4} label={copy.loading.label} className="min-w-0 motion-reduce:animate-none" />
            <SkeletonCard lines={4} label={copy.loading.label} className="min-w-0 motion-reduce:animate-none" />
          </div>
        </section>
      ) : null}

      {!loading && !snapshot.backendConnected && !loadError ? (
        <div
          role="status"
          data-slot="orgs-backend-pending"
          className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-4 py-3 text-sm text-ink"
        >
          <p className="font-medium text-warn [overflow-wrap:anywhere]">{copy.backendPending.title}</p>
          <p className="mt-1 text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">{copy.backendPending.body}</p>
        </div>
      ) : null}

      {!loading && loadError ? (
        <div
          role="alert"
          data-slot="orgs-load-error"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-medium [overflow-wrap:anywhere]">{copy.loadError.title}</p>
            <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.loadError.body}</p>
          </div>
          <Button type="button" variant="outline" data-action="retry-load-orgs" onClick={() => void loadOrganizations()} className="min-h-11">
            {copy.loadError.retryButton}
          </Button>
        </div>
      ) : null}

      {switchError ? (
        <div
          role="alert"
          data-slot="switch-error-alert"
          data-failure-reason={switchError.reason}
          className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm font-medium text-danger [overflow-wrap:anywhere]"
        >
          {switchError.message}
        </div>
      ) : null}

      {switchReceipt ? (
        <div
          role="status"
          data-slot="switch-success-receipt"
          className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-4 py-3 text-sm font-medium text-ok [overflow-wrap:anywhere]"
        >
          {switchReceipt}
        </div>
      ) : null}

      <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {/* 当前活跃工作区与角色权限即时摘要 */}
        <section
          data-slot="current-workspace-card"
          aria-labelledby="current-workspace-heading"
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-[1_1_16rem] space-y-1">
              <p className="text-xs font-medium text-ink-muted">{copy.currentWorkspace.sectionHeading}</p>
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="current-workspace-heading" data-slot="active-workspace-name" className="type-h2 text-ink [overflow-wrap:anywhere]">
                  {activeWorkspaceDisplayName}
                </h2>
                <span data-slot="active-workspace-code" className="rounded bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted">
                  {activeWorkspace.orgCode}
                </span>
                <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-ok/25 bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">
                  {copy.currentWorkspace.activeBadge}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span
                data-slot="active-role-badge"
                data-active-role={activeWorkspace.role}
                className="inline-flex items-center rounded-[var(--radius-pill)] border border-brand/30 bg-surface-muted px-2.5 py-1 text-xs font-semibold text-ink"
              >
                {copy.currentWorkspace.roleLabel}: {resolveRoleLabel(activeWorkspace.role)}
              </span>
              <span
                data-slot="active-site-status"
                data-site-status={activeWorkspace.siteStatus}
                className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-1 text-xs font-medium ${
                  activeWorkspace.siteStatus === 'frozen'
                    ? 'border-danger/30 bg-danger-soft text-danger'
                    : activeWorkspace.siteStatus === 'draft'
                      ? 'border-warn/25 bg-warn-soft/60 text-warn'
                      : 'border-ok/25 bg-ok-soft text-ok'
                }`}
              >
                {copy.currentWorkspace.siteStatusLabel}: {resolveSiteStatusLabel(activeWorkspace.siteStatus)}
              </span>
            </div>
          </div>

          {/* 基于当前活跃组织角色即时重载权限徽标与管理写入口 */}
          <div
            data-slot="role-capabilities-panel"
            hidden={!activeCapabilities.isReadOnlyViewer && !activeCapabilities.canEditSiteAndCatalog}
            className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-muted">{copy.currentWorkspace.quickManageHeading}</span>
              {activeCapabilities.isReadOnlyViewer ? (
                <span
                  data-slot="workspace-readonly-badge"
                  className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 text-xs font-medium text-ink-muted"
                >
                  {copy.currentWorkspace.readOnlyBadge}
                </span>
              ) : activeCapabilities.canEditSiteAndCatalog ? (
                <span
                  data-slot="workspace-write-badge"
                  className="inline-flex items-center rounded-[var(--radius-pill)] border border-ok/25 bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok"
                >
                  {copy.currentWorkspace.writeCapableBadge}
                </span>
              ) : null}
            </div>

            {activeCapabilities.isReadOnlyViewer ? (
              <p className="text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">{copy.currentWorkspace.readOnlyNotice}</p>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {activeCapabilities.canManageMembers ? (
                  <Button asChild variant="outline" className="min-h-11">
                    <Link href="/settings/members">{copy.currentWorkspace.manageMembersLink}</Link>
                  </Button>
                ) : null}
                {activeCapabilities.canManageWorkspaceSettings ? (
                  <Button asChild variant="outline" className="min-h-11">
                    <Link href="/settings/ownership">{copy.currentWorkspace.manageOwnershipLink}</Link>
                  </Button>
                ) : null}
                {activeCapabilities.canEditSiteAndCatalog ? (
                  <Button asChild variant="outline" className="min-h-11">
                    <Link href="/editor">{copy.currentWorkspace.openSiteEditorLink}</Link>
                  </Button>
                ) : null}
              </div>
            )}
          </div>

          {/* 跨租户本地上下文与残留隔离摘要 */}
          <div data-slot="tenant-context-summary" className="space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <div className="space-y-0.5">
              <h3 className="text-xs font-semibold text-ink">{copy.isolation.heading}</h3>
              <p className="text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">{copy.isolation.description}</p>
            </div>

            {residualState.hasUnsavedDraft ? (
              <p
                role="status"
                data-slot="unsaved-draft-indicator"
                className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-3 py-2 text-xs font-medium text-warn [overflow-wrap:anywhere]"
              >
                {copy.isolation.unsavedDraftBadge}
              </p>
            ) : null}

            <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
              <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                <dt className="text-ink-muted">{copy.isolation.unreadLabel}</dt>
                <dd data-slot="residual-unread-count" className="mt-0.5 font-medium text-ink">
                  {residualState.unreadNotificationsCount && residualState.unreadNotificationsCount > 0
                    ? String(residualState.unreadNotificationsCount)
                    : copy.isolation.unreadEmpty}
                </dd>
              </div>
              <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                <dt className="text-ink-muted">{copy.isolation.siteAvatarLabel}</dt>
                <dd data-slot="residual-site-avatar" className="mt-0.5 font-medium text-ink [overflow-wrap:anywhere]">
                  {residualState.selectedSiteAvatar ?? copy.isolation.siteAvatarEmpty}
                </dd>
              </div>
              <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                <dt className="text-ink-muted">{copy.isolation.filterLabel}</dt>
                <dd data-slot="residual-active-filter" className="mt-0.5 font-medium text-ink [overflow-wrap:anywhere]">
                  {residualState.activeTempFilter ?? copy.isolation.filterEmpty}
                </dd>
              </div>
              <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                <dt className="text-ink-muted">{copy.isolation.cachedInquiriesLabel}</dt>
                <dd data-slot="residual-inquiry-codes" className="mt-0.5 font-mono text-ink [overflow-wrap:anywhere]">
                  {residualState.cachedInquiryCodes.length > 0 ? residualState.cachedInquiryCodes.join(', ') : copy.isolation.cachedInquiriesEmpty}
                </dd>
              </div>
            </dl>
          </div>
        </section>

        {/* 账号身份与安全快捷入口（单组织与多组织均常驻可见） */}
        <section
          data-slot="account-menu-card"
          aria-labelledby="account-menu-heading"
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
        >
          <div className="space-y-1">
            <h2 id="account-menu-heading" className="type-h2 text-ink">
              {copy.accountMenu.heading}
            </h2>
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium text-ink [overflow-wrap:anywhere]">{accountDisplayName}</p>
                <span className="rounded bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted">
                  {copy.accountMenu.accountRefLabel}: {snapshot.accountRef}
                </span>
              </div>
              <p className="mt-1 text-xs text-ink-muted [overflow-wrap:anywhere]">{accountDisplayEmail}</p>
            </div>
          </div>

          <nav aria-label={copy.accountMenu.heading} data-slot="account-menu-actions" className="space-y-2">
            <Button asChild variant="outline" className="min-h-11 w-full justify-between">
              <Link href="/settings/security" data-action="goto-security-settings">
                <span>{copy.accountMenu.securitySettingsLink}</span>
                <Icon name="chevronRight" size={16} />
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11 w-full justify-between">
              <Link href="/settings/devices" data-action="goto-devices-settings">
                <span>{copy.accountMenu.devicesSettingsLink}</span>
                <Icon name="chevronRight" size={16} />
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11 w-full justify-between">
              <Link href="/settings" data-action="goto-account-settings">
                <span>{copy.accountMenu.accountSettingsLink}</span>
                <Icon name="chevronRight" size={16} />
              </Link>
            </Button>

            {signOutAction ? (
              <form action={signOutAction} className="pt-1">
                <KybDraftCleanup />
                <Button type="submit" variant="outline" data-action="sign-out" className="min-h-11 w-full justify-center gap-2 text-danger">
                  <Icon name="logOut" size={16} />
                  <span>{copy.accountMenu.signOutButton}</span>
                </Button>
              </form>
            ) : (
              <div className="pt-1">
                <Button asChild variant="outline" className="min-h-11 w-full justify-center gap-2 text-danger">
                  <Link href="/login" data-action="sign-out">
                    <Icon name="logOut" size={16} />
                    <span>{copy.accountMenu.signOutButton}</span>
                  </Link>
                </Button>
              </div>
            )}
          </nav>
        </section>
      </div>

      {/* 单组织成员严格隐藏组织切换列表与切换按钮；隶属 >=2 个组织工作区时才渲染切换清单 */}
      {showSwitchList ? (
        <section
          data-slot="org-switch-section"
          aria-labelledby="org-switch-list-heading"
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="org-switch-list-heading" className="type-h2 text-ink">
                  {copy.switcher.heading}
                </h2>
                <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                  {copy.switcher.countBadge}: {snapshot.organizations.length}
                </span>
              </div>
              <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{copy.switcher.description}</p>
            </div>
          </div>

          <ul data-slot="org-switch-list" className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
            {snapshot.organizations.map((org) => {
              const isSwitchingThis = switchingOrgCode === org.orgCode
              const displayName = org.name.trim() || copy.currentWorkspace.defaultWorkspaceName

              return (
                <li
                  key={org.orgCode}
                  data-slot="org-switch-item"
                  data-org-code={org.orgCode}
                  aria-current={org.isCurrent ? 'true' : undefined}
                  className="flex min-w-0 flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink [overflow-wrap:anywhere]">{displayName}</span>
                      <span className="rounded bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted">{org.orgCode}</span>
                      <span className="rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 text-xs font-medium text-ink">
                        {resolveRoleLabel(org.role)}
                      </span>
                      <span
                        className={`rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${
                          org.siteStatus === 'frozen'
                            ? 'border-danger/30 bg-danger-soft text-danger'
                            : org.siteStatus === 'draft'
                              ? 'border-warn/25 bg-warn-soft/60 text-warn'
                              : 'border-ok/25 bg-ok-soft text-ok'
                        }`}
                      >
                        {resolveSiteStatusLabel(org.siteStatus)}
                      </span>
                    </div>

                    <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                      {copy.currentWorkspace.workspaceSlugLabel}: <span className="font-mono text-ink">{org.slug}</span>
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center">
                    {org.isCurrent ? (
                      <span
                        data-slot="current-org-indicator"
                        className="inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-3.5 py-2 text-xs font-semibold text-ok"
                      >
                        <Icon name="check" size={14} />
                        <span>{copy.switcher.currentIndicator}</span>
                      </span>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        data-action="switch-org"
                        data-target-org={org.orgCode}
                        disabled={switchingOrgCode !== null}
                        aria-busy={isSwitchingThis ? 'true' : undefined}
                        onClick={(event) => handleRequestSwitch(org, event.currentTarget)}
                        className="min-h-11"
                      >
                        {isSwitchingThis ? copy.switcher.switchingButton : copy.switcher.switchButton}
                      </Button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      ) : (
        <section
          data-slot="single-org-notice"
          aria-labelledby="single-org-heading"
          className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
        >
          <h2 id="single-org-heading" className="text-sm font-semibold text-ink">
            {copy.singleOrg.heading}
          </h2>
          <p className="mt-1 text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{copy.singleOrg.body}</p>
        </section>
      )}

      <DraftGuardDialog
        open={pendingSwitchTarget !== null}
        currentWorkspaceName={activeWorkspaceDisplayName}
        targetWorkspace={pendingSwitchTarget}
        unsavedDraftLabel={pendingDraftLabel}
        submitting={switchingOrgCode !== null}
        copy={copy.draftDialog}
        returnFocusRef={activeTriggerRef}
        onCancel={() => {
          if (switchingOrgCode === null) {
            setPendingSwitchTarget(null)
            setPendingDraftLabel(null)
          }
        }}
        onConfirmDiscardAndSwitch={() => {
          if (pendingSwitchTarget) {
            void executeSwitchOrg(pendingSwitchTarget)
          }
        }}
      />
    </div>
  )
}
