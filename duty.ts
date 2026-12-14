import type { DutyOverride, DutySlot, Weekday } from './types'

/**
 * Who is on support duty (plan §3.4), as pure functions over the stored duty: weekly slots, date-range
 * overrides ("I'm covering today") and the default person. Every slot and override names its own time
 * zone; nothing here reads the server's zone.
 *
 *  - An override covering now wins over the slots (the most recently made one, when several do).
 *  - Otherwise the slot covering now (earliest start, then person id, when several do).
 *  - Otherwise nobody is on duty: `nextAt` says when the next slot or override begins (within 8 days),
 *    so the bot can tell a pro visitor "a person replies by email by <then>".
 *  - `fallback` is always the default person: who is told when the person on duty does not take an
 *    escalation over in time (rules.pickupMinutes), or is away (do-not-disturb counts as away).
 */

export type OnDuty = { personId: string; via: 'override' | 'slot'; until: Date }
export type DutyAnswer = { onDuty: OnDuty | null; fallback: string | null; nextAt: Date | null }

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$|^24:00$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86_400_000
const LOOKAHEAD_DAYS = 8

/** Minutes after midnight of HH:MM (`24:00` = 1440); throws on anything else. */
export function minutesOf(hhmm: string): number {
  if (!HHMM.test(hhmm)) throw new Error(`duty: "${hhmm}" is not a time of day (HH:MM, 00:00–24:00)`)
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

/** Throws unless the zone is an IANA time zone this runtime knows. */
export function assertTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
  } catch {
    throw new Error(`duty: "${timeZone}" is not a known time zone (IANA, e.g. Europe/Berlin)`)
  }
}

function assertDay(day: string): void {
  if (!DAY.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`)) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day)
    throw new Error(`duty: "${day}" is not a day (YYYY-MM-DD)`)
}

/** A slot as the store and tools accept it: valid times, start before end, a known zone, weekday 1–7. */
export function assertSlot(s: Pick<DutySlot, 'weekday' | 'start' | 'end' | 'timeZone' | 'personId'>): void {
  if (!Number.isInteger(s.weekday) || s.weekday < 1 || s.weekday > 7) throw new Error(`duty: weekday ${s.weekday} is not 1 (Monday) … 7 (Sunday)`)
  if (minutesOf(s.start) >= minutesOf(s.end)) throw new Error(`duty: a slot's start (${s.start}) must be before its end (${s.end})`)
  if (s.start === '24:00') throw new Error('duty: a slot cannot start at 24:00')
  assertTimeZone(s.timeZone)
  if (!s.personId) throw new Error('duty: a slot names no person')
}

/** An override as the store and tools accept it: from ≤ to, both days, a known zone. */
export function assertOverride(o: Pick<DutyOverride, 'from' | 'to' | 'timeZone' | 'personId'>): void {
  assertDay(o.from)
  assertDay(o.to)
  if (o.from > o.to) throw new Error(`duty: an override's from (${o.from}) is after its to (${o.to})`)
  assertTimeZone(o.timeZone)
  if (!o.personId) throw new Error('duty: an override names no person')
}

type Local = { day: string; weekday: Weekday; minutes: number }

const formatters = new Map<string, Intl.DateTimeFormat>()
function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone)
  if (!f) {
    assertTimeZone(timeZone)
    f = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    formatters.set(timeZone, f)
  }
  return f
}

function wallClock(at: Date, timeZone: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(at).map((p) => [p.type, p.value]))
  return { y: Number(parts.year), mo: Number(parts.month), d: Number(parts.day), h: Number(parts.hour), mi: Number(parts.minute), s: Number(parts.second) }
}

/** The day, ISO weekday and minutes after midnight of an instant in a zone. */
export function localOf(at: Date, timeZone: string): Local {
  const w = wallClock(at, timeZone)
  const day = `${String(w.y).padStart(4, '0')}-${String(w.mo).padStart(2, '0')}-${String(w.d).padStart(2, '0')}`
  return { day, weekday: weekdayOf(day), minutes: w.h * 60 + w.mi }
}

function weekdayOf(day: string): Weekday {
  const js = new Date(`${day}T00:00:00Z`).getUTCDay()
  return (js === 0 ? 7 : js) as Weekday
}

function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)
}

/** The zone's offset from UTC at an instant, in ms. */
function offsetAt(at: number, timeZone: string): number {
  const w = wallClock(new Date(at), timeZone)
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(at / 1000) * 1000
}

