// The answer to a publish can get lost on its way back while the site did go live. This asks the server what is live now.

export interface LiveRelease {
  releaseId: string
  version: number
  publishedAt: string
  hostname: string | null
}

export type LiveCheck = { known: true; release: LiveRelease | null } | { known: false }

interface Snapshot {
  publicHost?: string
  site: { currentReleaseId: string | null } | null
  releases: { id: string; version: number; status: string; publishedAt: string | null }[]
}

// the Date header counts whole seconds
const SLACK_MS = 2_000

/**
 * The release that went live since a publish began `elapsedMs` ago. Both times are the server's own, so a clock that is
 * wrong on this device changes nothing. `known: false` means that the server could not be asked.
 */
export async function findReleaseSince(elapsedMs: () => number): Promise<LiveCheck> {
  try {
    const response = await fetch('/api/releases', { cache: 'no-store', headers: { accept: 'application/json' } })
    const serverNow = Date.parse(response.headers.get('date') ?? '')
    if (!response.ok || Number.isNaN(serverNow)) return { known: false }
    const { site, releases, publicHost } = (await response.json()) as Snapshot
    const live = releases.find((release) => release.id === site?.currentReleaseId)
    const publishedAt = Date.parse(live?.publishedAt ?? '')
    if (!live?.publishedAt || Number.isNaN(publishedAt) || publishedAt < serverNow - elapsedMs() - SLACK_MS) return { known: true, release: null }
    return { known: true, release: { releaseId: live.id, version: live.version, publishedAt: live.publishedAt, hostname: publicHost ?? null } }
  } catch {
    return { known: false }
  }
}

/** Asks again for a while: the server may still be at work when the connection breaks. */
export async function waitForRelease(elapsedMs: () => number, pausesMs: readonly number[]): Promise<LiveRelease | null> {
  for (const pause of [0, ...pausesMs]) {
    if (pause > 0) await new Promise((done) => setTimeout(done, pause))
    const check = await findReleaseSince(elapsedMs)
    if (check.known && check.release) return check.release
  }
  return null
}
