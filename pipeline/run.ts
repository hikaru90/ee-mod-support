import {
  ANSWER_SAFE,
  ANSWERABLE,
  MESSAGE_INTENT,
  MOOD,
  NEEDS_PERSON,
  URGENCY,
  MESSAGE_AREA,
  type MessageInput,
  type MessageIntent,
  type YesNo,
} from '../decision-kinds'
import { askNeedsPerson, reachesPerson, shouldEscalate, type Escalation } from '../escalation'
import { isLlmNotConfigured, type ModuleDecisionResult } from 'eigen-sdk/official'
import { ABUSE_BLOCK_HOURS, SUPPORT_PAGE, type Conversation, type Message, type MessageSource, type Mood } from '../types'
import { serverMessages } from '../server-messages'
import type { PipelineDeps } from './deps'
import { attend } from './attend'
import { escalate } from './escalate'
import { searchKnowledge, type Passage } from './knowledge'
import { citedPassages, replyFacts, replyPrompt, searchPrompt, unavailableText, withoutMarkers, type Happened, type Judged } from './text'
import type { VisitorMessageInput } from './index'

/**
 * One run per visitor message (owner 2026-12-24): Clef judges, the LLM answers. Every reply a visitor
 * reads is written by the LLM; no category has a sentence of its own.
 *
 *   Clef: intent, area, mood, urgency ┐
 *   search (the allowlist only)       ┴→ Clef: do the passages answer it? does a person need to come in?
 *   → what the system does about it (escalation.ts's rules, an ask for an email, closing a spam chat)
 *   → the LLM writes the one reply from all of that → Clef: answer_safe → sent.
 *
 * A draft that is not safe is written again, knowing what was turned down; after MAX_DRAFTS the message
 * fails visibly (failVisibly), never a stand-in sentence. Every step's result is recorded per message
 * (pipeline_step) before the next runs, so a re-run after a crash reads what was decided and never asks,
 * writes or sends twice. A Clef question that comes back `pending` or `observed` is "unclear" to the
 * writer, and never counts as safe.
 */

const MAX_DRAFTS = 3
const HISTORY = 20

type Understood = { intent: MessageIntent | null; area: string | null; mood: Mood | null; urgency: string | null }
type Written = { text: string; costUsd: number }

/** Clef's choice, or null for "couldn't decide" (pending / observed), each outcome named. */
function choiceOf<C extends string>(r: ModuleDecisionResult<C>): C | null {
  switch (r.outcome) {
    case 'decided':
      return r.choice
    case 'pending':
    case 'observed':
      return null
    default:
      throw new Error(`support: Clef answered an unknown outcome ${(r as { outcome: unknown }).outcome}`)
  }
}

/** The first email address in a visitor's text: syntax only (they were asked to leave one, plan §2.4). */
export function emailIn(text: string): string | null {
  const m = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(text)
  return m ? m[0].toLowerCase() : null
}

