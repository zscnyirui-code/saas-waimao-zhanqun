import type { ThemeOverrides } from '@platform/sitespec'

export const fill = (text: string, values: Readonly<Record<string, string | number>>): string =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (Object.hasOwn(values, key) ? String(values[key]) : all))

/** The owner chose colors or fonts of their own on top of the theme */
export const hasOwnLook = (overrides: ThemeOverrides): boolean => Object.values(overrides).some((group) => Object.keys(group ?? {}).length > 0)
