// The merchant's costs, margins and suppliers never leave the workspace. One rule (lib/fact-evidence-rule), read on the
// fact's key and, for the merchant's own field whose key says nothing, on the names typed for it.
import { isInternalCostKey } from '../lib/fact-evidence-rule.ts'

export const isInternalFact = (attributeKey: string, names?: Partial<Record<string, string>> | null): boolean =>
  [attributeKey, ...Object.values(names ?? {})].some((name) => isInternalCostKey(name ?? ''))
