// C10-01: which company name a published site states. Legal pages, in order: the company profile form, the workspace name
// the public short name, then neutral wording. With the display switch off: neutral wording.
// Header and titles follow company-names.ts: the public short name first (B3-01), then a legal name in Latin letters. The label made at sign-up is never a company name.
import type { Tx } from '@platform/db'

type Names = Readonly<Record<string, string>>

export interface CompanyNames {
  readonly workspace: { readonly legal_name: string; readonly display_name_zh: string | null } | undefined
  readonly legalNames: Names
  readonly shortNames: Names
  /** The company-name display switch of /content/brand. */
  readonly shown: boolean
  /** "<email local part> Workspace": what sign-up stores when no name was typed (a1_self_service_provision_workspace). */
  readonly signUpLabels: ReadonlySet<string>
}

/** A name typed or pasted by a person, without what the site schema refuses: angle brackets, control and direction marks. */
function cleanName(raw: string | null | undefined): string {
  return (raw ?? '')
    .replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]+/gu, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** A name as site generation writes it into page headings and site settings. */
export const storedAtSetup = (name: string): string =>
  name
    .replace(/[<>\r\n\t]/g, ' ')
    .trim()
    .slice(0, 60)

export async function readCompanyNames(tx: Tx, tenantId: string): Promise<CompanyNames> {
  const workspace = await tx.query<NonNullable<CompanyNames['workspace']>>('SELECT legal_name, display_name_zh FROM tenant WHERE id = $1', [tenantId])
  const profile = (
    await tx.query<{ legalNames: Names | null; shortNames: Names | null; companyName: string | null }>(
      `SELECT legal_names AS "legalNames", short_names AS "shortNames", field_visibility ->> 'companyName' AS "companyName"
         FROM company_profile WHERE tenant_id = $1`,
      [tenantId],
    )
  ).rows[0]
  const labels = await tx.query<{ label: string }>(
    `SELECT split_part(lower(u.email), '@', 1) || ' Workspace' AS label
       FROM membership m JOIN user_account u ON u.id = m.user_id WHERE m.tenant_id = $1 AND u.email IS NOT NULL`,
    [tenantId],
  )
  return {
    workspace: workspace.rows[0],
    legalNames: profile?.legalNames ?? {},
    shortNames: profile?.shortNames ?? {},
    shown: profile?.companyName !== 'private',
    signUpLabels: new Set(labels.rows.map((row) => cleanName(row.label))),
  }
}

/**
 * The names setup wrote into headings, titles and descriptions of this site, now or in an earlier release: a page can stay
 * live from an old release. Setup keeps the bare name in the footer copyright, which nobody edits.
 */
export async function readSetupNames(tx: Tx, tenantId: string, siteId: string): Promise<ReadonlySet<string>> {
  const res = await tx.query<{ copyright: unknown }>(
    `SELECT settings #> '{footer,copyright}' AS copyright FROM site WHERE tenant_id = $1::uuid AND id = $2::uuid
     UNION
     SELECT v.spec #> '{site,settings,footer,copyright}' FROM site_release r
       JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
      WHERE r.tenant_id = $1::uuid AND r.site_id = $2::uuid`,
    [tenantId, siteId],
  )
  const names = res.rows.flatMap(({ copyright }) => (copyright && typeof copyright === 'object' ? Object.values(copyright) : []))
  return new Set(names.filter((n): n is string => typeof n === 'string' && Boolean(n.trim())).map(storedAtSetup))
}

/** The workspace name stands for the Chinese name only when it is Chinese (as buyer-seller-name has it) */
const chineseDisplayName = (workspace: CompanyNames['workspace']) =>
  /\p{Script=Han}/u.test(workspace?.display_name_zh ?? '') ? workspace?.display_name_zh : null

/** Setup names a heading may not show now: those no longer in use, and every name while names are not shown. */
export function outdatedNames({ workspace, legalNames, shortNames, shown }: CompanyNames, setupNames: ReadonlySet<string>): string[] {
  const all = [workspace?.legal_name, chineseDisplayName(workspace), ...Object.values(legalNames), ...Object.values(shortNames)]
  const current = new Set(all.filter((n): n is string => Boolean(n?.trim())).map(storedAtSetup))
  return shown ? [...setupNames].filter((name) => !current.has(name)) : [...current, ...setupNames]
}

export function companyNames({ workspace, legalNames, shortNames, shown, signUpLabels }: CompanyNames, locale: string) {
  const zh = locale.startsWith('zh')
  const allowed = (name: string) => Boolean(name) && !signUpLabels.has(name)
  const formName = (names: Names) => (zh ? [names['zh-CN'], names.en] : [names.en, names['zh-CN'], ...Object.values(names)]).map(cleanName).find(allowed)
  const workspaceName = (zh ? [chineseDisplayName(workspace), legalNames['zh-CN'], workspace?.legal_name] : [workspace?.legal_name])
    .map(cleanName)
    .find(allowed)

  const registered = formName(legalNames)
  const shortName = shown ? formName(shortNames) : undefined
  // A Chinese-only short name is not used in the header of pages in other languages
  const readable = (name: string) => allowed(name) && (zh || /[A-Za-z]/.test(name) || !/\p{Script=Han}/u.test(name))
  const headerName = (
    zh ? [shortNames['zh-CN'], shortNames.en] : [shortNames.en, shortNames['zh-CN'], shortNames.vi, legalNames.en, legalNames['zh-CN'], legalNames.vi]
  )
    .map(cleanName)
    .find(readable)
  // Legal pages: the company to name; undefined = neutral wording
  const legal = shown ? (registered ?? workspaceName ?? shortName) : undefined
  /** Header, titles and descriptions; respects the display switch. */
  const brand = (shown && (headerName ?? workspaceName ?? shortName ?? registered)) || (zh ? '官方站点' : 'Official Storefront')
  return { legal, brand, footer: (shown && registered) || brand }
}
