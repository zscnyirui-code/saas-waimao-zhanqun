// B3-04's existing raster minimum; a pixel count alone does not certify overall clarity or publishability.
export function brandLogoResolution(width: number | null, height: number | null): 'UNKNOWN' | 'MEETS_MINIMUM' | 'BELOW_MINIMUM' {
  if (width === null || height === null || !Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return 'UNKNOWN'
  return width >= 300 && height >= 200 ? 'MEETS_MINIMUM' : 'BELOW_MINIMUM'
}
