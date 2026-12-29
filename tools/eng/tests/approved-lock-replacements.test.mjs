import assert from 'node:assert/strict'
import test from 'node:test'
import { APPROVED_LOCK_REPLACEMENTS as APPROVED, filesStillLocked, APPROVED_LOCK_REPLACEMENT_PR as PR } from '../github/approved-lock-replacements.mjs'
import { lockedChangeProblems } from '../github/plan.mjs'

const paths = APPROVED.map((e) => e.path)
const lockedPaths = [...paths.filter((p) => p.endsWith('.test.ts')), 'packages/x/test/other.test.ts']
const lockManifests = [...paths.filter((p) => p.endsWith('.json')), '.eng/test-locks/other.json']
const files = () => paths.map((path) => ({ path, status: 'modified' }))
const blobAt = (side, p) => APPROVED.find((e) => e.path === p)?.[side === 'base' ? 'from' : 'to'] ?? null
// The pinned PR number is set on main when the approved PR is opened
// (null until then, fail-closed); the mechanism is exercised with a fixture.
const FIXTURE_PR = 9999
const problems = (over = {}) =>
  lockedChangeProblems({
    files: filesStillLocked({ files: files(), prNumber: FIXTURE_PR, sameRepo: true, blobAt, approvedPr: FIXTURE_PR, ...over }),
    lockedPaths,
    lockManifests,
  })

test('the exception covers exactly the owner-approved tests and their manifests', () => {
  assert.equal(PR, null, 'PR number is pinned on main when the approved PR opens; null is fail-closed')
  assert.equal(new Set(paths).size, paths.length)
  assert.equal(paths.filter((p) => p.endsWith('.test.ts')).length, paths.length / 2)
  assert.equal(paths.filter((p) => p.startsWith('.eng/test-locks/')).length, paths.length / 2)
  for (const e of APPROVED) {
    assert.match(e.from, /^[0-9a-f]{40}$/)
    assert.match(e.to, /^[0-9a-f]{40}$/)
    assert.notEqual(e.from, e.to)
  }
})

test('the approved content passes in the pinned PR', () => {
  assert.deepEqual(problems(), [])
})

test('any other content, PR, fork or already merged base is rejected in full', () => {
  for (const changed of paths) {
    assert.equal(problems({ blobAt: (side, p) => (side === 'merged' && p === changed ? 'f'.repeat(40) : blobAt(side, p)) }).length, paths.length)
    assert.equal(problems({ blobAt: (side, p) => (side === 'base' && p === changed ? 'f'.repeat(40) : blobAt(side, p)) }).length, paths.length)
  }
  assert.equal(problems({ prNumber: FIXTURE_PR + 1 }).length, paths.length)
  assert.equal(problems({ approvedPr: null }).length, paths.length)
  assert.equal(problems({ sameRepo: false }).length, paths.length)
  assert.equal(problems({ blobAt: () => null }).length, paths.length)
  assert.equal(problems({ blobAt: undefined }).length, paths.length)
})

test('a partial set, a deletion or a rename is rejected', () => {
  assert.equal(problems({ files: files().slice(1) }).length, paths.length - 1)
  assert.equal(problems({ files: files().map((f, i) => (i === 1 ? { ...f, status: 'deleted' } : f)) }).length, paths.length)
  assert.ok(
    problems({ files: files().map((f, i) => (i === 1 ? { path: 'elsewhere.test.ts', previous: f.path, status: 'renamed' } : f)) }).length >= paths.length,
  )
})

test('other locked files in the same PR are still rejected', () => {
  const extra = [
    { path: 'packages/x/test/other.test.ts', status: 'modified' },
    { path: '.eng/test-locks/other.json', status: 'modified' },
  ]
  assert.equal(problems({ files: [...files(), ...extra] }).length, 2)
})