export async function runVisitorMessage(d: PipelineDeps, input: VisitorMessageInput): Promise<void> {
  const conv0 = await d.store.conversation(input.conversationId)
  if (!conv0) throw new Error(`support: no conversation ${input.conversationId}`)
  const all = await d.store.messages(conv0.id)
  const at = all.findIndex((m) => m.id === input.messageId)
  if (at < 0) throw new Error(`support: no message ${input.messageId} in conversation ${conv0.id}`)
  const msg = all[at]
  if (msg.author !== 'visitor') throw new Error(`support: message ${msg.id} is not the visitor's`)
  const once = <T>(step: string, run: () => Promise<T>) => onceFor(d, msg.id, step, run)

  // The first visitor message starts the conversation.
  if (!all.slice(0, at).some((m) => m.author === 'visitor'))
    await once('started', async () => {
      await d.emit('support.conversation_started', { conversationId: conv0.id, siteId: conv0.siteId, tier: conv0.tier })
      return true
    })

  // An email the visitor left goes on the conversation (support.ask_email). Written after the bot asked
  // for it, the visitor saw the consent line with the ask (plan §2.4): that is their consent.
  let conv = conv0
  const left = emailIn(msg.text)
  if (left && !conv.email) conv = await d.store.updateConversation(conv.id, { email: left })
  if (left && conv.email === left && !conv.consentAt && conv.emailAskedAt && conv.emailAskedAt.getTime() <= msg.at.getTime()) {
    conv = await d.store.updateConversation(conv.id, { consentAt: msg.at })
    await contactOnConsent(d, conv.id)
  }

  // A person holds it, it waits for one, or it is closed: the bot stays quiet. A message that made the chat
  // wait itself (a re-run after a crash) still gets its reply.
  if (conv.state !== 'open' && !(conv.state === 'waiting' && (await d.pipeline.step(msg.id, 'escalate')))) return

  // The button comes after the last message and its reply: both are part of the conversation then.
  const until = input.talkToPerson ? all.length : at
  const history = all.slice(Math.max(0, until - HISTORY), until).map((m) => `${m.author}: ${m.text}`)
  const base: MessageInput = { conversationId: conv.id, messageId: msg.id, text: msg.text, history }

  await d.publish(conv.id, { type: 'typing', on: true })
  try {
    await answer(d, conv, msg, base, input.talkToPerson, left !== null && conv.email === left && conv0.email !== left, once)
  } finally {
    await d.publish(conv.id, { type: 'typing', on: false })
  }
}

/**
 * Runs a visitor message (runVisitorMessage); when it fails because the company's AI is not ready (a
 * slot does not resolve: the gateway's LlmNotConfiguredError, or the readiness check after the failure
 * names a problem), the message is AI-unavailable (aiUnavailable) and counts as handled: no other model
 * answers instead. Any other failure throws as before (the tick re-runs it).
 */
export async function answerOrUnavailable(d: PipelineDeps, input: VisitorMessageInput): Promise<'answered' | 'ai_unavailable'> {
  try {
    await runVisitorMessage(d, input)
    return 'answered'
  } catch (err) {
    const readiness = await d.aiReadiness()
    if (readiness.ready && !isLlmNotConfigured(err)) throw err
    const why = readiness.ready ? (err instanceof Error ? err.message : String(err)) : readiness.problems.map((p) => `${p.slot}: ${p.message}`).join(' ')
    await aiUnavailable(d, input, why)
    console.error(`support: the company's AI is not ready; conversation ${input.conversationId} message ${input.messageId} failed (${why})`)
    return 'ai_unavailable'
  }
}

/**
 * The AI is not ready (plan/phase-support-channels.md §9): the visitor's message is marked failed for the
 * desk with the reason, the visitor gets the fixed "unavailable" line (en/de), and every admin gets a bell
 * notice pointing at Support settings (one per admin and day). Each step once per message.
 */
export async function aiUnavailable(d: PipelineDeps, input: VisitorMessageInput, why: string): Promise<void> {
  await failVisibly(d, input, why, (locale) => ({
    key: `ai-unavailable:${d.now().toISOString().slice(0, 10)}`,
    title: serverMessages.t('ntf_unready_title', locale),
    detail: serverMessages.t('ntf_unready_detail', locale, { why }),
    href: `${SUPPORT_PAGE}/settings`,
  }))
}

/**
 * Any other failure that kept failing (the tick's last re-run, chores.ts): never silent. The message is
 * marked failed in the desk with the error, the visitor gets the "unavailable" line instead of waiting
 * for an answer that will not come, and every admin gets a bell notice that opens the chat.
 */
export async function answerFailed(d: PipelineDeps, input: VisitorMessageInput, why: string): Promise<void> {
  await failVisibly(d, input, why, (locale) => ({
    key: `answer-failed:${input.messageId}`,
    title: serverMessages.t('ntf_failed_title', locale),
    detail: serverMessages.t('ntf_failed_detail', locale, { why }),
    href: d.deskUrl(input.conversationId),
  }))
}

