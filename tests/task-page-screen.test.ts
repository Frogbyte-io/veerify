import { afterEach, describe, expect, it, vi } from 'vitest'
import { PHONE_QUERY, watchPhoneScreen } from '../lib/task-page-screen'

function fakeMatchMedia(initial: boolean) {
  const listeners = new Set<(event: { matches: boolean }) => void>()
  const query = {
    matches: initial,
    addEventListener: (_: string, listener: (event: { matches: boolean }) => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: (event: { matches: boolean }) => void) => listeners.delete(listener),
  }
  const matchMedia = vi.fn(() => query)
  vi.stubGlobal('window', { matchMedia })
  return {
    matchMedia,
    listeners,
    change(matches: boolean) {
      query.matches = matches
      for (const listener of listeners) listener({ matches })
    },
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('watchPhoneScreen', () => {
  it('reports the current form and every crossing of the breakpoint until stopped', () => {
    const media = fakeMatchMedia(false)
    const seen: boolean[] = []
    const stop = watchPhoneScreen((phone) => seen.push(phone))
    expect(media.matchMedia).toHaveBeenCalledWith(PHONE_QUERY)
    media.change(true)
    media.change(false)
    stop()
    expect(media.listeners.size).toBe(0)
    media.change(true)
    expect(seen).toEqual([false, true, false])
  })

  it('treats a server render as a wide screen', () => {
    const seen: boolean[] = []
    watchPhoneScreen((phone) => seen.push(phone))()
    expect(seen).toEqual([false])
  })
})
