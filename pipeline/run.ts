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
import { askNeedsPerson, shouldEscalate, type Escalation } from '../escalation'
import { isLlmNotConfigured, type ModuleDecisionResult } from 'eigen-sdk/official'
import { ABUSE_BLOCK_HOURS, SUPPORT_PAGE, type Conversation, type Message, type MessageSource, type Mood } from '../types'
import { serverMessages } from '../server-messages'
import type { PipelineDeps } from './deps'
import { attend } from './attend'
import { escalate } from './escalate'
import { searchKnowledge, type Passage } from './knowledge'
import { citedPassages, noticeText, unavailableText, withoutMarkers, writingPrompt, type NoticeArgs, type NoticeKey } from './text'
import type { VisitorMessageInput } from './index'

/**
 * One fixed run per visitor message (plan §3.2), no agent and no model tools:
 *
 *   Clef understands (intent, area, mood, urgency) → knowledge search (allowlist only) → Clef answerable
 *   → the LLM writes from the passages → Clef answer_safe → escalation.ts's rules → the module's own
 *   actions (reply, gap, contact, escalation).
 *
 * Every step's result is recorded per message (pipeline_step) before the next runs, so a re-run after
 * a crash reads what was decided and never asks, writes or sends twice. A Clef question that comes back
 * `pending` (waits for a person) or `observed` (not enforced) is "couldn't decide": the bot does the safe
 * thing (the honest reply and a knowledge gap; a pro chat still has "Talk to a person"), never guesses.
 */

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

  // A person holds it, it waits for one, or it is closed: the bot stays quiet.
  if (conv.state !== 'open') return

  const history = all.slice(Math.max(0, at - HISTORY), at).map((m) => `${m.author}: ${m.text}`)
  const base: MessageInput = { conversationId: conv.id, messageId: msg.id, text: msg.text, history }

  await d.publish(conv.id, { type: 'typing', on: true })
  try {
    await answer(d, conv, msg, base, input.talkToPerson, once)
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

async function answer(d: PipelineDeps, conv: Conversation, msg: Message, base: MessageInput, talkToPerson: boolean, once: Once): Promise<void> {
  const rules = await d.store.rules()

  // 1. Understand.
  const u = await once<Understood>('understand', async () => ({
    intent: choiceOf(await d.decide(MESSAGE_INTENT, base)),
    area: rules.areas.length >= 2 ? choiceOf(await d.decide(MESSAGE_AREA, { ...base, areas: rules.areas })) : null,
    mood: choiceOf(await d.decide(MOOD, base)),
    urgency: choiceOf(await d.decide(URGENCY, base)),
  }))
  await d.pipeline.setMessageAnswers(
    msg.id,
    Object.fromEntries(
      Object.entries({ 'support.message_intent': u.intent, 'support.message_area': u.area, 'support.mood': u.mood, 'support.urgency': u.urgency }).filter(
        (e): e is [string, string] => e[1] !== null,
      ),
    ),
  )
  if (u.area !== conv.area || (u.mood && u.mood !== conv.mood))
    conv = await d.store.updateConversation(conv.id, { area: u.area ?? conv.area, mood: u.mood ?? conv.mood })

  // Only a hello or a thank-you: a short friendly line, nothing to search. "Talk to a person" still goes on.
  if (!talkToPerson && (u.intent === 'greeting' || u.intent === 'thanks')) {
    await say(d, conv, msg, once, `reply:${u.intent}`, u.intent)
    return
  }

  // Spam or abuse (plan §4.3). One reading can be wrong, so it never locks anyone out by itself: the first
  // time the bot says what the chat is for. A customer (proven by the pass) is never closed out or refused.
  if (u.intent === 'spam_abuse' && !(talkToPerson && conv.tier !== 'visitor')) {
    if (conv.tier !== 'visitor' || !(await abusedBefore(d, conv, msg))) {
      await say(d, conv, msg, once, 'reply:off_topic', 'offTopic')
      return
    }
    // Again, on a website: a short neutral reply, then the chat closes.
    await say(d, conv, msg, once, 'reply:abuse', 'abuse')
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

  // "Talk to a person" or Clef's wants_person: escalate before answering (pro only; escalation.ts).
  const early = shouldEscalate({ tier: conv.tier, talkToPerson, intent: u.intent, needsPerson: 'not_asked' })
  if (early.escalate) return escalated(d, conv, msg, once, early)

  // The cost cap: over it, the bot stops answering and says so.
  if ((await d.pipeline.costUsd(conv.id)) * 100 >= rules.costCapCents) {
    await say(d, conv, msg, once, 'reply:cost_cap', 'costCap')
    return
  }

  // 2. Find (the allowlist only), 3. answerable, 4. write, 5. safe.
  const passages = await once<Passage[]>('search', () => searchKnowledge(d, msg.text))
  const answerable = await once('answerable', async () => choiceOf(await d.decide(ANSWERABLE, { ...base, passages })))
  let written: { text: string; sources: MessageSource[] } | null = null
  if (passages.length > 0 && (answerable === 'yes' || answerable === 'partly')) {
    const w = await once<Written>('write', () => d.write(writingPrompt({ history: base.history, text: msg.text, passages, partly: answerable === 'partly' })))
    await once('cost:write', async () => d.pipeline.addCostUsd(conv.id, w.costUsd))
    const safe = await once('safe', async () => choiceOf(await d.decide(ANSWER_SAFE, { ...base, passages, answer: w.text })))
    if (safe === 'safe') written = { text: withoutMarkers(w.text), sources: uniqueSources(citedPassages(w.text, passages)) }
  }

  // Clef's needs_person, only where its answer changes something (pro, nothing escalated yet).
  const needsPerson: YesNo | 'not_asked' = askNeedsPerson({ tier: conv.tier, talkToPerson, intent: u.intent })
    ? await once('needs_person', async () =>
        choiceOf(await d.decide(NEEDS_PERSON, { ...base, intent: u.intent, mood: u.mood, aiCouldAnswer: written !== null })) ?? 'no',
      )
    : 'not_asked'

  if (written) {
    await sendOnce(d, conv, once, 'reply:answer', written.text, written.sources)
  }
  const rule = shouldEscalate({ tier: conv.tier, talkToPerson, intent: u.intent, needsPerson })
  if (rule.escalate) return escalated(d, conv, msg, once, rule)
  if (written && u.intent !== 'sales_interest') return

  // Sales interest: an ask for an email (owner 2026-12-23: booking pages stay out of Support).
  if (u.intent === 'sales_interest') {
    if (!conv.email) {
      await say(d, conv, msg, once, 'reply:ask_email', 'askEmail')
      await askedEmail(d, conv, once)
    } else if (!written) {
      // The email is known and there is no answer: say so, never stay silent.
      await say(d, conv, msg, once, 'reply:cant_answer', 'cantAnswer', rules.docsUrl)
    }
    await maybeContact(d, conv, 'sales interest in the website support chat')
    if (written) return
  } else {
    // Couldn't answer: an honest reply (with the docs link).
    await say(d, conv, msg, once, 'reply:cant_answer', 'cantAnswer', rules.docsUrl)
    // ... and, once per chat, the offer to leave an email, so we can write to them (owner 2026-12-23).
    if (!conv.email && !conv.emailAskedAt) {
      await say(d, conv, msg, once, 'reply:ask_email', 'askEmail')
      await askedEmail(d, conv, once)
    }
  }

  // ... and the question becomes a knowledge gap for the team.
  await once('gap', async () => {
    const g = await d.store.addGap({ conversationId: conv.id, messageId: msg.id, question: msg.text, area: u.area, foundAt: d.now() })
    await d.emit('support.gap_found', { conversationId: conv.id, gapId: g.id, area: u.area, tier: conv.tier })
    return g.id
  })
}

/** Whether an earlier message of this chat was already read as spam/abuse. */
async function abusedBefore(d: PipelineDeps, conv: Conversation, msg: Message): Promise<boolean> {
  const all = await d.store.messages(conv.id)
  return all.slice(0, all.findIndex((m) => m.id === msg.id)).some((m) => m.answers['support.message_intent'] === 'spam_abuse')
}

async function escalated(d: PipelineDeps, conv: Conversation, msg: Message, once: Once, rule: Extract<Escalation, { escalate: true }>): Promise<void> {
  const out = await once('escalate', () => escalate(d, conv, rule.reason))
  if (out.visitorNotice === 'waiting') await say(d, conv, msg, once, 'reply:waiting', 'waiting')
  else if (out.visitorNotice === 'by_email') await say(d, conv, msg, once, 'reply:by_email', 'byEmail', out.nextAtText)
  else {
    await say(d, conv, msg, once, 'reply:ask_email_person', 'askEmailForPerson')
    await askedEmail(d, conv, once)
  }
  // An escalated chat is a ticket: with an email, the visitor becomes a contact.
  await maybeContact(d, (await d.store.conversation(conv.id)) ?? conv, 'opened a support ticket in the website chat')
}

/**
 * Tells whoever is due about a chat that asks for a person (attend.ts; true when someone was told). When a
 * waiting chat reaches the email, nobody came in time: the visitor stops waiting and hears that a person
 * replies by email (asked for theirs when we don't have it).
 */
export async function attendChat(d: PipelineDeps, conv: Conversation): Promise<boolean> {
  const done = await attend(d, conv)
  if (!done) return false
  if (conv.state !== 'waiting' || done.ask.kind !== 'waiting' || done.step.step !== 'mail') return true
  const msg = (await d.store.messages(conv.id)).filter((m) => m.author === 'visitor').at(-1)
  if (!msg) throw new Error(`support: conversation ${conv.id} waits without a visitor message`)
  const once: Once = (step, run) => onceFor(d, msg.id, step, run)
  if (conv.email) await say(d, conv, msg, once, 'reply:late_by_email', 'byEmail', null)
  else {
    await say(d, conv, msg, once, 'reply:late_ask_email', 'askEmailForPerson')
    await askedEmail(d, conv, once)
  }
  return true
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

/** A fixed notice in the visitor's language, sent once per message and step. */
async function say<K extends NoticeKey>(d: PipelineDeps, conv: Conversation, msg: Message, once: Once, step: string, key: K, ...args: NoticeArgs<K>): Promise<void> {
  const n = await once(`${step}:text`, () => noticeText(d, conv.language, msg.text, key, ...args))
  if (n.costUsd > 0) await once(`${step}:cost`, async () => d.pipeline.addCostUsd(conv.id, n.costUsd))
  await sendOnce(d, conv, once, step, n.text, [])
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
