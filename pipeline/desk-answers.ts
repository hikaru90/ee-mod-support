import type { DeskAnswer } from './store'
import type { PipelineDeps } from './deps'
import { indexSource } from './knowledge'

/**
 * Desk answers (plan §3.3, §9.10): an answer a person filed from the desk, kept in the module's own
 * knowledge (not the wiki), embedded at once (billed to the person filing) so the next search finds it.
 */
export async function fileDeskAnswer(
  d: Pick<PipelineDeps, 'pipeline' | 'embed' | 'now'>,
  input: { question: string; answer: string; filedBy: string; gapId: string | null },
): Promise<DeskAnswer> {
  const saved = await d.pipeline.addDeskAnswer({ ...input, filedAt: d.now() })
  await indexSource(d, 'desk', { ref: saved.id, title: input.question, url: null, text: input.answer }, input.filedBy)
  return saved
}
