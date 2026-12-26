// Recent visits, kept in this tab only. The key names the member and the workspace, so one workspace's entries are never shown in another.
// The prefix is deliberately not one the workspace switch purges: each workspace keeps its own list.
const PREFIX = 'recent-visits:'

export interface RecentScope {
  readonly memberShortRef: string
  readonly workspaceShortRef: string
}

const keyFor = (scope: RecentScope, list: string) => `${PREFIX}${scope.memberShortRef}:${scope.workspaceShortRef}:${list}`

/** Reads one list, and drops whatever another member left behind in this tab. */
export function readRecentVisits(scope: RecentScope, list: string): unknown[] {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(PREFIX) && !key.startsWith(`${PREFIX}${scope.memberShortRef}:`)) sessionStorage.removeItem(key)
    }
    const stored: unknown = JSON.parse(sessionStorage.getItem(keyFor(scope, list)) ?? '[]')
    return Array.isArray(stored) ? stored : []
  } catch {
    return []
  }
}

export function writeRecentVisits(scope: RecentScope, list: string, entries: readonly unknown[]): void {
  try {
    if (entries.length === 0) sessionStorage.removeItem(keyFor(scope, list))
    else sessionStorage.setItem(keyFor(scope, list), JSON.stringify(entries))
  } catch {
    // storage blocked or full: the list just does not outlive the page
  }
}
