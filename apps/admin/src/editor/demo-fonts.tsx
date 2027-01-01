// The fonts of a demo in the editor: the same self-hosted files its published site serves. A drawing inside a shadow root
// needs these links outside it, where @font-face counts.
import { isDemoTheme } from '@platform/renderer/builtin-demo-themes'
import { applyOverrides, type Theme, type ThemeOverrides } from '@platform/sitespec'

export function DemoFonts({ theme, overrides }: { theme: Theme; overrides?: ThemeOverrides | undefined }) {
  if (!isDemoTheme(theme)) return null
  const { heading, body } = applyOverrides(theme.tokens, overrides).font
  return [...new Set([heading, body])]
    .filter((font) => font !== 'system')
    .map((font) => <link key={font} rel="stylesheet" href={`/api/editor-fonts/${font}/site.css`} />)
}
