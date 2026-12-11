import { describe, expect, it } from 'vitest'
import {
  snoozeFromLocalInput,
  snoozeInputError,
  snoozeNextMonday,
  snoozeTomorrow,
  toLocalInput,
  undoStatusPatch,
} from '~/lib/support-snooze'
import { diffConversationPatch } from '~/server/utils/conversation-activity'
import { updatesForInboundReply } from '~/server/utils/inbound-threading'

describe('snooze times (#39)', () => {
  it('offers tomorrow and next Monday at 9:00 local time', () => {
    const wednesday = new Date(2026, 11, 9, 15, 30)
    expect(snoozeTomorrow(wednesday)).toEqual(new Date(2026, 11, 10, 9, 0))
    expect(snoozeNextMonday(wednesday)).toEqual(new Date(2026, 11, 14, 9, 0))
    // On a Monday, next Monday is a week ahead.
    expect(snoozeNextMonday(new Date(2026, 11, 14, 8, 0))).toEqual(new Date(2026, 11, 21, 9, 0))
  })

  it('takes a custom time only in the future and within 365 days', () => {
    const now = new Date(2026, 11, 9, 15, 30)
    expect(snoozeFromLocalInput(toLocalInput(new Date(2026, 11, 9, 16, 0)), now)).toEqual(new Date(2026, 11, 9, 16, 0))
    expect(snoozeFromLocalInput(toLocalInput(new Date(2026, 11, 9, 15, 0)), now)).toBeNull()
    expect(snoozeFromLocalInput('', now)).toBeNull()
    expect(snoozeFromLocalInput(toLocalInput(new Date(2027, 11, 8, 15, 0)), now)).toEqual(new Date(2027, 11, 8, 15, 0))
    expect(snoozeFromLocalInput(toLocalInput(new Date(2027, 11, 10, 15, 0)), now)).toBeNull()
  })
})

describe('snooze input checks (#39)', () => {
  it('refuses a time skipped by a daylight-saving change instead of moving it', () => {
    const tz = process.env.TZ
    process.env.TZ = 'America/New_York'
    try {
      const now = new Date(2027, 2, 1, 12, 0)
      expect(snoozeInputError('2027-03-14T02:30', now)).toMatch(/clock change/)
      expect(snoozeFromLocalInput('2027-03-14T02:30', now)).toBeNull()
      expect(snoozeInputError('2027-03-14T03:30', now)).toBeNull()
      expect(snoozeFromLocalInput('2027-03-14T03:30', now)).toEqual(new Date(2027, 2, 14, 3, 30))
    } finally {
      if (tz === undefined) delete process.env.TZ
      else process.env.TZ = tz
    }
  })

  it('says why a past or too-distant time is refused', () => {
    const now = new Date(2026, 11, 9, 15, 30)
    expect(snoozeInputError('', now)).toBeNull()
    expect(snoozeInputError(toLocalInput(new Date(2026, 11, 9, 15, 0)), now)).toMatch(/future/)
    expect(snoozeInputError(toLocalInput(new Date(2027, 11, 10, 15, 0)), now)).toMatch(/365 days/)
  })
})

describe('undoing a status change (#39)', () => {
  const now = new Date('2026-12-10T12:00:00Z')

  it('brings a snooze back with its wake time', () => {
    expect(undoStatusPatch({ status: 'snoozed', snoozedUntil: '2026-12-11T09:00:00.000Z' }, now)).toEqual({
      status: 'snoozed',
      snoozedUntil: '2026-12-11T09:00:00.000Z',
    })
    expect(undoStatusPatch({ status: 'snoozed', snoozedUntil: null }, now)).toEqual({
      status: 'snoozed',
      snoozedUntil: null,
    })
  })

  it('brings it back open when its wake time has passed meanwhile', () => {
    expect(undoStatusPatch({ status: 'snoozed', snoozedUntil: '2026-12-10T11:59:00.000Z' }, now)).toEqual({
      status: 'open',
    })
  })

  it('restores any other status as it was', () => {
    expect(undoStatusPatch({ status: 'pending', snoozedUntil: null }, now)).toEqual({ status: 'pending' })
  })
})

describe('snooze in a conversation patch (#39)', () => {
  const now = new Date('2026-12-10T12:00:00Z')
  const until = new Date('2026-12-11T09:00:00Z')

  it('stores the wake time with status snoozed', () => {
    const { changes, updates } = diffConversationPatch(
      { status: 'open' },
      { status: 'snoozed', snoozedUntil: until },
      now
    )
    expect(updates).toMatchObject({ status: 'snoozed', snoozedUntil: until })
    expect(changes).toEqual([{ field: 'status', from: 'open', to: 'snoozed' }])
  })

  it('changes only the wake time while snoozed, and any other status clears it', () => {
    const later = new Date('2026-12-14T09:00:00Z')
    expect(diffConversationPatch({ status: 'snoozed', snoozedUntil: until }, { snoozedUntil: later }, now)).toEqual({
      changes: [],
      updates: { snoozedUntil: later },
    })
    expect(
      diffConversationPatch({ status: 'snoozed', snoozedUntil: until }, { status: 'open' }, now).updates
    ).toMatchObject({ status: 'open', snoozedUntil: null })
    // The same wake time again changes nothing.
    expect(
      diffConversationPatch({ status: 'snoozed', snoozedUntil: until }, { snoozedUntil: new Date(until) }, now)
    ).toEqual({
      changes: [],
      updates: {},
    })
  })

  it('a customer reply reopens a snoozed conversation early', () => {
    const at = new Date('2026-12-10T12:00:00Z')
    expect(updatesForInboundReply({ status: 'snoozed' }, at, at)).toMatchObject({ status: 'open', snoozedUntil: null })
  })
})
