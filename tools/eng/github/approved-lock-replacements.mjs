// Owner exception, 2026-12-24 (confirmed 2026-12-25): three locked tests that failed by chance may be
// replaced once, by PR 2101 only. Each entry pins the exact git blob before and after, so what was
// reviewed is what can merge. Any other content, file, PR or partial set is still rejected, and the
// exception stops matching as soon as main holds the new versions. Read from main, never from the PR.
export const APPROVED_LOCK_REPLACEMENT_PR = 2101

export const APPROVED_LOCK_REPLACEMENTS = Object.freeze(
  [
    {
      path: '.eng/test-locks/adm-ui-primitives-tests.json',
      from: 'cd7895650b2aff7e3d45fbe0c3fe65c736481db2',
      to: 'bbc6ccd58e18692763c0f39364cb4a4155075ca2',
    },
    {
      path: '.eng/test-locks/d1-form-quantity-context-crm-tests.json',
      from: 'b099e301bb341d313b5a52e8d365f1d9b0396920',
      to: '2517380148c7cce4238fc21f69f207863c026b89',
    },
    {
      path: '.eng/test-locks/p0-code-closeout-tests.json',
      from: '680e3e7a41c0d1c24b36bbc1f297c17dd38162aa',
      to: '67efc5184f7d31b301228fb8d59e69145548de4a',
    },
    {
      path: 'apps/admin/tests/adm-ui-primitives-form-progress.test.ts',
      from: '2ae14229dc5f1290aba909c5c2ee93137b4bd5c2',
      to: '7b13722fc58d4ef396a29268242525a0a85edcd3',
    },
    {
      path: 'apps/admin/tests/compile-merchant-facts-full-input.test.ts',
      from: 'a8f6238323181b560c35015d949f3900b296c04b',
      to: 'e0160cfccea0a16d81f4c8d1392cada118a4d6c1',
    },
    {
      path: 'packages/local-server/tests/d1-form-quantity-context-crm.test.ts',
      from: '4f14b0900aab2e46c0ebfde7e4fa6049c44e96fc',
      to: 'e8e4199bf6fee8580cd611353dca670edc01a587',
    },
  ].map((e) => Object.freeze(e)),
)

/**
 * Returns the files that the locked-test check still has to judge. The approved six are left out only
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
