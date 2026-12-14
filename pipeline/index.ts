/**
 * The answering pipeline (plan/phase-support.md §2, §3.2): one fixed run per visitor message.
 * Owned by the pipeline stream; this file is the agreed interface the public endpoint calls
 * after it stored the visitor's message.
 */
export type VisitorMessageInput = {
  conversationId: string
  messageId: string
  /** The visitor pressed "Talk to a person" (pro only). */
  talkToPerson: boolean
}

export type OnVisitorMessage = (input: VisitorMessageInput) => Promise<void>
