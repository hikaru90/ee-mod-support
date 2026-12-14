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
  /** The bot asked for an email: the page shows the email form with the consent line (plan §2.4). */
  | { type: 'ask_email' }

export type Feed = {
  publish(conversationId: string, event: VisitorEvent): Promise<void>
  subscribe(conversationId: string, onEvent: (event: VisitorEvent) => void): () => void
}

/**
 * The feed in memory, per process. Enough because an install runs exactly one active process of the
 * module (blue/green switches whole processes; the old one's streams end with it and the widget
 * reconnects to the new one, then reloads the conversation from the store). The store is the record;
 * the feed only carries live updates, so a missed event is never a lost message.
 */
export function createMemoryFeed(): Feed {
  const listeners = new Map<string, Set<(event: VisitorEvent) => void>>()
  return {
    async publish(conversationId, event) {
      for (const on of [...(listeners.get(conversationId) ?? [])]) {
        try {
          on(event)
        } catch (err) {
          // One broken stream must not stop the others; say so loudly.
          console.error(`support feed: a listener of conversation ${conversationId} failed on ${event.type}`, err)
        }
      }
    },
    subscribe(conversationId, onEvent) {
      let set = listeners.get(conversationId)
      if (!set) listeners.set(conversationId, (set = new Set()))
      set.add(onEvent)
      return () => {
        set.delete(onEvent)
        if (set.size === 0 && listeners.get(conversationId) === set) listeners.delete(conversationId)
      }
    },
  }
}

/** The process's one feed: the desk tools and the pipeline publish to it, the visitor streams read it. */
export const supportFeed: Feed = createMemoryFeed()
