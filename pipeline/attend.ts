import { whoIsOnDuty, type DutyAnswer } from '../duty'
import { serverMessages, type ServerMessageKey } from '../server-messages'
import type { Conversation, Message } from '../types'
import type { PipelineDeps } from './deps'

/**
 * Telling a person that a chat needs them (owner 2026-12-23): a notice in eigenEnterprise first (the bell
 * and their devices); an email only when nobody answers within rules.pickupMinutes, or at once when they
 * are not there (do-not-disturb, or outside the duty times).
 *
 * What asks for a person (`askOf`): an escalated chat; a visitor who left their email to be written to;
 * a visitor waiting for the person who holds the chat. A person's answer, in the chat or by email, ends it.
 *
 * Who (`nextStep`): the person on duty, then the default person (the company's owner when none is chosen),
 * then the email to the default person. Without any duty times the default person is always the one.
 * Every step is recorded per ask (person_told), so nobody is told twice.
 */

export type ToldStep = 'seen' | 'bell' | 'bell_default' | 'mail'
export type Told = { step: ToldStep; personId: string; at: Date }
export type Ask = { id: string; kind: 'waiting' | 'email' | 'again' }
export type NextStep = { step: Exclude<ToldStep, 'seen'>; personId: string }

/** Someone who holds a chat is usually typing: they are told only when the visitor waits longer than this. */
export const HOLDER_QUIET_MS = 2 * 60_000
const EXCERPT = 1000

/** What this chat asks a person for now, or null when nothing is unanswered. */
export function askOf(c: Conversation, messages: readonly Message[]): Ask | null {
  if (c.state === 'closed') return null
  const answered = messages.filter((m) => m.author === 'person').at(-1)?.at.getTime() ?? 0
  const consent = c.email && c.consentAt ? c.consentAt.getTime() : 0
  const escalated = c.state === 'waiting' && c.escalatedAt ? c.escalatedAt.getTime() : 0
  if (consent > answered && consent > escalated) return { id: `email:${consent}`, kind: 'email' }
  if (c.state === 'open') return null
  if (escalated > answered) return { id: `waiting:${escalated}`, kind: 'waiting' }
  const open = messages.find((m) => m.author === 'visitor' && m.at.getTime() > answered)
  return open ? { id: `message:${open.id}`, kind: 'again' } : null
}

/** Who is told next, and how; null while there is nothing (more) to do. */
export function nextStep(input: {
  told: readonly Told[]
  /** The person to tell first; null when duty times exist and nobody is on duty now. */
  first: string | null
  /** The default person: told second, and the one who gets the email. */
  last: string
  away: ReadonlySet<string>
  now: Date
  pickupMinutes: number
}): NextStep | null {
  const { told, first, last, away, now, pickupMinutes } = input
  if (!Number.isFinite(pickupMinutes) || pickupMinutes <= 0) throw new Error(`support: pickupMinutes must be positive, got ${pickupMinutes}`)
  if (told.some((t) => t.step === 'mail')) return null
  const second = told.find((t) => t.step === 'bell_default')
  const latest = second ?? told.find((t) => t.step === 'bell')
  if (latest && now.getTime() - latest.at.getTime() < pickupMinutes * 60_000) return null
  if (!latest && first && !away.has(first)) return { step: 'bell', personId: first }
  if (!second && first && latest?.personId !== last && !away.has(last)) return { step: 'bell_default', personId: last }
  return { step: 'mail', personId: last }
}

const visitorName = (c: Conversation): string | null => c.identity?.name ?? c.email ?? c.companyName

