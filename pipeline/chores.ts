import type { PipelineDeps } from './deps'
import { checkPickups } from './escalate'
import { refreshKnowledge } from './knowledge'
import { answerOrUnavailable } from './run'

/**
 * The module's tick (backgroundOf(ctx).provideTick, every minute): every chore runs, a failing chore
 * does not stop the others, and the tick throws with every failure at the end (fail loud).
 *  - re-run visitor messages whose run did not finish (a crash; idempotent per step, run.ts);
 *  - push the default person about waiting chats nobody took over in time (escalate.ts);
 *  - daily: delete conversations older than rules.retentionMonths;
 *  - hourly: bring the knowledge index in line with the allowlist.
 */

const RERUN_AFTER_MS = 2 * 60_000
const MAX_ATTEMPTS = 5
const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

/** The instant `months` calendar months before `now` (UTC). */
export function monthsBefore(now: Date, months: number): Date {
  const d = new Date(now)
  d.setUTCMonth(d.getUTCMonth() - months)
  return d
}

export async function rerunPending(d: PipelineDeps): Promise<number> {
  let ran = 0
  for (const p of await d.pipeline.pending(new Date(d.now().getTime() - RERUN_AFTER_MS), 50)) {
    if (p.attempts >= MAX_ATTEMPTS) continue
    await d.pipeline.attempt(p.messageId)
    await answerOrUnavailable(d, { conversationId: p.conversationId, messageId: p.messageId, talkToPerson: p.talkToPerson })
    await d.pipeline.done(p.messageId)
    ran++
  }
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
  const last = await d.pipeline.choreRanAt('knowledge')
  if (last && now.getTime() - last.getTime() < HOUR_MS) return false
  await refreshKnowledge(d, await d.store.knowledgeSources())
  await d.pipeline.choreRan('knowledge', now)
  return true
}

export async function tick(d: PipelineDeps): Promise<void> {
  const failures: string[] = []
  for (const [name, chore] of [
    ['re-run', rerunPending],
    ['pickup', checkPickups],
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
