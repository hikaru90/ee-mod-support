/**
 * Live updates to the visitor's chat (plan/phase-support.md §3.1): the public SSE endpoint subscribes,
 * the pipeline (bot messages, typing) and the desk tools (a person's reply, take over, hand back, close)
 * publish. Owned by the visitor-surface stream; this file is the agreed interface.
 */
export type VisitorEvent =
  | { type: 'message'; id: string; author: 'bot' | 'person'; authorName: string | null; text: string; sources: { title: string; url: string }[]; at: string }
  | { type: 'typing'; on: boolean }
  | { type: 'person_joined'; name: string }
  | { type: 'person_left' }
  | { type: 'closed' }

export type Feed = {
  publish(conversationId: string, event: VisitorEvent): Promise<void>
  subscribe(conversationId: string, onEvent: (event: VisitorEvent) => void): () => void
}
