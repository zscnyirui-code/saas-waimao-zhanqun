/** A stored amount with every digit it has (at least two): rounding or cutting could show more money than there is. */
export function formatMicrosAmount(micros: bigint | number | string): string {
  const value = BigInt(micros)
  const abs = value < 0n ? -value : value
  const fraction = (abs % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '').padEnd(2, '0')
  return `${value < 0n ? '-' : ''}${(abs / 1_000_000n).toLocaleString('en-US')}.${fraction}`
}
