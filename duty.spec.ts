import { describe, expect, it } from 'vitest'
import { instantOf, localOf, notifyTarget, whoIsOnDuty, type DutyAnswer } from './duty'
import type { DutyOverride, DutySlot, Weekday } from './types'

// 2026-12-14 is a Monday. Berlin is UTC+1 in December, New York UTC−5.
const BERLIN = 'Europe/Berlin'
const NY = 'America/New_York'
const at = (iso: string) => new Date(iso)

const slot = (personId: string, weekday: Weekday, start: string, end: string, timeZone = BERLIN, id = `${personId}-${weekday}-${start}`): DutySlot => ({ id, personId, weekday, start, end, timeZone })
const override = (personId: string, from: string, to: string, createdAt = at('2026-12-01T00:00:00Z'), timeZone = BERLIN, id = `o-${personId}-${from}`): DutyOverride => ({
  id,
  personId,
  from,
  to,
  timeZone,
  createdBy: 'u-owner',
  createdAt,
})

// Mon–Fri 9–13 Anna, Mon–Fri 13–17 Ben (Berlin).
const WEEK: DutySlot[] = ([1, 2, 3, 4, 5] as Weekday[]).flatMap((d) => [slot('anna', d, '09:00', '13:00'), slot('ben', d, '13:00', '17:00')])

describe('whoIsOnDuty', () => {
  it('a slot covering now: that person, until the slot ends', () => {
    // Monday 10:30 Berlin = 09:30 UTC.
    expect(whoIsOnDuty(at('2026-12-14T09:30:00Z'), WEEK, [], 'owner')).toEqual({
      onDuty: { personId: 'anna', via: 'slot', until: at('2026-12-14T12:00:00Z') },
      fallback: 'owner',
      nextAt: null,
    })
  })

  it('slot ends are exclusive: 13:00 belongs to the next slot', () => {
    expect(whoIsOnDuty(at('2026-12-14T12:00:00Z'), WEEK, [], 'owner').onDuty?.personId).toBe('ben')
    expect(whoIsOnDuty(at('2026-12-14T11:59:59Z'), WEEK, [], 'owner').onDuty?.personId).toBe('anna')
  })

  it('reads each slot in its own time zone, never the server’s', () => {
    // Monday 09:00–17:00 in New York = 14:00–22:00 UTC.
    const ny = [slot('cleo', 1, '09:00', '17:00', NY)]
    expect(whoIsOnDuty(at('2026-12-14T13:59:00Z'), ny, [], 'owner').onDuty).toBeNull()
    expect(whoIsOnDuty(at('2026-12-14T14:00:00Z'), ny, [], 'owner').onDuty).toMatchObject({ personId: 'cleo', until: at('2026-12-14T22:00:00Z') })
    // Monday 20:00 New York is already Tuesday 02:00 in Berlin: a Berlin Monday slot does not cover it.
    expect(whoIsOnDuty(at('2026-12-15T01:00:00Z'), [slot('anna', 1, '00:00', '24:00')], [], 'owner').onDuty).toBeNull()
  })

  it('a slot until 24:00 lasts to the end of its day', () => {
    const late = [slot('dora', 1, '18:00', '24:00')]
    expect(whoIsOnDuty(at('2026-12-14T22:59:00Z'), late, [], null).onDuty).toMatchObject({ personId: 'dora', until: at('2026-12-14T23:00:00Z') })
    expect(whoIsOnDuty(at('2026-12-14T23:00:00Z'), late, [], null).onDuty).toBeNull()
  })

  it('overlapping slots: the earliest start, then the person id', () => {
    const overlap = [slot('zoe', 1, '10:00', '12:00'), slot('anna', 1, '09:00', '12:00'), slot('ben', 1, '09:00', '12:00')]
    expect(whoIsOnDuty(at('2026-12-14T10:30:00Z'), overlap, [], null).onDuty?.personId).toBe('anna')
  })

  it('an override covering today wins over the slots, all day in its zone, through its last day', () => {
    const o = [override('ben', '2026-12-14', '2026-12-15')]
    expect(whoIsOnDuty(at('2026-12-14T09:30:00Z'), WEEK, o, 'owner')).toEqual({
      onDuty: { personId: 'ben', via: 'override', until: at('2026-12-15T23:00:00Z') },
      fallback: 'owner',
      nextAt: null,
    })
    // Tuesday 23:30 Berlin (22:30 UTC): still covered. Wednesday 00:00 Berlin: back to the slots (none at night).
    expect(whoIsOnDuty(at('2026-12-15T22:30:00Z'), WEEK, o, 'owner').onDuty?.personId).toBe('ben')
    expect(whoIsOnDuty(at('2026-12-15T23:00:00Z'), WEEK, o, 'owner').onDuty).toBeNull()
  })

  it('several overrides cover now: the most recently made one', () => {
    const o = [override('ben', '2026-12-14', '2026-12-14', at('2026-12-01T00:00:00Z')), override('cleo', '2026-12-10', '2026-12-20', at('2026-12-05T00:00:00Z'))]
    expect(whoIsOnDuty(at('2026-12-14T09:30:00Z'), WEEK, o, null).onDuty?.personId).toBe('cleo')
  })

  it('outside every slot: nobody, the default as fallback, and when the next slot begins', () => {
    // Friday 2026-12-18 18:00 Berlin → next is Monday 2026-12-21 09:00 Berlin = 08:00 UTC.
    expect(whoIsOnDuty(at('2026-12-18T17:00:00Z'), WEEK, [], 'owner')).toEqual({ onDuty: null, fallback: 'owner', nextAt: at('2026-12-21T08:00:00Z') })
    // An override starting earlier than the next slot (Sunday) is the next start.
    const o = [override('ben', '2026-12-20', '2026-12-20')]
    expect(whoIsOnDuty(at('2026-12-18T17:00:00Z'), WEEK, o, 'owner').nextAt).toEqual(at('2026-12-19T23:00:00Z'))
  })

  it('nothing planned at all: nobody, no next start; no default set: fallback null', () => {
    expect(whoIsOnDuty(at('2026-12-14T09:30:00Z'), [], [], null)).toEqual({ onDuty: null, fallback: null, nextAt: null })
  })

  it('across a DST change the wall-clock times hold', () => {
    // Sunday 2026-03-29: Berlin goes UTC+1 → UTC+2 at 02:00. A Sunday 09–13 slot is 07:00–11:00 UTC.
    const sun = [slot('anna', 7, '09:00', '13:00')]
    expect(whoIsOnDuty(at('2026-03-29T07:00:00Z'), sun, [], null).onDuty).toMatchObject({ personId: 'anna', until: at('2026-03-29T11:00:00Z') })
    expect(whoIsOnDuty(at('2026-03-29T06:59:00Z'), sun, [], null).onDuty).toBeNull()
  })

  it('fails loud on a malformed slot or override, never guesses', () => {
    expect(() => whoIsOnDuty(at('2026-12-14T09:30:00Z'), [slot('a', 1, '13:00', '09:00')], [], null)).toThrow(/start .* must be before its end/)
    expect(() => whoIsOnDuty(at('2026-12-14T09:30:00Z'), [slot('a', 1, '9:00', '10:00')], [], null)).toThrow(/not a time of day/)
    expect(() => whoIsOnDuty(at('2026-12-14T09:30:00Z'), [slot('a', 8 as Weekday, '09:00', '10:00')], [], null)).toThrow(/Weekday 8 is not 1/)
    expect(() => whoIsOnDuty(at('2026-12-14T09:30:00Z'), [slot('a', 1, '09:00', '10:00', 'Mars/Olympus')], [], null)).toThrow(/not a known time zone/)
    expect(() => whoIsOnDuty(at('2026-12-14T09:30:00Z'), [], [override('a', '2026-12-15', '2026-12-14')], null)).toThrow(/is after its to/)
    expect(() => whoIsOnDuty(at('2026-12-14T09:30:00Z'), [], [override('a', '2026-02-30', '2026-03-01')], null)).toThrow(/not a day/)
  })
})