/** The instant a wall-clock time (day + minutes after midnight) is in a zone. In a DST gap: the instant after it. */
export function instantOf(day: string, minutes: number, timeZone: string): Date {
  const [y, mo, d] = day.split('-').map(Number)
  const guess = Date.UTC(y, mo - 1, d, 0, minutes)
  const first = guess - offsetAt(guess, timeZone)
  return new Date(guess - offsetAt(first, timeZone))
}

/** Who is on duty at `now` (see the file comment). Throws on a malformed slot or override. */
export function whoIsOnDuty(now: Date, slots: readonly DutySlot[], overrides: readonly DutyOverride[], defaultPersonId: string | null): DutyAnswer {
  slots.forEach(assertSlot)
  overrides.forEach(assertOverride)

  const covering = overrides
    .filter((o) => {
      const { day } = localOf(now, o.timeZone)
      return o.from <= day && day <= o.to
    })
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id))
  if (covering.length > 0) {
    const o = covering[0]
    return { onDuty: { personId: o.personId, via: 'override', until: instantOf(addDays(o.to, 1), 0, o.timeZone) }, fallback: defaultPersonId, nextAt: null }
  }

  const inSlot = slots
    .filter((s) => {
      const l = localOf(now, s.timeZone)
      return l.weekday === s.weekday && minutesOf(s.start) <= l.minutes && l.minutes < minutesOf(s.end)
    })
    .sort((a, b) => minutesOf(a.start) - minutesOf(b.start) || a.personId.localeCompare(b.personId))
  if (inSlot.length > 0) {
    const s = inSlot[0]
    const { day } = localOf(now, s.timeZone)
    return { onDuty: { personId: s.personId, via: 'slot', until: instantOf(day, minutesOf(s.end), s.timeZone) }, fallback: defaultPersonId, nextAt: null }
  }

  return { onDuty: null, fallback: defaultPersonId, nextAt: nextStart(now, slots, overrides) }
}

/** The earliest start of a slot or override after `now`, within LOOKAHEAD_DAYS; null when none. */
function nextStart(now: Date, slots: readonly DutySlot[], overrides: readonly DutyOverride[]): Date | null {
  const horizon = now.getTime() + LOOKAHEAD_DAYS * DAY_MS
  let best: number | null = null
  const consider = (t: Date) => {
    const ms = t.getTime()
    if (ms > now.getTime() && ms <= horizon && (best === null || ms < best)) best = ms
  }
  for (const s of slots) {
    const today = localOf(now, s.timeZone).day
    for (let n = 0; n <= LOOKAHEAD_DAYS; n++) {
      const day = addDays(today, n)
      if (weekdayOf(day) === s.weekday) consider(instantOf(day, minutesOf(s.start), s.timeZone))
    }
  }
  for (const o of overrides) consider(instantOf(o.from, 0, o.timeZone))
  return best === null ? null : new Date(best)
}

/**
 * Whom an escalation (pro only) notifies now (plan §3.4): the person on duty first; when they are away
 * (do-not-disturb) or have not taken it over within `pickupMinutes` of the escalation, the default
 * person. Outside every slot: nobody is pushed; the visitor gets an email reply by `nextAt`.
 */
export type NotifyTarget = { kind: 'on_duty' | 'default'; personId: string } | { kind: 'email'; nextAt: Date | null }

export function notifyTarget(input: {
  duty: DutyAnswer
  escalatedAt: Date
  now: Date
  pickupMinutes: number
  /** People who count as not available (do-not-disturb). */
  away: ReadonlySet<string>
}): NotifyTarget {
  const { duty, escalatedAt, now, pickupMinutes, away } = input
  if (!Number.isFinite(pickupMinutes) || pickupMinutes <= 0) throw new Error(`duty: pickupMinutes must be positive, got ${pickupMinutes}`)
  if (!duty.onDuty) return { kind: 'email', nextAt: duty.nextAt }
  const late = now.getTime() - escalatedAt.getTime() >= pickupMinutes * 60_000
  if (!late && !away.has(duty.onDuty.personId)) return { kind: 'on_duty', personId: duty.onDuty.personId }
  if (duty.fallback && duty.fallback !== duty.onDuty.personId) return { kind: 'default', personId: duty.fallback }
  // The default person is the one on duty (or none is set): they stay the one to tell.
  return { kind: 'on_duty', personId: duty.onDuty.personId }
}
