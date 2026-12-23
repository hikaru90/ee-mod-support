import type { EscalationReason } from '../escalation'
import type { Conversation, Duty } from '../types'
import { attend } from './attend'
import type { PipelineDeps } from './deps'
import { formatWhen } from './text'

/**
 * Escalation (plan §3.4, pro only; escalation.ts decided it): the chat waits for us and a person is told
 * (attend.ts: a notice first, an email when nobody answers or nobody is there). When only the email went
 * out nobody is there now: the visitor is told a person replies by email, by the next slot if one is planned.
 */

export type EscalationOutcome = { visitorNotice: 'waiting' | 'by_email' | 'ask_email'; nextAtText: string | null }

const zoneOf = (duty: Duty): string => {
  const z = duty.slots[0]?.timeZone ?? duty.overrides[0]?.timeZone
  if (!z) throw new Error('support: a next duty time without any slot or override')
  return z
}

/** Marks the chat waiting, tells whoever is to be told now and emits support.escalated. */
export async function escalate(d: PipelineDeps, c: Conversation, reason: EscalationReason): Promise<EscalationOutcome> {
  const conv = c.state === 'waiting' && c.escalatedAt ? c : await d.store.updateConversation(c.id, { state: 'waiting', escalatedAt: d.now() })
  const done = await attend(d, conv)
  const byEmail = done?.step.step === 'mail'
  await d.emit('support.escalated', {
    conversationId: c.id,
    reason,
    tier: c.tier,
    area: c.area,
    notified: done && !byEmail ? done.step.personId : null,
    byEmail,
  })
  if (!byEmail) return { visitorNotice: 'waiting', nextAtText: null }
  const nextAt = done.duty.nextAt
  return { visitorNotice: conv.email ? 'by_email' : 'ask_email', nextAtText: nextAt ? formatWhen(nextAt, c.language, zoneOf(await d.store.duty())) : null }
}