async function failVisibly(d: PipelineDeps, input: VisitorMessageInput, why: string, notice: Parameters<PipelineDeps['notifyAdmins']>[0]): Promise<void> {
  const conv = await d.store.conversation(input.conversationId)
  if (!conv) throw new Error(`support: no conversation ${input.conversationId}`)
  const once: Once = (step, run) => onceFor(d, input.messageId, step, run)
  await once('unavailable:failed', async () => {
    await d.store.markMessageFailed(input.messageId, why, d.now())
    return true
  })
  await sendOnce(d, conv, once, 'reply:unavailable', unavailableText(conv.language), [])
  await once('unavailable:notified', async () => {
    await d.notifyAdmins(notice)
    return true
  })
}

async function onceFor<T>(d: PipelineDeps, messageId: string, step: string, run: () => Promise<T>): Promise<T> {
  const done = await d.pipeline.step<T>(messageId, step)
  if (done) return done.result
  return d.pipeline.recordStep(messageId, step, await run(), d.now())
}

type Once = <T>(step: string, run: () => Promise<T>) => Promise<T>

/** What a visitor can want that needs the knowledge: left unanswered, it is a gap for the team and the offer to write back. */
const NEEDS_KNOWLEDGE: ReadonlySet<MessageIntent | null> = new Set<MessageIntent | null>(['question', 'problem', 'billing', 'sales_interest', 'complaint', null])
/** Nothing is asked of the company, so there is nothing a person would need to take over. */
const NOTHING_ASKED: ReadonlySet<MessageIntent | null> = new Set<MessageIntent | null>(['greeting', 'thanks', 'off_topic'])

