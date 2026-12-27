// Owner exception, 2026-12-26: one locked test may be replaced once, by PR 1920 only. Its assertion held the
// output of a bug (home page figures shown as "pending"). Each entry pins the exact git blob before and after,
// so what was reviewed is what can merge. Any other content, file, PR or partial set is still rejected, and the
// exception stops matching as soon as main holds the new versions. Read from main, never from the PR.
// The earlier exception for PR 2101 was used and is removed.
export const APPROVED_LOCK_REPLACEMENT_PR = 1920

export const APPROVED_LOCK_REPLACEMENTS = Object.freeze(
  [
    {
      path: '.eng/test-locks/locks-a1-home-fact-reentry-dot5-tests.json',
      from: '052ab94326b2d6c70dd24aff32b5f5fa3a552030',
      to: '00796d54d19100d57f3605a9c191fb7ea25dcac9',
    },
    {
      path: 'apps/admin/tests/a1-home-fact-reentry-dot5.test.ts',
      from: '47a6724be66374b89f9001a77a5e9171bf43226b',
      to: '7b66437727bdd30bd55517df83493755af0604a3',
    },
  ].map((e) => Object.freeze(e)),
)

/**
 * Returns the files that the locked-test check still has to judge. The approved files are left out only
 * when all of them are plain modifications whose content matches the pinned blobs on both sides.
 * blobAt(side, path) returns the git blob id on 'base' or 'merged', or null. Does not change its input.
 */
export function filesStillLocked({ files = [], prNumber, sameRepo, blobAt } = {}) {
  const list = Array.isArray(files) ? files : []
  if (prNumber !== APPROVED_LOCK_REPLACEMENT_PR || sameRepo !== true || typeof blobAt !== 'function') return list
  const exact = APPROVED_LOCK_REPLACEMENTS.every((e) => {
    const touching = list.filter((f) => f?.path === e.path || f?.previous === e.path)
    return (
      touching.length === 1 &&
      touching[0].path === e.path &&
      touching[0].status === 'modified' &&
      blobAt('base', e.path) === e.from &&
      blobAt('merged', e.path) === e.to
    )
  })
  if (!exact) return list
  const approved = new Set(APPROVED_LOCK_REPLACEMENTS.map((e) => e.path))
  return list.filter((f) => !approved.has(f?.path))
}
