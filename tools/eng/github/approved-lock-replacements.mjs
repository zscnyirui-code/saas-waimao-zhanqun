// Owner exception, approved 2026-12-28 21:09 PST: the locked tests below may be
// replaced once, by the single PR that carries the A5/B2/B3 fixes, because their
// assertions held the output of bugs the owner ordered fixed:
//   A5 inquiry escalation accepted escalation earlier than the reminder;
//   B2 pageviews hid today's realtime row that unique-visitors already showed;
//   B3 home summary and conversion-summary used different conversion coverage.
// Each entry pins the exact git blob before and after, so what was reviewed is
// what can merge. Any other content, file, PR or partial set is still rejected,
// and the exception stops matching as soon as main holds the new versions.
// Read from main, never from the PR: land this file on main first, setting
// APPROVED_LOCK_REPLACEMENT_PR to that PR's number (null keeps it fail-closed).
// The earlier exception for PR 1920 was used and is removed.
export const APPROVED_LOCK_REPLACEMENT_PR = 2254

export const APPROVED_LOCK_REPLACEMENTS = Object.freeze(
  [
    {
      path: '.eng/test-locks/adm-inquiry-escalation-tests.json',
      from: 'c200772b4ec3b1e575872be113eddc474c385982',
      to: '4faf68160c232e47fd344e64a8ba70cdd2a77361',
    },
    {
      path: 'apps/admin/tests/adm-inquiry-escalation.test.ts',
      from: '0ac9d40570e1284fa89fbfe47c942619314e7f4b',
      to: 'c802caddddcf619acc83d73be99ce9987f605c9a',
    },
    {
      path: '.eng/test-locks/locks-a6-inquiry-escalation-thresholds-pg-tests.json',
      from: '1269d87da04968f504bcdf7ee10acb977dbe5819',
      to: '0f3f3b062d329ae19d2490933c6a89cd4b86f758',
    },
    {
      path: 'apps/admin/tests/a6-inquiry-escalation-thresholds.test.ts',
      from: '869de231778f5cf3ceb48c46b5d7ef4b617c425c',
      to: '6143d9a2674c74b708757ad95ed025d9a3a4abb8',
    },
    {
      path: '.eng/test-locks/adm-inquiry-escalation-get-tests.json',
      from: 'eb446542a3febbf908e0c249994f7edf0492828f',
      to: 'e9abe2ad0bc59b2efff9e140c62144ab1701880c',
    },
    {
      path: 'apps/admin/tests/adm-inquiry-escalation-get.test.ts',
      from: '1d81f6bae535d9ef29c33d0f5e6e21afa7e482bd',
      to: '4e6fdb2f105f23ddfc8717e2a32853fc369bdf7c',
    },
    {
      path: '.eng/test-locks/g1-stored-pageviews-history-tests.json',
      from: '9105c0145b316e891429ed638033d6e097976603',
      to: 'e071120275234ce03d3e6cdffa9ecb094a7d886f',
    },
    {
      path: 'apps/admin/tests/g1-stored-pageviews-history.test.ts',
      from: '2de8b51b7312922cb253c82110b007b552ec8303',
      to: '1c781fa398e8fa4e8bd2aeda0b11c5bf2988f204',
    },
    {
      path: '.eng/test-locks/locks-g1-utc-leap-readback-dot5-tests.json',
      from: 'c4f5d427eaee7d746115000d508ab4a38d2b2a14',
      to: '56795bc1ad277ea18281f63f92bda9d208879e66',
    },
    {
      path: 'apps/admin/tests/g1-utc-leap-readback-dot5.test.ts',
      from: 'eded1826771680809a27948b669927b3bb1cf10d',
      to: '4601684a84a158a065669d902fd2e55ffc799640',
    },
    {
      path: '.eng/test-locks/track2-024-conversion-coverage-tests.json',
      from: '7a10647691245dad9eec1635103bd8c6eb1024c0',
      to: '88e3e0e7cbd92adfbb67a5e796cc54e987596461',
    },
    {
      path: 'apps/admin/tests/track2-024-conversion-coverage.test.ts',
      from: 'd491d61353b4dbec6e2f258e02eeb02f349c18b9',
      to: '5b7c685bcedc2e6d4f8e183996adbcba46d5f7e4',
    },
  ].map((e) => Object.freeze(e)),
)

/**
 * Returns the files that the locked-test check still has to judge. The approved files are left out only
 * when all of them are plain modifications whose content matches the pinned blobs on both sides.
 * blobAt(side, path) returns the git blob id on 'base' or 'merged', or null. Does not change its input.
 */
export function filesStillLocked({
  files = [],
  prNumber,
  sameRepo,
  blobAt,
  approvedPr = APPROVED_LOCK_REPLACEMENT_PR,
  approvedReplacements = APPROVED_LOCK_REPLACEMENTS,
} = {}) {
  const list = Array.isArray(files) ? files : []
  if (approvedPr === null || prNumber !== approvedPr || sameRepo !== true || typeof blobAt !== 'function') return list
  const exact = approvedReplacements.every((e) => {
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
  const approved = new Set(approvedReplacements.map((e) => e.path))
  return list.filter((f) => !approved.has(f?.path))
}
