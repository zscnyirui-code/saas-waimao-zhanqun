// D3-07: the only variables a reply template may carry. They are filled from the inquiry when the text is inserted.
export const TEMPLATE_VARIABLES = ['buyer_name', 'buyer_company'] as const
export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number]

const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g
const isKnown = (name: string): name is TemplateVariable => (TEMPLATE_VARIABLES as readonly string[]).includes(name)

export function unknownVariables(text: string): string[] {
  return [...new Set(Array.from(text.matchAll(PLACEHOLDER), (match) => match[1] ?? '').filter((name) => !isKnown(name)))]
}

/** A value the inquiry does not have stays visible as {{name}}, so the member notices and replaces it. */
export function fillTemplate(text: string, values: Partial<Record<TemplateVariable, string | null>>): string {
  return text.replace(PLACEHOLDER, (whole, name: string) => (isKnown(name) ? values[name]?.trim() || whole : whole))
}
