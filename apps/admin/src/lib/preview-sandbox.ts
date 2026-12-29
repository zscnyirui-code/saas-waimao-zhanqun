// The sandbox of the public preview (#124): merchant content on the admin origin gets an opaque origin of its own.
// next.config.ts and the preview route both send it; Next keeps the header of the config, so they must say the same.
// allow-downloads: Chrome refuses every download from a sandboxed page without it. Never allow-same-origin.
export const PREVIEW_SANDBOX = 'sandbox allow-scripts allow-downloads'
