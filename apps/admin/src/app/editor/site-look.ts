// The two calls the editor's one-click choices make to the existing theme endpoints. A template and a look are saved the same way.
import type { ThemeOverrides } from '@platform/sitespec'
import { TEMPLATE_CENTER_ENDPOINTS } from '@/app/site/templates/template-center-model'

export interface SiteLook {
  readonly siteId: string
  readonly themeId: string
  readonly overrides: ThemeOverrides
  readonly updatedAt: string
  readonly canEdit: boolean
}

export type SaveLookResult =
  | { readonly ok: true; readonly themeId: string; readonly overrides: ThemeOverrides; readonly updatedAt: string }
  | { readonly ok: false; readonly reason: 'conflict' | 'forbidden' | 'failed' }

export async function readSiteLook(): Promise<SiteLook | null> {
  try {
    const res = await fetch(TEMPLATE_CENTER_ENDPOINTS.currentSiteTheme, { cache: 'no-store', headers: { accept: 'application/json' } })
    if (!res.ok) return null
    const look = (await res.json()) as Partial<SiteLook>
    return typeof look.siteId === 'string' && typeof look.themeId === 'string' && typeof look.updatedAt === 'string'
      ? { siteId: look.siteId, themeId: look.themeId, updatedAt: look.updatedAt, overrides: look.overrides ?? {}, canEdit: look.canEdit === true }
      : null
  } catch {
    return null
  }
}

const sameLook = (a: Pick<SiteLook, 'themeId' | 'overrides'>, b: Pick<SiteLook, 'themeId' | 'overrides'>) =>
  a.themeId === b.themeId && JSON.stringify(a.overrides) === JSON.stringify(b.overrides)

/**
 * `seen` is the look the person was shown. The stamp covers all site settings, so a menu or a saved combination moves it
 * too: the choice is then sent once more, but only while the look itself is still the one that was shown.
 */
export async function saveSiteLook(
  seen: Pick<SiteLook, 'siteId' | 'themeId' | 'overrides' | 'updatedAt'>,
  choice: { readonly themeId: string; readonly rearrangeBlocks: boolean; readonly overrides?: ThemeOverrides },
): Promise<SaveLookResult> {
  const send = (baseUpdatedAt: string) =>
    fetch(TEMPLATE_CENTER_ENDPOINTS.saveSiteTheme(seen.siteId), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        ...choice,
        mode: 'switch_template',
        // only read by the template centre's accent buttons
        inquiryAccentPreset: 'indigo',
        applyScope: 'draft_only',
        publish: false,
        baseUpdatedAt,
      }),
    })
  try {
    let res = await send(seen.updatedAt)
    if (res.status === 409) {
      const now = await readSiteLook()
      if (now && now.siteId === seen.siteId && now.updatedAt !== seen.updatedAt && sameLook(now, seen)) res = await send(now.updatedAt)
    }
    if (!res.ok) return { ok: false, reason: res.status === 409 ? 'conflict' : res.status === 403 ? 'forbidden' : 'failed' }
    const saved = (await res.json()) as { themeId: string; overrides?: ThemeOverrides; updatedAt: string }
    return { ok: true, themeId: saved.themeId, overrides: saved.overrides ?? {}, updatedAt: saved.updatedAt }
  } catch {
    return { ok: false, reason: 'failed' }
  }
}

type Look = Pick<SiteLook, 'themeId' | 'overrides'>
type Listener = (before: SiteLook, after: Look & Pick<SiteLook, 'updatedAt'>) => void
const listeners = new Set<Listener>()

/** Told when another part of the editor has changed the site's look, so that the style panel shows it and can take it back */
export function onSiteLookChanged(listener: Listener): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Changes the site's look from outside the style panel. The canvas follows through the panel. */
export async function changeSiteLook(to: Look): Promise<SaveLookResult> {
  const before = await readSiteLook()
  if (!before) return { ok: false, reason: 'failed' }
  if (!before.canEdit) return { ok: false, reason: 'forbidden' }
  const saved = await saveSiteLook(before, { ...to, rearrangeBlocks: false })
  if (saved.ok) for (const listener of listeners) listener(before, saved)
  return saved
}
