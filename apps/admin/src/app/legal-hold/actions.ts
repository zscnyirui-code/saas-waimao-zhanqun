'use server'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { cookieSecure } from '@/server/profile'
import { requireSession } from '@/server/session'
import {
  canSubmitLegalReconsent,
  LEGAL_DOC_CATALOG,
  LEGAL_RECONSENT_COOKIE,
  type LegalDocKind,
  parseLegalHoldDocs,
  sanitizeReturnPath,
} from './legal-hold-model'

export interface LegalHoldActionState {
  readonly errorCode?: 'incomplete'
}

export async function acceptLegalReconsentAction(_prev: LegalHoldActionState, formData: FormData): Promise<LegalHoldActionState> {
  await requireSession()
  const required = parseLegalHoldDocs(String(formData.get('requiredDocs') ?? ''))
  const nextPath = sanitizeReturnPath(String(formData.get('next') ?? '/'))

  const accepted = new Set<LegalDocKind>()
  for (const kind of required) {
    if (formData.get(`accept_${kind}`) === 'on') {
      accepted.add(kind)
    }
  }

  if (!canSubmitLegalReconsent(required, accepted)) {
    return { errorCode: 'incomplete' }
  }

  const versionStamp = required.map((kind) => `${kind}:${LEGAL_DOC_CATALOG[kind].version}`).join(',')
  const store = await cookies()
  store.set(LEGAL_RECONSENT_COOKIE, versionStamp, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: await cookieSecure(),
    maxAge: 60 * 60 * 24 * 365,
  })

  redirect(nextPath)
}
