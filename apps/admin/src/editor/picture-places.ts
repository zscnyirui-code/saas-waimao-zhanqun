// Where the pictures of a section are. A picture is any object that carries an assetId, however deep it sits; its place is
// written with dots ('image', 'media.images.1', 'items.0.logo'). Sections held in a slot keep their own pictures.

export function picturePaths(value: unknown, path: readonly string[] = []): string[] {
  if (value === null || typeof value !== 'object') return []
  const node = value as { assetId?: unknown; type?: unknown; props?: unknown }
  if (typeof node.assetId === 'string') return [path.join('.')]
  if (typeof node.type === 'string' && node.props !== null && typeof node.props === 'object') return []
  return Object.entries(value).flatMap(([key, inner]) => picturePaths(inner, [...path, key]))
}

export function pictureAt(props: Record<string, unknown>, path: string): { assetId: string; alt?: string } | undefined {
  return path.split('.').reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], props) as
    | { assetId: string; alt?: string }
    | undefined
}
