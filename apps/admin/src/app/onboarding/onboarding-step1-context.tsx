'use client'

import { createContext, type ReactNode, useContext, useMemo, useState } from 'react'
import { z } from 'zod'

// Persisted checkpoints (0120) shared between OnboardingProgress (#950) and Step 1 confirmation (#931).
export const onboardingCheckpointSchema = z.enum([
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

export type OnboardingCheckpoint = z.infer<typeof onboardingCheckpointSchema>

export const onboardingSessionReceiptSchema = z.strictObject({
  session: z.strictObject({
    id: z.guid(),
    status: z.enum(['IN_PROGRESS', 'COMPLETED']),
    currentStep: onboardingCheckpointSchema,
    completedSteps: z.array(onboardingCheckpointSchema),
  }),
})

export type OnboardingSessionSnapshot = z.infer<typeof onboardingSessionReceiptSchema>['session']

/**
 * A step 1 panel puts its save here; it resolves false when something is still not stored.
 * `shown`: also store choices the member left as they were, when nothing is stored yet.
 */
export type UnsavedSave = { current: ((shown: boolean) => Promise<boolean>) | null }

interface OnboardingStep1ContextValue {
  readonly session: OnboardingSessionSnapshot | null
  readonly setSession: (next: OnboardingSessionSnapshot | null) => void
}

const OnboardingStep1Context = createContext<OnboardingStep1ContextValue | null>(null)

export function OnboardingStep1Provider({ children, initial = null }: { readonly children: ReactNode; readonly initial?: OnboardingSessionSnapshot | null }) {
  const [session, setSession] = useState<OnboardingSessionSnapshot | null>(initial)
  const value = useMemo(() => ({ session, setSession }), [session])
  return <OnboardingStep1Context.Provider value={value}>{children}</OnboardingStep1Context.Provider>
}

export function useOnboardingStep1Session(): OnboardingStep1ContextValue | null {
  return useContext(OnboardingStep1Context)
}
