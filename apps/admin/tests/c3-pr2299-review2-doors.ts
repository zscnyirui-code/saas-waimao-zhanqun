// One server call held at a time, for the tests of review round 2 of PR #2299. It imports nothing of the app, so a mock can use it.
/** The calls of a colour, in order (the read, the check, the save, the answer of the save), and those of a look */
export type Call = 'read' | 'check' | 'save' | 'saved' | 'look' | 'look saved'

const door = { at: null as Call | null, reached: false, open: () => {} }
/** The next call of this kind waits until `letGo` */
export const hold = (at: Call) => {
  door.at = at
  door.reached = false
}
export const isHeld = () => door.reached
export const letGo = () => {
  door.at = null
  door.open()
  door.open = () => {}
}
export const pass = async (call: Call) => {
  if (door.at !== call) return
  door.at = null
  door.reached = true
  await new Promise<void>((go) => {
    door.open = go
  })
}
