'use client'

import { useEffect, useRef } from 'react'
import { clearAllKybDrafts, pruneKybDrafts } from '@/app/settings/verification/kyb-draft'

/** Placed inside a sign-out form: signing out clears unfiled verification drafts; expired ones go on any visit */
export function KybDraftCleanup() {
  const marker = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    pruneKybDrafts()
    const form = marker.current?.closest('form')
    form?.addEventListener('submit', clearAllKybDrafts)
    return () => form?.removeEventListener('submit', clearAllKybDrafts)
  }, [])
  return <span ref={marker} hidden data-kyb-signout="" />
}
