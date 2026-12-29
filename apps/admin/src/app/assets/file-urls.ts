// The addresses the file screens send a delete to (the id without its dashes).
export const assetDeleteUrl = (assetId: string) => `/api/merchant/assets/${assetId.replaceAll('-', '')}`
export const originalUrl = (fileId: string) => `/api/merchant/source-files/${fileId.replaceAll('-', '')}`
