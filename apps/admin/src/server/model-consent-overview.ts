import {
  compareConsentVersions,
  formatTimestampInTenantTimeZone,
  type ModelConsentLifecycleState,
  normalizeModelConsentSnapshot,
} from '@/app/settings/model/consent/model-consent-model'
import { type ConsentGateState, type DomesticConsentViewInput, REQUIRED_CONSENT_VERSION } from '@/app/settings/model/model-routing-overview-model'
import { getDb } from './db'
import { readModelConsent } from './model-consent-pg'
import type { AdminSession } from './session'

const GATE_STATE: Record<ModelConsentLifecycleState, ConsentGateState> = {
  unsigned: 'UNSIGNED',
  signed: 'SIGNED_CURRENT',
  upgrade_required: 'OUTDATED_VERSION',
  revoked: 'REVOKED',
}

/** The same consent record the consent page shows, in the shape the model overview card takes */
export async function readConsentForOverview(session: AdminSession, locale: 'en' | 'zh-CN'): Promise<DomesticConsentViewInput> {
  const s = normalizeModelConsentSnapshot(await readModelConsent(await getDb(), session))
  const time = (value: string | null) => formatTimestampInTenantTimeZone(value, s.tenantTimeZone, locale)
  const tag = (version: string) => (compareConsentVersions(version, REQUIRED_CONSENT_VERSION) === 0 ? REQUIRED_CONSENT_VERSION : version)
  return {
    state: GATE_STATE[s.state],
    requiredVersion: tag(s.requiredVersion),
    signedVersion: s.signedVersion === null ? null : tag(s.signedVersion),
    signerDisplay: s.signerDisplay,
    signedAtDisplay: time(s.signedAtIso),
    revokedByDisplay: s.revokedByDisplay,
    revokedAtDisplay: time(s.revokedAtIso),
    coveredProviders: s.coveredProviders,
    isOwner: s.access.isOwner,
    legalTemplateReady: !s.documentDraftPending,
  }
}
