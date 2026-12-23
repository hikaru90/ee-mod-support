/**
 * The answering pipeline (plan/phase-support.md §2, §3.2): one fixed run per visitor message.
 * Owned by the pipeline stream; this file is the agreed interface the public endpoint calls
 * after it stored the visitor's message.
 */
import { pipelineDeps } from './live'
import { answerOrUnavailable, attendChat, contactOnConsent } from './run'

export type VisitorMessageInput = {
  conversationId: string
  messageId: string
  /** The visitor pressed "Talk to a person" (pro only). */
  talkToPerson: boolean
}

export type OnVisitorMessage = (input: VisitorMessageInput) => Promise<void>

/**
 * Queues the message (so the tick re-runs it after a crash), runs it, and marks it done. A failure
 * leaves it queued and throws; the re-run reads every finished step and repeats nothing. When the
 * company's AI is not ready the message is failed, not retried (run.ts answerOrUnavailable).
 */
const onVisitorMessage: OnVisitorMessage = async (input) => {
  const d = await pipelineDeps()
  await d.pipeline.queue({ ...input, queuedAt: d.now() })
  await d.pipeline.attempt(input.messageId)
  await answerOrUnavailable(d, input)
  await d.pipeline.done(input.messageId)
}

export default onVisitorMessage

/** The visitor gave their email through the chat page's form, after the consent line: a person is told, and their contact is made (plan §2.4). */
export const onVisitorConsent = async (conversationId: string): Promise<void> => {
  const d = await pipelineDeps()
  const conv = await d.store.conversation(conversationId)
  if (!conv) throw new Error(`support: no conversation ${conversationId}`)
  await attendChat(d, conv)
  await contactOnConsent(d, conversationId)
}