async function answer(d: PipelineDeps, conv: Conversation, msg: Message, base: MessageInput, talkToPerson: boolean, leftEmail: boolean, once: Once): Promise<void> {
  const rules = await d.store.rules()
  const company = await d.companyName()
  // Over the cost cap the bot stops answering: nothing is searched, the LLM only says so.
  const capped = await once('capped', async () => (await d.pipeline.costUsd(conv.id)) * 100 >= rules.costCapCents)

  // 1. Clef understands while the knowledge is searched.
  const [u, { asked, passages }] = await Promise.all([
    once<Understood>('understand', async () => {
      const [intent, area, mood, urgency] = await Promise.all([
        d.decide(MESSAGE_INTENT, base),
        rules.areas.length >= 2 ? d.decide(MESSAGE_AREA, { ...base, areas: rules.areas }) : null,
        d.decide(MOOD, base),
        d.decide(URGENCY, base),
      ])
      return { intent: choiceOf(intent), area: area && choiceOf(area), mood: choiceOf(mood), urgency: choiceOf(urgency) }
    }),
    capped ? Promise.resolve<Found>({ passages: [] }) : find(d, conv, base, company, once),
  ])
  if (u.area !== conv.area || (u.mood && u.mood !== conv.mood))
    conv = await d.store.updateConversation(conv.id, { area: u.area ?? conv.area, mood: u.mood ?? conv.mood })

  // 2. Clef: do the passages answer it?
  const answerable = capped || !passages.length ? null : await once('answerable', async () => choiceOf(await d.decide(ANSWERABLE, { ...base, asked, passages })))
  const known = answerable === 'yes' || answerable === 'partly'
  await d.pipeline.setMessageAnswers(
    msg.id,
    Object.fromEntries(
      Object.entries({ 'support.message_intent': u.intent, 'support.message_area': u.area, 'support.mood': u.mood, 'support.urgency': u.urgency, 'support.answerable': answerable }).filter(
        (e): e is [string, string] => e[1] !== null,
      ),
    ),
  )

  // 3. What happens about it. Spam or abuse (plan §4.3) closes a chat only the second time, only on a
  // website: one reading can be wrong, and a customer (proven by the pass) is never closed out or refused.
  const spam = u.intent === 'spam_abuse' && !(talkToPerson && conv.tier !== 'visitor')
  const closing = spam && conv.tier === 'visitor' && (await abusedBefore(d, conv, msg))
  const needsPerson: YesNo | 'not_asked' =
    !spam && !capped && !NOTHING_ASKED.has(u.intent) && askNeedsPerson({ tier: conv.tier, talkToPerson, intent: u.intent })
      ? await once('needs_person', async () => choiceOf(await d.decide(NEEDS_PERSON, { ...base, intent: u.intent, mood: u.mood, aiCouldAnswer: known })) ?? 'no')
      : 'not_asked'
  const rule: Escalation = spam ? { escalate: false, reason: 'not_needed' } : shouldEscalate({ tier: conv.tier, talkToPerson, intent: u.intent, needsPerson })
  // The button runs the last message again, which has its reply already: what happens now is a step of its own.
  const run = talkToPerson ? 'person' : 'reply'
  // An address left in the chat is saved, on a re-run too (the conversation has it by then).
  const emailNoted = await once('email_noted', async () => leftEmail)
  const noPerson = u.intent === 'wants_person' && !reachesPerson(conv.tier)
  const unanswered = !capped && !known && !emailNoted && NEEDS_KNOWLEDGE.has(u.intent)

  const happened = await once<Happened[]>(`${run}:happened`, async () => {
    if (rule.escalate) {
      const out = await once('escalate', () => escalate(d, conv, rule.reason))
      const told: Happened = out.visitorNotice === 'waiting' ? { what: 'waiting' } : out.visitorNotice === 'by_email' ? { what: 'by_email', when: out.nextAtText } : { what: 'ask_email_for_person' }
      return talkToPerson ? [{ what: 'pressed_person' }, told] : [told]
    }
    if (closing) return [{ what: 'closing' }]
    const out: Happened[] = []
    if (emailNoted) out.push({ what: 'email_noted' })
    if (noPerson) out.push({ what: 'no_person' })
    if (capped) return [...out, { what: 'cost_cap' }]
    // Once per chat: on sales interest, a wish for a person we cannot send, and when we could not answer (owner 2026-12-23).
    if (!conv.email && !conv.emailAskedAt && (unanswered || noPerson || u.intent === 'sales_interest')) out.push({ what: 'ask_email' })
    return out
  })

  // 4. The LLM writes the one reply, 5. Clef checks it.
  const sent = await reply(d, conv, msg, base, once, run, { company, asked, judged: { ...u, answerable }, passages, docsUrl: rules.docsUrl, happened })
  if (sent && happened.some((h) => h.what === 'ask_email' || h.what === 'ask_email_for_person')) await askedEmail(d, conv, once)

  if (closing) {
    await once('close', async () => {
      await d.store.updateConversation(conv.id, { state: 'closed', closedAt: d.now() })
      await d.publish(conv.id, { type: 'closed' })
      await d.emit('support.closed', { conversationId: conv.id, by: 'bot', tier: conv.tier })
      return true
    })
    // ... and the visitor is refused on the public endpoints for a while (stored, not in memory).
    await once('block', async () => {
      await d.store.blockVisitor(conv.visitorSession, new Date(d.now().getTime() + ABUSE_BLOCK_HOURS * 3_600_000))
      return true
    })
    return
  }

  // An escalated chat is a ticket, sales interest a lead: with an email and consent, the visitor becomes a contact.
  if (rule.escalate) return maybeContact(d, (await d.store.conversation(conv.id)) ?? conv, 'opened a support ticket in the website chat')
  if (u.intent === 'sales_interest') await maybeContact(d, conv, 'sales interest in the website support chat')

  // What the knowledge could not answer becomes a gap for the team.
  if (unanswered)
    await once('gap', async () => {
      const g = await d.store.addGap({ conversationId: conv.id, messageId: msg.id, question: msg.text, area: u.area, foundAt: d.now() })
      await d.emit('support.gap_found', { conversationId: conv.id, gapId: g.id, area: u.area, tier: conv.tier })
      return g.id
    })
}

