import type { PipelineDeps } from './deps'
import { refreshKnowledge } from './knowledge'
import { answerFailed, answerOrUnavailable, attendChat } from './run'

/**
 * The module's tick (backgroundOf(ctx).provideTick, every minute): every chore runs, a failing chore
 * does not stop the others, and the tick throws with every failure at the end (fail loud).
 *  - re-run visitor messages whose run did not finish (a crash; idempotent per step, run.ts);
 *  - tell a person about chats nobody answered yet, by notice, then by email (attend.ts);
 *  - daily: delete conversations older than rules.retentionMonths;
 *  - hourly, and in the next minute after the allowlist changed (knowledgeDue): bring the knowledge
 *    index in line with the allowlist.
 */

const RERUN_AFTER_MS = 2 * 60_000
const MAX_ATTEMPTS = 5
const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

const KNOWLEDGE_CHORE = 'knowledge'

/** The allowlist changed: the next tick refreshes the index instead of waiting up to an hour. */
export const knowledgeDue = (pipeline: PipelineDeps['pipeline']): Promise<void> => pipeline.choreRan(KNOWLEDGE_CHORE, new Date(0))

/** The instant `months` calendar months before `now` (UTC). */
export function monthsBefore(now: Date, months: number): Date {
  const d = new Date(now)
  d.setUTCMonth(d.getUTCMonth() - months)
  return d
}

/**
 * Re-runs queued messages. A message that fails on its last attempt, or ran out of attempts before this
 * rule existed, is failed visibly (run.ts answerFailed): the desk shows why, the visitor is told, admins
 * get a notice. One failing message does not hold up the others; the failures throw together at the end.
 */
export async function rerunPending(d: PipelineDeps): Promise<number> {
  let ran = 0
  const failures: string[] = []
  for (const p of await d.pipeline.pending(new Date(d.now().getTime() - RERUN_AFTER_MS), 50)) {
    const input = { conversationId: p.conversationId, messageId: p.messageId, talkToPerson: p.talkToPerson }
    const tried = p.attempts
    try {
      if (tried >= MAX_ATTEMPTS) {
        await answerFailed(d, input, `The answer failed ${tried} times; the reason is only in the server log (it failed before failures were recorded here).`)
      } else {
        await d.pipeline.attempt(p.messageId)
        try {
          await answerOrUnavailable(d, input)
        } catch (err) {
          if (tried + 1 < MAX_ATTEMPTS) throw err
          await answerFailed(d, input, err instanceof Error ? err.message : String(err))
        }
      }
      await d.pipeline.done(p.messageId)
      ran++
    } catch (err) {
      failures.push(`${p.messageId}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (failures.length) throw new Error(`re-run failed for ${failures.join('; ')}`)
  return ran
}

export async function enforceRetention(d: PipelineDeps): Promise<number | null> {
  const now = d.now()
  const last = await d.pipeline.choreRanAt('retention')
  if (last && now.getTime() - last.getTime() < DAY_MS) return null
  const rules = await d.store.rules()
  const deleted = await d.pipeline.deleteConversationsBefore(monthsBefore(now, rules.retentionMonths))
  await d.pipeline.choreRan('retention', now)
  return deleted
}

export async function refreshKnowledgeHourly(d: PipelineDeps): Promise<boolean> {
  const now = d.now()
  const last = await d.pipeline.choreRanAt(KNOWLEDGE_CHORE)
  if (last && now.getTime() - last.getTime() < HOUR_MS) return false
  // Noted before it runs: a source that can't be read fails every time, and must not re-read all the
  // others every minute. The failure is still thrown.
  await d.pipeline.choreRan(KNOWLEDGE_CHORE, now)
  await refreshKnowledge(d, await d.store.knowledgeSources())
  return true
}

/** Chats that ask for a person: whoever is due to be told is told (attend.ts). One failing chat does not hold up the others. */
export async function checkUnanswered(d: PipelineDeps): Promise<number> {
  let told = 0
  const failures: string[] = []
  const held = await d.store.conversations({ states: ['waiting', 'with_person'], limit: 500 })
  const left = (await d.store.conversations({ states: ['open'], limit: 500 })).filter((c) => c.consentAt)
  for (const c of [...held, ...left]) {
    try {
      if (await attendChat(d, c)) told++
    } catch (err) {
      failures.push(`${c.id}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (failures.length) throw new Error(failures.join('; '))
  return told
}

export async function tick(d: PipelineDeps): Promise<void> {
  const failures: string[] = []
  for (const [name, chore] of [
    ['re-run', rerunPending],
    ['unanswered', checkUnanswered],
    ['retention', enforceRetention],
    ['knowledge', refreshKnowledgeHourly],
  ] as const) {
    try {
      await chore(d)
    } catch (err) {
      failures.push(`${name}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (failures.length) throw new Error(`support tick: ${failures.join('; ')}`)
}
