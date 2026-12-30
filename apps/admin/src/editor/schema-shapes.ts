// The shapes of block properties that the editor tells apart, read from the JSON Schema the Zod registry produces.

export interface Json {
  type?: string
  const?: unknown
  enum?: unknown[]
  anyOf?: Json[]
  oneOf?: Json[]
  properties?: Record<string, Json>
  required?: string[]
  items?: Json
  format?: string
  pattern?: string
  minItems?: number
  maxItems?: number
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
}

const branchesOf = (s: Json): Json[] => s.oneOf ?? s.anyOf ?? []

export const isFactRefSchema = (s: Json): boolean => s.type === 'object' && s.properties !== undefined && Object.hasOwn(s.properties, '$fact')
export const isFactRefValue = (v: unknown): v is { $fact: string } => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v, '$fact')

/** A confirmed fact anywhere inside a value */
export function containsFact(v: unknown): boolean {
  if (v === null || typeof v !== 'object') return false
  return isFactRefValue(v) || Object.values(v).some(containsFact)
}

export const isImageObjectSchema = (s: Json): boolean =>
  s.type === 'object' && s.properties !== undefined && Object.hasOwn(s.properties, 'assetId') && Object.hasOwn(s.properties, 'alt')

export function isImageSchema(s: Json): { match: boolean; nullable: boolean } {
  if (isImageObjectSchema(s)) return { match: true, nullable: false }
  const branches = s.anyOf ?? s.oneOf
  if (Array.isArray(branches) && branches.some(isImageObjectSchema) && branches.some((b) => b.type === 'null')) {
    return { match: true, nullable: true }
  }
  return { match: false, nullable: false }
}

/** The value of a property that allows only one */
export const constOf = (s: Json | undefined): unknown => (Array.isArray(s?.enum) && s.enum.length === 1 ? s.enum[0] : s?.const)

/** The branches of a union told apart by one property, by the value of that property */
export function branchesBy(s: Json, key: string): Map<string, Json> | null {
  const branches = branchesOf(s)
  if (branches.length < 2) return null
  const out = new Map<string, Json>()
  for (const branch of branches) {
    const tag = constOf(branch.properties?.[key])
    if (typeof tag !== 'string') return null
    out.set(tag, branch)
  }
  return out
}

export const isLinkSchema = (s: Json): boolean => {
  const kinds = branchesBy(s, 'kind')
  return Boolean(kinds?.has('inquiry') && kinds.has('url') && kinds.has('page'))
}

export const isHeroMediaSchema = (s: Json): boolean => {
  const kinds = branchesBy(s, 'kind')
  return Boolean(kinds?.has('none') && kinds.has('image') && kinds.has('carousel') && kinds.has('video'))
}

export const isButtonSchema = (s: Json): boolean =>
  s.type === 'object' &&
  s.properties !== undefined &&
  Object.hasOwn(s.properties, 'label') &&
  Object.hasOwn(s.properties, 'link') &&
  Object.keys(s.properties).length === 2 &&
  isLinkSchema(s.properties.link as Json)

export const isRichTextSchema = (s: Json): boolean =>
  s.type === 'object' && s.properties !== undefined && Object.hasOwn(s.properties, 'blocks') && s.properties.blocks?.type === 'array'

/** A YouTube or Vimeo video, stored as provider and number; `nullable` when the block may have none */
export function isEmbedSchema(s: Json): { match: boolean; nullable: boolean } {
  if (branchesBy(s, 'provider')?.has('youtube')) return { match: true, nullable: false }
  const branches = branchesOf(s)
  const nullable = branches.some((b) => b.type === 'null') && branches.some((b) => branchesBy(b, 'provider')?.has('youtube'))
  return { match: nullable, nullable }
}

/** One value out of a fixed list, such as 2, 3 or 4 columns */
export function literalOptions(s: Json): (string | number)[] | null {
  if (Array.isArray(s.enum) && s.enum.length > 0) return s.enum.filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
  const branches = branchesOf(s)
  if (branches.length < 2) return null
  const values = branches.map(constOf)
  return values.every((v): v is string | number => typeof v === 'string' || typeof v === 'number') ? values : null
}

/** Text that may also be bound to a fact */
export function textOrFactSpec(schema: Json): { maxLength?: number; minLength?: number } | null {
  if (!Array.isArray(schema.anyOf) || schema.anyOf.length !== 2) return null
  const str = schema.anyOf.find((b) => b.type === 'string')
  if (!str || !schema.anyOf.some(isFactRefSchema)) return null
  return { maxLength: str.maxLength, minLength: str.minLength }
}
