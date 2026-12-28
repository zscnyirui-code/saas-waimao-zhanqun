// B2-05, B2-09: a certification claim reads as the merchant's own only when a staff member's check of it stands, the
// certificate has not expired, and it is in the merchant's name (its own certificate, or with the holder's letter).
// The certificates page still shows a checked certificate of another holder, with the certified-factory wording.
// One rule for everything that speaks in the merchant's name: the site, articles and automatic replies.

/** True for the fact aliased `f` when such a check stands. It says nothing about facts that are no certification. */
export const OWN_CLAIM_SHOWN_SQL = `EXISTS (
  SELECT 1 FROM fact_evidence e
  LEFT JOIN certificate ec ON ec.tenant_id = e.tenant_id AND ec.id = e.certificate_id
  WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id AND e.check_status = 'PASSED'
    AND (
      (e.certificate_id IS NULL AND e.source_file_id IS NOT NULL)
      OR (ec.claim_scope = 'AS_HOLDER' AND (ec.valid_until IS NULL OR ec.valid_until > (now() AT TIME ZONE 'UTC')::date))
    )
)`
