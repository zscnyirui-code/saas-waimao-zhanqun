// Read-only FRZ-09 pilot. A trusted adapter, not the candidate or a CLI flag, supplies
// Git objects, the fresh main SHA and independently verified GitHub enforcement facts.
// This module neither verifies GitHub access nor writes, claims, dispatches or merges.
import { parseTaskIntakeManifest } from './task-intake-manifest.mjs'

const sha = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value) && !/^0+$/u.test(value)
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const own = (value, key) => record(value) && Object.hasOwn(value, key) ? value[key] : undefined
const pilot = /^FRZ09-UI-[A-Z0-9]+(?:-[A-Z0-9]+)*$/u
const MAX_ROWS = 256
function reject(code) { throw Object.assign(new Error('Invalid task intake catalog: ' + code), { code }) }

function enforcementOK(mainSha, proof) {
  return own(proof, 'mainSha') === mainSha &&
    own(proof, 'freshOriginMain') === true &&
    own(proof, 'immutableDefinitionsVerified') === true &&
    own(proof, 'policyRequiredAndEnforced') === true &&
    own(proof, 'independentReviewRequiredAndEnforced') === true &&
    own(proof, 'receiptsCompleteAndVerified') === true
}

/**
 * Inputs are type-separated: trusted legacy index {mainSha,tasks}; immutable Git
 * manifest entries {mainSha,path,type:'blob',mode:'100644',source}; optional
 * verified receipts [{mainSha, id, status:'delivered'}]. Empty receipt sets are
 * authoritative only when attested complete. An unverified/rejected receipt is
 * never interpreted as absence, as that could re-offer completed work.
 *
 * Returns only sanitized additive definitions; legacy rows are NEVER returned.
 * 'ready' is eligibility for subsequent exact-lease and PR dedupe checks, not
 * permission to work. 'delivered' is deliberately NOT a legacy completed state.
 */
export function projectTaskIntakeCatalog({ mainSha, legacy, manifests, receipts = [], proof } = {}) {
  const tasks = own(legacy, 'tasks')
  if (!sha(mainSha) || own(legacy, 'mainSha') !== mainSha || !record(tasks)) reject('intake_baseline')
  if (!Array.isArray(manifests) || !Array.isArray(receipts) ||
      manifests.length > MAX_ROWS || receipts.length > MAX_ROWS) reject('intake_count')

  const occupied = new Set(Object.keys(tasks).map(id => id.toUpperCase()))
  const rows = new Map()
  for (const entry of manifests) {
    if (own(entry, 'mainSha') !== mainSha || own(entry, 'type') !== 'blob' ||
        own(entry, 'mode') !== '100644') reject('intake_tree_entry')
    const m = parseTaskIntakeManifest(own(entry, 'path'), own(entry, 'source'))
    if (!pilot.test(m.id) || m.deps.length !== 1 || m.deps[0] !== 'FRZ-09') reject('intake_pilot_scope')
    if (occupied.has(m.id) || rows.has(m.id)) reject('intake_collision')
    const parent = own(tasks, 'FRZ-09')
    if (own(parent, 'id') !== 'FRZ-09' || !['passed', 'completed'].includes(own(parent, 'status'))) reject('intake_parent')
    rows.set(m.id, m)
  }
  const delivered = new Set()
  for (const receipt of receipts) {
    const id = own(receipt, 'id')
    if (own(receipt, 'mainSha') !== mainSha || own(receipt, 'status') !== 'delivered' ||
        !rows.has(id) || delivered.has(id)) reject('intake_receipt')
    delivered.add(id)
  }
  const ready = enforcementOK(mainSha, proof)
  return Object.freeze([...rows.keys()].sort().map(id => {
    const m = rows.get(id)
    const status = !ready ? 'candidate' : delivered.has(id) ? 'delivered' : 'ready'
    return Object.freeze({ id, title: m.title, kind: m.kind, priority: m.priority, deps: m.deps, accept: m.accept, status })
  }))
}
