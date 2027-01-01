/** The addresses of the twenty demos. No import: the proxy reads this list, and must not pull the renderer in with it. */
export const DEMO_SLUGS: readonly string[] = Array.from({ length: 20 }, (_, n) => `demo${n + 1}`)

/** The same as a pattern for next.config's header sources */
export const DEMO_SLUG_PATTERN = 'demo(?:[1-9]|1[0-9]|20)'
