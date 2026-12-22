import type { AiReadiness, DecisionKindSpec, Locale, ModuleDecisionResult, ModuleNoticeInput, PushPayload } from 'eigen-sdk/official'
import type { VisitorEvent } from '../feed'
import type { SupportEvent, SupportStore } from '../types'
import type { PipelineStore } from './store'

/**
 * What the answering pipeline needs from the world (pipeline/live.ts wires them to the SDK; specs fake
 * them). Every model call is billed to `billTo` (the company, through its owner: a visitor is nobody's
 * account). Nothing here hands a model a tool: the model only writes text, Clef only picks from a set.
 */
export type ChatReply = { text: string; costUsd: number }

/** A source as the knowledge refresh reads it from its module (Website, Drive, Wiki). */
export type SourceDoc = { ref: string; title: string; url: string | null; text: string }

export type PipelineDeps = {
  now: () => Date
  store: SupportStore
  pipeline: PipelineStore
  /** Clef, one closed-set question (decisionsOf(ctx).decide). */
  decide: <I, C extends string>(kind: DecisionKindSpec<I, C>, input: I) => Promise<ModuleDecisionResult<C>>
  /** The gateway's chat completion, text and provider-reported cost (USD). */
  write: (messages: { role: 'system' | 'user'; content: string }[]) => Promise<ChatReply>
  /** The gateway's embeddings, billed to `billTo` unless a person is named. */
  embed: (inputs: string[], billTo?: string) => Promise<number[][]>
  /** The visitor's live feed (feed.ts). */
  publish: (conversationId: string, event: VisitorEvent) => Promise<void>
  emit: (type: SupportEvent, payload: Record<string, unknown>) => Promise<void>
  /** Push to a member's devices (Notifications); null when they have no device. */
  push: (personId: string, payload: PushPayload) => Promise<unknown>
  /** The language a member reads the app in (personLocale): what is pushed to them is written in it. */
  localeOf: (personId: string) => Promise<Locale>
  /** Whether a member counts as away (do-not-disturb, Messages' presence). */
  isAway: (personId: string) => Promise<boolean>
  /** Contacts' contacts.create, as the company (owner principal, via module). */
  createContact: (input: { name: string; email: string; why: string }) => Promise<void>
  /** The public link of a Calendar booking page by id; throws when the page is gone or off. */
  bookingLink: (bookingPageId: string) => Promise<string>
  /** The allowlisted sources' current text (Website's public pages, one Drive folder, named wiki pages). */
  readSources: {
    website: () => Promise<SourceDoc[]>
    drive: (folderId: string) => Promise<SourceDoc[]>
    wiki: (slugs: string[]) => Promise<SourceDoc[]>
  }
  /** The desk page a pushed person opens. */
  deskUrl: (conversationId: string) => string
  /** Whether the company's AI slots Support needs resolve now (aiReadinessOf(ctx).check, no model call). */
  aiReadiness: () => Promise<AiReadiness>
  /** A bell notice (notificationsOf(ctx)) to every admin of the company, each in their language; throws when there is none. */
  notifyAdmins: (notice: (locale: Locale) => ModuleNoticeInput) => Promise<void>
}
