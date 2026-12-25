// C10-01: which company name a published site states. Legal pages, in order: the company profile form, the workspace name
// unless it is the label made at sign-up, the public short name, then neutral wording. Header and titles: the public short
// name comes first (B3-01).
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
export const storedAtSetup = (name: string): string => name.replace(/[<>\r\n\t]/g, ' ').slice(0, 60)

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

/** Every name stored for this company, to recognise template sentences written with an earlier one. */
export function storedNames({ workspace, legalNames, shortNames }: CompanyNames): string[] {
  const all = [workspace?.legal_name, workspace?.display_name_zh, ...Object.values(legalNames), ...Object.values(shortNames)]
  return [...new Set(all.map(cleanName).filter(Boolean))]
}

export function companyNames({ workspace, legalNames, shortNames, shown, signUpLabels }: CompanyNames, locale: string) {
  const zh = locale.startsWith('zh')
  // Hidden wins: with the switch off a Chinese name is not shown anywhere; the registered name in other scripts still is
  const allowed = (name: string) => Boolean(name) && (shown || !/\p{Script=Han}/u.test(name))
  const formName = (names: Names) => (zh ? [names['zh-CN'], names.en] : [names.en, names['zh-CN'], ...Object.values(names)]).map(cleanName).find(allowed)
  const workspaceName = [zh && shown ? workspace?.display_name_zh : null, workspace?.legal_name]
    .map(cleanName)
    .find((name) => allowed(name) && !signUpLabels.has(name))

  const registered = formName(legalNames)
  const shortName = shown ? formName(shortNames) : undefined
  // A Chinese-only short name is not used in the header of pages in other languages
  const readable = (name: string) => Boolean(name) && (zh || /[A-Za-z]/.test(name) || !/\p{Script=Han}/u.test(name))
  const headerName = (zh ? [shortNames['zh-CN'], shortNames.en] : [shortNames.en, shortNames['zh-CN'], shortNames.vi]).map(cleanName).find(readable)
  /** Legal pages: the company to name, whatever the display switch says; undefined = neutral wording. */
  const legal = registered ?? workspaceName ?? shortName
  /** Header, titles and descriptions; respects the display switch. */
  const brand = (shown && (headerName ?? workspaceName ?? shortName ?? registered)) || (zh ? '官方站点' : 'Official Storefront')
  return { legal, brand, footer: (shown && registered) || brand }
}
