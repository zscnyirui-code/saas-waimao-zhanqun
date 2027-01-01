// Puck starts a timer of 500 ms when an editor opens and does not stop it when the editor closes. A file whose last test
// ends sooner took the window away under it, and the run failed with "window is not defined" though every test had passed.
// So a file that opened an editor ends only when that timer has run.
import { afterAll } from 'vitest'

const PUCK_TIMER = 500
// kept from the start: a test may leave other timers in their place
const wait = globalThis.setTimeout

afterAll(async () => {
  if (typeof window === 'undefined' || !('__PUCK_INTERNAL_DO_NOT_USE' in window)) return
  await new Promise((done) => wait(done, PUCK_TIMER + 100))
})
