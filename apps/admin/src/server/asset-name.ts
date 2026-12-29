// The name a library file is listed under.

/**
 * SQL for that name, with `asset` as `a` and its source file as `s`: the source file's name, else the name kept when
 * the file was stored (brand logos have no source file), else a short one for a logo stored before names were kept.
 * Null for the rest: the caller shows the last part of the object key.
 */
export const shownNameSql = (a: string): string =>
  `coalesce(s.file_name, ${a}.provenance->>'fileName',
     CASE WHEN ${a}.storage_key LIKE 'brand-logos/%' THEN 'logo-' || left(${a}.sha256, 8) || substring(${a}.storage_key from '\\.[a-z]+$') END)`

/** The file name a browser sent, without any folder or control character. */
export const keptFileName = (sent: string): string =>
  // by whole characters: half an emoji is refused by the database
  [
    ...(sent.split(/[\\/]/).at(-1) ?? '')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is removed
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim(),
  ]
    .slice(0, 160)
    .join('')
