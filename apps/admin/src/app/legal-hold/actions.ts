'use server'

import { isAppError } from '@platform/core'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getDb } from '@/server/db'
import { extractClientIpFromHeaders, recordTenantLegalAcceptancesInDb } from '@/server/legal-resign-gate'
import { cookieSecure } from '@/server/profile'
import { requireSession } from '@/server/session'
import {
  ALL_LEGAL_DOC_KINDS,
  canSubmitLegalReconsent,
  formatLegalConsentCookieStamp,
  LEGAL_DOC_CATALOG,
  LEGAL_RECONSENT_COOKIE,
  type LegalDocKind,
  parseLegalHoldDocs,
  sanitizeReturnPath,
} from './legal-hold-model'

export interface LegalHoldActionState {
  readonly errorCode?: 'incomplete' | 'version_outdated' | 'forbidden' | 'persist_failed'
}

export async function acceptLegalReconsentAction(_prev: LegalHoldActionState, formData: FormData): Promise<LegalHoldActionState> {
  const session = await requireSession()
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

  const expectedVersions: Partial<Record<LegalDocKind, string>> = {}
  for (const kind of ALL_LEGAL_DOC_KINDS) {
    const rawVer = formData.get(`docVersion_${kind}`)
    if (typeof rawVer === 'string' && rawVer.trim().length > 0) {
      expectedVersions[kind] = rawVer.trim()
    }
  }

  const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim())
  let db: Awaited<ReturnType<typeof getDb>> | null = null
  try {
    db = await getDb()
  } catch {
    if (hasDatabaseUrl) {
      return { errorCode: 'persist_failed' }
    }
    db = null
  }

  let versionStamp: string
  if (db) {
    let clientIp: string | null = null
    try {
      const reqHeaders = await headers()
      clientIp = extractClientIpFromHeaders(reqHeaders)
    } catch {
      clientIp = null
    }

    try {
      const persisted = await recordTenantLegalAcceptancesInDb({
        db,
        session,
        kinds: required,
        ...(Object.keys(expectedVersions).length > 0 ? { expectedVersions } : {}),
        ip: clientIp,
      })
      versionStamp = persisted.cookieStamp
    } catch (err) {
      if (isAppError(err) && err.code === 'conflict') {
        return { errorCode: 'version_outdated' }
      }
      if (isAppError(err) && err.code === 'forbidden') {
        return { errorCode: 'forbidden' }
      }
      return { errorCode: 'persist_failed' }
    }
  } else {
    versionStamp = formatLegalConsentCookieStamp(required.map((kind) => ({ kind, version: LEGAL_DOC_CATALOG[kind].version })))
  }

  const store = await cookies()
  if (typeof store.set === 'function') {
    store.set(LEGAL_RECONSENT_COOKIE, versionStamp, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: await cookieSecure(),
      maxAge: 60 * 60 * 24 * 365,
    })
  }

  redirect(nextPath)
}