type Found = { asked?: string; passages: Passage[] }

/** The passages for a message: searched with the visitor's own words and with a query the LLM writes from the conversation. */
async function find(d: PipelineDeps, conv: Conversation, base: MessageInput, company: string, once: Once): Promise<Found> {
  const q = await once<Written>('query', () => d.write(searchPrompt({ company, history: base.history, text: base.text })))
  await once('cost:query', async () => d.pipeline.addCostUsd(conv.id, q.costUsd))
  return { asked: q.text, passages: await once<Passage[]>('search', () => searchKnowledge(d, [base.text, q.text])) }
}

/**
 * Writes one reply and sends it once Clef calls it safe; a draft that is not is written again, up to
 * MAX_DRAFTS. When none is safe the message fails visibly (desk, admins, the "unavailable" line); false then.
 */
async function reply(
  d: PipelineDeps,
  conv: Conversation,
  msg: Message,
  base: MessageInput,
  once: Once,
  step: string,
  about: { company: string; asked?: string; judged: Judged; passages: Passage[]; docsUrl: string | null; happened: Happened[] },
): Promise<boolean> {
  const input = { ...about, tier: conv.tier, history: base.history, text: base.text, language: conv.language }
  const allowed = [...about.passages.map(({ ref, text }) => ({ ref, text })), { ref: 'FACTS', text: replyFacts(input).join('\n') }]
  const rejected: string[] = []
  for (let n = 1; n <= MAX_DRAFTS; n++) {
    const w = await once<Written>(`${step}:write:${n}`, () => d.write(replyPrompt({ ...input, rejected })))
    await once(`${step}:cost:${n}`, async () => d.pipeline.addCostUsd(conv.id, w.costUsd))
    const safe = await once(`${step}:safe:${n}`, async () => choiceOf(await d.decide(ANSWER_SAFE, { ...base, passages: allowed, answer: w.text })))
    if (safe === 'safe') {
      await sendOnce(d, conv, once, `${step}:sent`, withoutMarkers(w.text), uniqueSources(citedPassages(w.text, about.passages)))
      return true
    }
    rejected.push(w.text)
  }
  await answerFailed(d, { conversationId: conv.id, messageId: msg.id, talkToPerson: false }, `Clef called none of ${MAX_DRAFTS} written replies safe to send.`)
  return false
}

/** Whether an earlier message of this chat was already read as spam/abuse. */
async function abusedBefore(d: PipelineDeps, conv: Conversation, msg: Message): Promise<boolean> {
  const all = await d.store.messages(conv.id)
  return all.slice(0, all.findIndex((m) => m.id === msg.id)).some((m) => m.answers['support.message_intent'] === 'spam_abuse')
}

/**
 * Tells whoever is due about a chat that asks for a person (attend.ts; true when someone was told). When a
 * waiting chat reaches the email, nobody came in time: the visitor stops waiting and hears that a person
 * replies by email (asked for theirs when we don't have it). That reply is noted as due first, so one that
 * could not be written is written on the next tick (the email itself is never sent twice).
 */
