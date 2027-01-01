// The answers of the theme reads, held back and let go by a test. It imports nothing of the app, so a mock can use it.
export const reads = { holding: false, asked: 0, waiting: [] as (() => void)[] }

/** The answer is what the site was when it was asked; while reads are held, it arrives only when the test lets it */
export async function answered<T>(read: () => Promise<T>): Promise<T> {
  const held = reads.holding
  if (held) reads.asked += 1
  const answer = await read()
  if (held) await new Promise<void>((go) => reads.waiting.push(go))
  return answer
}
/** The held answers that are under way have all been read from the site and wait at the door */
export const readsAreIn = () => reads.asked > 0 && reads.waiting.length === reads.asked
export const letReadsAnswer = () => {
  reads.asked = 0
  for (const go of reads.waiting.splice(0)) go()
}
export const resetReads = () => {
  reads.holding = false
  letReadsAnswer()
}