/** Takes the chat's next step, if one is due. Answers it, with the duty it was decided on. */
export async function attend(d: PipelineDeps, c: Conversation): Promise<{ step: NextStep; ask: Ask; duty: DutyAnswer } | null> {
  const messages = await d.store.messages(c.id)
  const ask = askOf(c, messages)
  if (!ask) return null
  const now = d.now()
  const told = await d.pipeline.told(c.id, ask.id)
  const plan = await d.store.duty()
  const duty = whoIsOnDuty(now, plan.slots, plan.overrides, plan.defaultPersonId)

  let first: string | null
  let last: string
  if (c.state === 'with_person') {
    if (!c.holderId) throw new Error(`support: conversation ${c.id} is held by nobody`)
    first = last = c.holderId
    const seen = told.find((t) => t.step === 'seen')
    if (!seen) await d.pipeline.recordTold(c.id, ask.id, { step: 'seen', personId: c.holderId, at: now })
    if (!seen || now.getTime() - seen.at.getTime() < HOLDER_QUIET_MS) return null
  } else {
    last = plan.defaultPersonId ?? (await d.ownerId())
    first = duty.onDuty?.personId ?? (plan.slots.length || plan.overrides.length ? null : last)
  }

  const away = new Set<string>()
  for (const id of new Set([first, last])) if (id && (await d.isAway(id))) away.add(id)
  const step = nextStep({ told, first, last, away, now, pickupMinutes: (await d.store.rules()).pickupMinutes })
  if (!step) return null
  if (step.step === 'mail') await mail(d, c, ask, messages, step.personId)
  else await bell(d, c, ask, step)
  return { step, ask, duty }
}

async function bell(d: PipelineDeps, c: Conversation, ask: Ask, step: NextStep): Promise<void> {
  const locale = await d.localeOf(step.personId)
  const t = (key: ServerMessageKey, params: Record<string, string> = {}) => serverMessages.t(key, locale, params)
  const title = step.step === 'bell_default' ? 'ntf_ask_default_title' : (`ntf_ask_${ask.kind}_title` as const)
  const who = visitorName(c) ?? t('ntf_a_visitor')
  // Noticed first, then recorded: the notice is added once per key, so a crash in between repeats nothing.
  await d.notify(step.personId, {
    key: `ask:${c.id}:${ask.id}:${step.step}`,
    title: t(title),
    detail: c.area ? t('ntf_ask_detail_area', { who, area: c.area }) : t('ntf_ask_detail', { who }),
    href: d.deskUrl(c.id),
  })
  await d.pipeline.recordTold(c.id, ask.id, { ...step, at: d.now() })
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** One email to the person, tried once. When it does not go out, the bell says so and why. */
async function mail(d: PipelineDeps, c: Conversation, ask: Ask, messages: readonly Message[], personId: string): Promise<void> {
  // Claimed before it is sent: two runs at once, or a crash after sending, never send it twice.
  if (!(await d.pipeline.recordTold(c.id, ask.id, { step: 'mail', personId, at: d.now() }))) return
  const locale = await d.localeOf(personId)
  const t = (key: ServerMessageKey, params: Record<string, string> = {}) => serverMessages.t(key, locale, params)
  const who = visitorName(c) ?? t('ntf_a_visitor')
  const said = messages.filter((m) => m.author === 'visitor').at(-1)?.text ?? ''
  const quote = said.length > EXCERPT ? `${said.slice(0, EXCERPT)}…` : said
  const link = new URL(d.deskUrl(c.id), await d.origin()).toString()
  const intro = t(ask.kind === 'email' ? 'mail_ask_email' : 'mail_ask_waiting', { who })
  const contact = c.email ? t('mail_ask_contact', { email: c.email }) : null
  const p = (s: string) => `<p>${escapeHtml(s).replace(/\n/g, '<br>')}</p>`
  let why: string | null
  try {
    const sent = await d.mailPerson(personId, {
      subject: t('mail_ask_subject', { who }),
      text: [intro, quote, contact, `${t('mail_ask_open')}: ${link}`, t('mail_ask_footer')].filter(Boolean).join('\n\n'),
      html: [
        p(intro),
        quote ? `<blockquote>${escapeHtml(quote).replace(/\n/g, '<br>')}</blockquote>` : '',
        contact ? p(contact) : '',
        `<p><a href="${escapeHtml(link)}">${escapeHtml(t('mail_ask_open'))}</a></p>`,
        p(t('mail_ask_footer')),
      ].join(''),
    })
    why = sent === 'sent' ? null : t(sent === 'not_set_up' ? 'mail_not_set_up' : 'mail_suppressed')
  } catch (err) {
    console.error(`support: the email about conversation ${c.id} did not go out`, err)
    why = err instanceof Error ? err.message : String(err)
  }
  if (why === null) return
  await d.notify(personId, { key: `ask:${c.id}:${ask.id}:mail_failed`, title: t('ntf_mail_failed_title'), detail: t('ntf_mail_failed_detail', { who, why }).slice(0, 1000), href: d.deskUrl(c.id) })
}
