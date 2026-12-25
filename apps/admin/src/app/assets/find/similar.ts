// 差值感知哈希：缩到 9×8 灰度，比较相邻像素。缩放、重新压缩后的同一张图，64 位里只差几位。
export function differenceHash(rgba: Uint8ClampedArray): boolean[] {
  const gray = (i: number) => 299 * (rgba[i * 4] ?? 0) + 587 * (rgba[i * 4 + 1] ?? 0) + 114 * (rgba[i * 4 + 2] ?? 0)
  const bits: boolean[] = []
  for (let y = 0; y < 8; y += 1) for (let x = 0; x < 8; x += 1) bits.push(gray(y * 9 + x) > gray(y * 9 + x + 1))
  return bits
}

const MAX_DISTANCE = 6

/** 相近的图归成组（传递归并），只返回两张及以上的组。 */
export function similarGroups(hashes: ReadonlyMap<string, readonly boolean[]>): string[][] {
  const groups: string[][] = []
  for (const [id, hash] of hashes) {
    const near = (other: string) => hashes.get(other)?.filter((bit, i) => bit !== hash[i]).length ?? 64
    const hits = groups.filter((group) => group.some((other) => near(other) <= MAX_DISTANCE))
    const merged = [...hits.flat(), id]
    for (const hit of hits) groups.splice(groups.indexOf(hit), 1)
    groups.push(merged)
  }
  return groups.filter((group) => group.length > 1)
}
