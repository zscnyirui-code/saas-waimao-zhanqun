import assert from 'node:assert/strict'
import test from 'node:test'
import { APPROVED_LOCK_REPLACEMENTS as APPROVED, filesStillLocked, APPROVED_LOCK_REPLACEMENT_PR as PR } from '../github/approved-lock-replacements.mjs'
import { lockedChangeProblems } from '../github/plan.mjs'

const paths = APPROVED.map((e) => e.path)
const lockedPaths = [...paths.filter((p) => p.endsWith('.test.ts')), 'packages/x/test/other.test.ts']
const lockManifests = [...paths.filter((p) => p.endsWith('.json')), '.eng/test-locks/other.json']
const files = () => paths.map((path) => ({ path, status: 'modified' }))
const blobAt = (side, p) => APPROVED.find((e) => e.path === p)?.[side === 'base' ? 'from' : 'to'] ?? null
const problems = (over = {}) =>
  lockedChangeProblems({ files: filesStillLocked({ files: files(), prNumber: PR, sameRepo: true, blobAt, ...over }), lockedPaths, lockManifests })

test('the exception covers exactly one test and its manifest', () => {
  assert.equal(new Set(paths).size, 2)
  assert.equal(paths.filter((p) => p.endsWith('.test.ts')).length, 1)
  assert.equal(paths.filter((p) => p.startsWith('.eng/test-locks/')).length, 1)
  for (const e of APPROVED) {
    assert.match(e.from, /^[0-9a-f]{40}$/)
    assert.match(e.to, /^[0-9a-f]{40}$/)
    assert.notEqual(e.from, e.to)
  }
})

test('the approved content passes in PR 1920', () => {
  assert.deepEqual(problems(), [])
})

test('any other content, PR, fork or already merged base is rejected in full', () => {
  for (const changed of paths) {
    assert.equal(problems({ blobAt: (side, p) => (side === 'merged' && p === changed ? 'f'.repeat(40) : blobAt(side, p)) }).length, 2)
    assert.equal(problems({ blobAt: (side, p) => (side === 'base' && p === changed ? 'f'.repeat(40) : blobAt(side, p)) }).length, 2)
  }
  assert.equal(problems({ prNumber: PR + 1 }).length, 2)
  assert.equal(problems({ sameRepo: false }).length, 2)
  assert.equal(problems({ blobAt: () => null }).length, 2)
  assert.equal(problems({ blobAt: undefined }).length, 2)
})

test('a partial set, a deletion or a rename is rejected', () => {
  assert.equal(problems({ files: files().slice(1) }).length, 1)
  assert.equal(problems({ files: files().map((f, i) => (i === 1 ? { ...f, status: 'deleted' } : f)) }).length, 2)
  assert.ok(problems({ files: files().map((f, i) => (i === 1 ? { path: 'elsewhere.test.ts', previous: f.path, status: 'renamed' } : f)) }).length >= 2)
})

test('other locked files in the same PR are still rejected', () => {
  const extra = [
    { path: 'packages/x/test/other.test.ts', status: 'modified' },
    { path: '.eng/test-locks/other.json', status: 'modified' },
  ]
  assert.equal(problems({ files: [...files(), ...extra] }).length, 2)
})
