import { describe, expect, it } from 'vitest'

import { isAtEnd, playbackFrom } from './playback'

describe('playback', () => {
  it('drives from the departure to the arrival and no further', () => {
    expect(playbackFrom(0, 25.8, 48)).toEqual({ from: 0, to: 26, hoursPerSecond: 26 / 12 })
  })

  it('slows down for short trips so the drive can be followed', () => {
    const { to, hoursPerSecond } = playbackFrom(0, 4.97, 48)
    expect(to / hoursPerSecond).toBe(12) // seconds
  })

  it('continues from where it was paused', () => {
    expect(playbackFrom(3, 4.97, 48)).toMatchObject({ from: 3, to: 5 })
  })

  it('starts over once the truck has arrived', () => {
    expect(isAtEnd(5, 4.97, 48)).toBe(true)
    expect(playbackFrom(5, 4.97, 48)).toMatchObject({ from: 0, to: 5 })
  })

  it('plays the rest of the forecast when started after the arrival', () => {
    expect(playbackFrom(20, 4.97, 48)).toEqual({ from: 20, to: 48, hoursPerSecond: 3 })
    expect(playbackFrom(48, 4.97, 48).from).toBe(0)
  })

  it('reaches the end of the longest timelines', () => {
    expect(playbackFrom(0, 75.4, 76)).toMatchObject({ to: 76, hoursPerSecond: 3 })
  })
})