export async function attendChat(d: PipelineDeps, conv: Conversation): Promise<boolean> {
  const done = await attend(d, conv)
  if (conv.state !== 'waiting') return done !== null
  const all = await d.store.messages(conv.id)
  const at = all.findLastIndex((m) => m.author === 'visitor')
  if (at < 0) throw new Error(`support: conversation ${conv.id} waits without a visitor message`)
  const msg = all[at]
  const once: Once = (step, run) => onceFor(d, msg.id, step, run)
  if (done?.ask.kind === 'waiting' && done.step.step === 'mail') await once('late:due', async () => true)
  if ((await d.pipeline.step(msg.id, 'late:due')) && !(await d.pipeline.step(msg.id, 'late:done'))) {
    const u = await d.pipeline.step<Understood>(msg.id, 'understand')
    const base: MessageInput = { conversationId: conv.id, messageId: msg.id, text: msg.text, history: all.slice(Math.max(0, all.length - HISTORY)).map((m) => `${m.author}: ${m.text}`) }
    const happened: Happened[] = [conv.email ? { what: 'by_email', when: null } : { what: 'ask_email_for_person' }]
    const judged: Judged = { intent: u?.result.intent ?? null, area: conv.area, mood: conv.mood, urgency: u?.result.urgency ?? null, answerable: null }
    const sent = await reply(d, conv, msg, base, once, 'late', { company: await d.companyName(), judged, passages: [], docsUrl: null, happened })
    if (sent && !conv.email) await askedEmail(d, conv, once)
    await once('late:done', async () => true)
  }
  return done !== null
}

/** The bot asked for an email: noted on the conversation and the visitor's page shows the consent line with the form. */
async function askedEmail(d: PipelineDeps, conv: Conversation, once: Once): Promise<void> {
  await once('email_asked', async () => {
    const now = await d.store.conversation(conv.id)
    if (now && !now.emailAskedAt) await d.store.updateConversation(conv.id, { emailAskedAt: d.now() })
    await d.publish(conv.id, { type: 'ask_email' })
    return true
  })
}

/**
 * The visitor just consented: the contact is made now. The bot asks for an email on sales interest, on
 * an escalation (a ticket) and when it could not answer, so consent means one of them.
 */
export async function contactOnConsent(d: PipelineDeps, conversationId: string): Promise<void> {
  const conv = await d.store.conversation(conversationId)
  if (!conv) throw new Error(`support: no conversation ${conversationId}`)
  // An email the visitor volunteered without the bot asking is kept for replies, not made a contact.
  if (!conv.emailAskedAt) return
  await maybeContact(d, conv, conv.escalatedAt ? 'opened a support ticket in the website chat' : 'left their email in the website support chat to be written to')
}

/**
 * Creates the visitor's contact once per conversation, only when they gave their email after seeing the
 * consent line (consentAt, plan §2.4); an email the instance stated alone is no consent.
 */
async function maybeContact(d: PipelineDeps, conv: Conversation, why: string): Promise<void> {
  const email = conv.email
  if (!email || !conv.consentAt) return
  const key = `contact:${conv.id}`
  if (await d.pipeline.choreRanAt(key)) return
  await d.createContact({ name: conv.identity?.name ?? email, email, why })
  await d.pipeline.choreRan(key, d.now())
}

function uniqueSources(passages: readonly Passage[]): MessageSource[] {
  const seen = new Map<string, MessageSource>()
  for (const p of passages) seen.set(`${p.source.kind}:${p.source.ref}`, p.source)
  return [...seen.values()]
}

/** Stores the bot's message and publishes it to the visitor, once per step. */
async function sendOnce(d: PipelineDeps, conv: Conversation, once: Once, step: string, text: string, sources: MessageSource[]): Promise<void> {
  const m = await once(step, async () => {
    const at = d.now()
    const stored = await d.store.addMessage({ conversationId: conv.id, author: 'bot', personId: null, text, sources, decisionIds: [], answers: {}, at })
    await d.store.updateConversation(conv.id, { lastMessageAt: at })
    return { id: stored.id, at: at.toISOString() }
  })
  await once(`${step}:published`, async () => {
    await d.publish(conv.id, {
      type: 'message',
      id: m.id,
      author: 'bot',
      authorName: null,
      text,
      sources: sources.filter((s) => s.url).map((s) => ({ title: s.title, url: s.url as string })),
      at: m.at,
    })
    return true
  })
}
