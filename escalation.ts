import type { Tier } from './types'
import type { MessageIntent, YesNo } from './decision-kinds'

/**
 * Escalate or not (plan §2.3): plain rules over Clef's answers, no model, no score.
 *
 *  - `visitor` and `user` (free tiers) never reach a person (owner 2026-12-14, "for now"); a question the
 *    AI could not answer becomes a Knowledge gap instead.
 *  - `pro` escalates when the visitor pressed "Talk to a person", when Clef's intent is `wants_person`,
 *    or when Clef's `support.needs_person` says yes.
 *
 * `needsPerson` is Clef's answer when it was asked, `not_asked` otherwise; `askNeedsPerson` says when the
 * pipeline should ask it (only pro, and only when nothing has escalated already), so a free tier never
 * spends a Clef call on a question whose answer changes nothing.
 */

/** The tiers with a route to a person. A per-tier setting can open others later (plan §9.3). */
export const TIERS_WITH_A_PERSON: readonly Tier[] = ['pro']

export type EscalationInput = {
  tier: Tier
  /** The visitor pressed "Talk to a person" (the widget shows it to pro only). */
  talkToPerson: boolean
  /** Clef's `support.message_intent`, null when Clef gave no answer. */
  intent: MessageIntent | null
  /** Clef's `support.needs_person`, or `not_asked`. */
  needsPerson: YesNo | 'not_asked'
}

export type EscalationReason = 'talk_to_person' | 'wants_person' | 'needs_person'
export type Escalation = { escalate: true; reason: EscalationReason } | { escalate: false; reason: 'free_tier' | 'not_needed' }

export function reachesPerson(tier: Tier): boolean {
  return TIERS_WITH_A_PERSON.includes(tier)
}

export function shouldEscalate(input: EscalationInput): Escalation {
  if (!reachesPerson(input.tier)) return { escalate: false, reason: 'free_tier' }
  if (input.talkToPerson) return { escalate: true, reason: 'talk_to_person' }
  if (input.intent === 'wants_person') return { escalate: true, reason: 'wants_person' }
  if (input.needsPerson === 'yes') return { escalate: true, reason: 'needs_person' }
  return { escalate: false, reason: 'not_needed' }
}

/** Whether Clef's `support.needs_person` is worth asking: pro, and nothing escalated it already. */
export function askNeedsPerson(input: Omit<EscalationInput, 'needsPerson'>): boolean {
  return reachesPerson(input.tier) && !input.talkToPerson && input.intent !== 'wants_person'
}
