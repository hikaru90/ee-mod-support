import { notifyTarget, whoIsOnDuty, type NotifyTarget } from '../duty'
import type { EscalationReason } from '../escalation'
import { supportMessages } from '../messages'
import { serverMessages } from '../server-messages'
import type { Conversation, Duty } from '../types'
import type { PipelineDeps } from './deps'
import { formatWhen } from './text'

/**
 * Escalation (plan §3.4, pro only; escalation.ts decided it): the chat waits for us, the person on duty
 * is pushed (do-not-disturb counts as away → the default person). Nobody takes over within
 * rules.pickupMinutes → `checkPickups` (the tick) pushes the default person. Outside every slot nobody
 * is pushed: the visitor is told a person replies by email by the next slot. Each push is recorded per
 * escalation and target, so a re-run never pushes twice.
 */

export type EscalationOutcome = { target: NotifyTarget; visitorNotice: 'waiting' | 'by_email' | 'ask_email'; nextAtText: string | null }

const zoneOf = (duty: Duty): string => {
  const z = duty.slots[0]?.timeZone ?? duty.overrides[0]?.timeZone
  if (!z) throw new Error('support: a next duty time without any slot or override')
  return z
}

async function awaySet(d: PipelineDeps, ids: (string | null | undefined)[]): Promise<Set<string>> {
  const away = new Set<string>()
  for (const id of ids) if (id && (await d.isAway(id))) away.add(id)
  return away
}

async function pushOnce(d: PipelineDeps, c: Conversation, escalatedAt: Date, target: NotifyTarget): Promise<void> {
  if (target.kind === 'email') {
    await d.pipeline.recordNotice(c.id, escalatedAt, 'email', null, d.now())
    return
  }
  if (!(await d.pipeline.recordNotice(c.id, escalatedAt, target.kind, target.personId, d.now()))) return
  const locale = await d.localeOf(target.personId)
  const tier = supportMessages.t(`support_tier_${c.tier}`, locale)
  await d.push(target.personId, {
    title: serverMessages.t(target.kind === 'default' ? 'ntf_push_default_title' : 'ntf_push_title', locale),
    body: c.area ? serverMessages.t('ntf_push_body_area', locale, { tier, area: c.area }) : serverMessages.t('ntf_push_body', locale, { tier }),
    url: d.deskUrl(c.id),
    tag: `support-${c.id}`,
    requireInteraction: true,
  })
}

/** Marks the chat waiting, emits support.escalated and pushes whoever is to be told now. */
export async function escalate(d: PipelineDeps, c: Conversation, reason: EscalationReason): Promise<EscalationOutcome> {
  const now = d.now()
  const escalatedAt = c.state === 'waiting' && c.escalatedAt ? c.escalatedAt : now
  const conv = c.state === 'waiting' ? c : await d.store.updateConversation(c.id, { state: 'waiting', escalatedAt })
  const rules = await d.store.rules()
  const duty = await d.store.duty()
  const answer = whoIsOnDuty(now, duty.slots, duty.overrides, duty.defaultPersonId)
  const away = await awaySet(d, [answer.onDuty?.personId])
  const target = notifyTarget({ duty: answer, escalatedAt, now, pickupMinutes: rules.pickupMinutes, away })
  await pushOnce(d, conv, escalatedAt, target)
  await d.emit('support.escalated', {
    conversationId: c.id,
    reason,
    tier: c.tier,
    area: c.area,
    notified: target.kind === 'email' ? null : target.personId,
    byEmail: target.kind === 'email',
  })
  if (target.kind !== 'email') return { target, visitorNotice: 'waiting', nextAtText: null }
  const nextAtText = target.nextAt ? formatWhen(target.nextAt, c.language, zoneOf(duty)) : null
  return { target, visitorNotice: conv.email ? 'by_email' : 'ask_email', nextAtText }
}

/** The tick: waiting chats nobody took over within the pickup time → the default person is pushed (once). */
export async function checkPickups(d: PipelineDeps): Promise<number> {
  const now = d.now()
  const rules = await d.store.rules()
  const duty = await d.store.duty()
  const answer = whoIsOnDuty(now, duty.slots, duty.overrides, duty.defaultPersonId)
  const away = await awaySet(d, [answer.onDuty?.personId])
  let pushed = 0
  for (const c of await d.store.conversations({ states: ['waiting'], limit: 500 })) {
    if (!c.escalatedAt) continue
    const target = notifyTarget({ duty: answer, escalatedAt: c.escalatedAt, now, pickupMinutes: rules.pickupMinutes, away })
    if (target.kind !== 'default') continue
    const before = await d.pipeline.notices(c.id, c.escalatedAt)
    if (before.includes('default')) continue
    await pushOnce(d, c, c.escalatedAt, target)
    pushed++
  }
  return pushed
}
