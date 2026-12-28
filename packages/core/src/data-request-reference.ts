// One short reference per data subject request, the same for the person who filed it and for platform staff:
// DSR- and the first and last four characters of its id.
export function dataRequestReference(id: string): string {
  const hex = id.replaceAll('-', '')
  return `DSR-${hex.slice(0, 4)}${hex.slice(-4)}`.toUpperCase()
}
