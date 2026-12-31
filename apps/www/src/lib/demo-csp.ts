/**
 * The policy of a compiled demo under /templates/demoN/site: it loads only from here, can send nothing and nowhere, and
 * only this site may frame it. next.config.ts puts it on the address and the route repeats it on its answers.
 */
export const DEMO_SITE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; media-src 'self'; connect-src 'none'; frame-src 'none'; frame-ancestors 'self'; object-src 'none'; base-uri 'none'; form-action 'none'"