describe('localOf / instantOf', () => {
  it('round-trip a wall-clock time in a zone', () => {
    expect(localOf(at('2026-12-14T09:30:00Z'), BERLIN)).toEqual({ day: '2026-12-14', weekday: 1, minutes: 630 })
    expect(instantOf('2026-12-14', 630, BERLIN)).toEqual(at('2026-12-14T09:30:00Z'))
    expect(instantOf('2026-07-14', 630, BERLIN)).toEqual(at('2026-07-14T08:30:00Z'))
  })
})

describe('notifyTarget', () => {
  const onDuty = (personId: string, fallback: string | null): DutyAnswer => ({ onDuty: { personId, via: 'slot', until: at('2026-12-14T12:00:00Z') }, fallback, nextAt: null })
  const escalatedAt = at('2026-12-14T10:00:00Z')

  it('the person on duty first', () => {
    expect(notifyTarget({ duty: onDuty('anna', 'owner'), escalatedAt, now: at('2026-12-14T10:01:00Z'), pickupMinutes: 5, away: new Set() })).toEqual({ kind: 'on_duty', personId: 'anna' })
  })

  it('not taken over within pickupMinutes: the default person', () => {
    expect(notifyTarget({ duty: onDuty('anna', 'owner'), escalatedAt, now: at('2026-12-14T10:04:59Z'), pickupMinutes: 5, away: new Set() }).kind).toBe('on_duty')
    expect(notifyTarget({ duty: onDuty('anna', 'owner'), escalatedAt, now: at('2026-12-14T10:05:00Z'), pickupMinutes: 5, away: new Set() })).toEqual({ kind: 'default', personId: 'owner' })
  })

  it('do-not-disturb counts as away: straight to the default person', () => {
    expect(notifyTarget({ duty: onDuty('anna', 'owner'), escalatedAt, now: escalatedAt, pickupMinutes: 5, away: new Set(['anna']) })).toEqual({ kind: 'default', personId: 'owner' })
  })

  it('the default person is the one on duty, or none is set: they stay the one to tell', () => {
    expect(notifyTarget({ duty: onDuty('owner', 'owner'), escalatedAt, now: at('2026-12-14T11:00:00Z'), pickupMinutes: 5, away: new Set() })).toEqual({ kind: 'on_duty', personId: 'owner' })
    expect(notifyTarget({ duty: onDuty('anna', null), escalatedAt, now: at('2026-12-14T11:00:00Z'), pickupMinutes: 5, away: new Set() })).toEqual({ kind: 'on_duty', personId: 'anna' })
  })

  it('nobody on duty: an email reply by the next slot', () => {
    const next = at('2026-12-15T08:00:00Z')
    expect(notifyTarget({ duty: { onDuty: null, fallback: 'owner', nextAt: next }, escalatedAt, now: escalatedAt, pickupMinutes: 5, away: new Set() })).toEqual({ kind: 'email', nextAt: next })
  })

  it('refuses a pickup time that is not positive', () => {
    expect(() => notifyTarget({ duty: onDuty('anna', 'owner'), escalatedAt, now: escalatedAt, pickupMinutes: 0, away: new Set() })).toThrow(/pickupMinutes/)
  })
})
