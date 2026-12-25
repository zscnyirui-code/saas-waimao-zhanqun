'use client'

import { useLocale } from 'next-intl'
import { useState } from 'react'
import { detectStoredUnsavedDrafts, executeCrossTenantResidualPurge } from '@/app/settings/switch-org/org-switch-model'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { SwitcherWorkspace } from '@/server/switcher-workspaces'

const COPY = {
  en: { label: 'Switch workspace', failed: 'Could not switch workspace' },
  'zh-CN': { label: '切换工作区', failed: '切换工作区失败' },
} as const

/** A2-05: the top-bar switcher, shown only to people who belong to two or more workspaces. */
export function WorkspaceSwitcher({ workspaces }: { workspaces: readonly SwitcherWorkspace[] }) {
  const copy = useLocale() === 'en' ? COPY.en : COPY['zh-CN']
  const [failed, setFailed] = useState(false)

  const current = workspaces.find((w) => w.isCurrent)
  if (!current || workspaces.length < 2) return null

  const choose = async (orgCode: string): Promise<void> => {
    if (orgCode === current.orgCode) return
    // The settings page asks before it discards an unsaved local draft
    if (detectStoredUnsavedDrafts({ localStorage, sessionStorage }).length > 0) return window.location.assign('/settings/switch-org')
    setFailed(false)
    const res = await fetch('/api/auth/switch-org', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetOrgCode: orgCode }),
    }).catch(() => null)
    if (!res?.ok) return setFailed(true)
    executeCrossTenantResidualPurge({ localStorage, sessionStorage })
    // A full load of the home page: permissions are read again and nothing of the previous workspace stays on screen
    window.location.assign('/')
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className="ui-press-outline min-h-10 min-w-10 max-w-48"
            aria-label={`${copy.label}: ${current.name}`}
            data-workspace-switcher
          >
            <span aria-hidden="true" className="sm:hidden">
              {Array.from(current.name)[0]}
            </span>
            <span aria-hidden="true" className="hidden truncate sm:inline">
              {current.name}
            </span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>{copy.label}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={current.orgCode} onValueChange={choose}>
            {workspaces.map((w) => (
              <DropdownMenuRadioItem key={w.orgCode} value={w.orgCode} disabled={w.frozen}>
                {w.name}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {failed ? (
        <span role="alert" className="text-xs text-danger">
          {copy.failed}
        </span>
      ) : null}
    </>
  )
}
