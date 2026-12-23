import type { AiReadiness, DecisionKindSpec, Locale, ModuleDecisionResult, ModuleNoticeInput } from 'eigen-sdk/official'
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
  /** A notice to one member (notificationsOf(ctx)): their bell and their devices, once per key. */
  notify: (personId: string, notice: ModuleNoticeInput) => Promise<void>
  /** One email to a member's own address, from the company's default sender (mailOf(ctx).company). */
  mailPerson: (personId: string, mail: { subject: string; text: string; html: string }) => Promise<'sent' | 'not_set_up' | 'suppressed'>
  /** The company's name (Settings → Company): who the chat speaks for. */
  companyName: () => Promise<string>
  /** The company's owner: the default person while none is chosen. */
  ownerId: () => Promise<string>
  /** This instance's address, for links in an email. */
  origin: () => Promise<string>
  /** The language a member reads the app in (personLocale): what they are told is written in it. */
  localeOf: (personId: string) => Promise<Locale>
  /** Whether a member counts as away (do-not-disturb, Messages' presence). */
  isAway: (personId: string) => Promise<boolean>
  /** Contacts' contacts.create, as the company (owner principal, via module). */
  createContact: (input: { name: string; email: string; why: string }) => Promise<void>
  /** The allowlisted sources' current text (Website's public pages, one Drive folder, named wiki pages). */
  readSources: {
    website: () => Promise<SourceDoc[]>
    drive: (folderId: string) => Promise<SourceDoc[]>
    wiki: (slugs: string[]) => Promise<SourceDoc[]>
  }
  /** The desk page a notice opens. */
  deskUrl: (conversationId: string) => string
  /** Whether the company's AI slots Support needs resolve now (aiReadinessOf(ctx).check, no model call). */
  aiReadiness: () => Promise<AiReadiness>
  /** A bell notice (notificationsOf(ctx)) to every admin of the company, each in their language; throws when there is none. */
  notifyAdmins: (notice: (locale: Locale) => ModuleNoticeInput) => Promise<void>
}
