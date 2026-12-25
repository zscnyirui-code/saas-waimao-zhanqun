'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback } from 'react'
import type { KybSubmissionPayload, KybSubmissionReceipt } from './kyb-model'
import { KybWorkbench } from './kyb-workbench'

export interface KybSubmitClientProps {
  readonly locale: EnabledAdminLocale
  readonly draftStorageKey?: string
}

export function KybSubmitClient({ locale, draftStorageKey }: KybSubmitClientProps) {
  const handleSubmitMaterials = useCallback(async (payload: KybSubmissionPayload): Promise<KybSubmissionReceipt> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (typeof window !== 'undefined' && window.location?.origin) {
      headers.Origin = window.location.origin
    }

    const res = await fetch('/api/merchant/kyb/submissions', {
      method: 'POST',
      headers,
      cache: 'no-store',
      body: JSON.stringify(payload),
    })

    if (!res.ok) {
      throw new Error(`kyb_submission_failed:${res.status}`)
    }

    const json = (await res.json()) as {
      readonly submissionId?: unknown
      readonly submittedAt?: unknown
      readonly nextPhase?: unknown
    }
    const submissionId = typeof json.submissionId === 'string' && json.submissionId.trim() ? json.submissionId.trim() : 'SUB-QUEUED'
    const submittedAt = typeof json.submittedAt === 'string' && json.submittedAt.trim() ? json.submittedAt.trim() : new Date().toISOString()
    const nextPhase = json.nextPhase === 'NEEDS_INFO' ? 'NEEDS_INFO' : 'IN_REVIEW'

    return {
      submissionId,
      submittedAt,
      nextPhase,
    }
  }, [])

  return <KybWorkbench locale={locale} draftStorageKey={draftStorageKey} onSubmitMaterials={handleSubmitMaterials} />
}
