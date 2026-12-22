import type postgres from 'postgres'
import { FORMER_MEMBER, type MessageSource } from '../types'

/**
 * The pipeline's own storage (migrations/0002_pipeline.sql): the knowledge index, desk answers,
 * per-message step results, unfinished messages, the conversation's AI cost, escalation pushes and
 * chores. Postgres (PgPipelineStore) and in memory (MemoryPipelineStore, specs) share this contract.
 */

export type KnowledgeKind = MessageSource['kind'] | 'desk'

export type Chunk = { kind: KnowledgeKind; ref: string; seq: number; title: string; url: string | null; text: string }
export type ScoredChunk = Chunk & { distance: number }

export type DeskAnswer = { id: string; question: string; answer: string; filedBy: string; gapId: string | null; filedAt: Date }

export type Pending = { messageId: string; conversationId: string; talkToPerson: boolean; queuedAt: Date; attempts: number }

export type NoticeTarget = 'on_duty' | 'default' | 'email'

export type PipelineStore = {
  // knowledge
  /** The hash a source was last indexed with, by ref, for one kind. */
  indexedHashes(kind: KnowledgeKind): Promise<Map<string, string>>
  /** Replaces every chunk of one source. */
  replaceSource(kind: KnowledgeKind, ref: string, hash: string, chunks: Array<Omit<Chunk, 'kind' | 'ref'> & { embedding: number[] }>, at: Date): Promise<void>
  /** Removes the sources of a kind not in `keep` (no longer allowlisted or gone). */
  pruneSources(kind: KnowledgeKind, keep: ReadonlySet<string>): Promise<number>
  /** The nearest chunks by cosine distance. */
  nearest(embedding: number[], limit: number): Promise<ScoredChunk[]>
  // desk answers
  addDeskAnswer(a: Omit<DeskAnswer, 'id'>): Promise<DeskAnswer>
  // steps
  step<T>(messageId: string, step: string): Promise<{ result: T } | null>
  /** Records a finished step; a second record of the same step keeps the first (answers it). */
  recordStep<T>(messageId: string, step: string, result: T, at: Date): Promise<T>
  /** Clef's answers about a visitor message, for the desk (the decision log is the record). */
  setMessageAnswers(messageId: string, answers: Record<string, string>): Promise<void>
  // unfinished messages
  queue(p: Omit<Pending, 'attempts'>): Promise<void>
  pending(olderThan: Date, limit: number): Promise<Pending[]>
  attempt(messageId: string): Promise<void>
  done(messageId: string): Promise<void>
  // cost
  costUsd(conversationId: string): Promise<number>
  addCostUsd(conversationId: string, usd: number): Promise<number>
  // escalation pushes
  notices(conversationId: string, escalatedAt: Date): Promise<NoticeTarget[]>
  /** True when this notice was recorded now, false when it was recorded before (not pushed twice). */
  recordNotice(conversationId: string, escalatedAt: Date, target: NoticeTarget, personId: string | null, at: Date): Promise<boolean>
  // chores
  choreRanAt(name: string): Promise<Date | null>
  choreRan(name: string, at: Date): Promise<void>
  // retention
  /** Deletes conversations whose last message is before `before` (messages, gaps, steps cascade). */
  deleteConversationsBefore(before: Date): Promise<number>
  forgetMember(memberId: string): Promise<void>
}

const vec = (e: number[]) => {
  if (e.length === 0 || e.some((x) => !Number.isFinite(x))) throw new Error('support: an embedding must be a non-empty list of numbers')
  return e
}

export class PgPipelineStore implements PipelineStore {
  constructor(private readonly sql: postgres.Sql) {}

  async indexedHashes(kind: KnowledgeKind) {
    const rows = await this.sql<{ ref: string; source_hash: string }[]>`SELECT DISTINCT ref, source_hash FROM knowledge_chunk WHERE kind = ${kind}`
    return new Map(rows.map((r) => [r.ref, r.source_hash]))
  }

  async replaceSource(kind: KnowledgeKind, ref: string, hash: string, chunks: Array<Omit<Chunk, 'kind' | 'ref'> & { embedding: number[] }>, at: Date) {
    await this.sql.begin(async (tx) => {
      await tx`DELETE FROM knowledge_chunk WHERE kind = ${kind} AND ref = ${ref}`
      for (const c of chunks)
        await tx`INSERT INTO knowledge_chunk (kind, ref, seq, title, url, text, source_hash, embedding, indexed_at)
          VALUES (${kind}, ${ref}, ${c.seq}, ${c.title}, ${c.url}, ${c.text}, ${hash}, ${vec(c.embedding)}::float8[], ${at})`
    })
  }

  async pruneSources(kind: KnowledgeKind, keep: ReadonlySet<string>) {
    const r = await this.sql`DELETE FROM knowledge_chunk WHERE kind = ${kind} AND NOT (ref = ANY(${[...keep]}::text[]))`
    return r.count
  }

  async nearest(embedding: number[], limit: number) {
    // Ranked here, not by pgvector: the module role cannot reach the company schema's vector type.
    const query = vec(embedding)
    const rows = await this.sql<(Chunk & { embedding: number[] })[]>`
      SELECT kind, ref, seq, title, url, text, embedding FROM knowledge_chunk`
    return rows
      .map(({ embedding: e, ...c }) => ({ ...c, distance: cosine(query, e) }))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, limit)
  }

  async addDeskAnswer(a: Omit<DeskAnswer, 'id'>) {
    const [r] = await this.sql<{ id: string }[]>`INSERT INTO desk_answer (question, answer, filed_by, gap_id, filed_at)
      VALUES (${a.question}, ${a.answer}, ${a.filedBy}, ${a.gapId}, ${a.filedAt}) RETURNING id::text`
    return { ...a, id: r.id }
  }

  async step<T>(messageId: string, step: string) {
    const [r] = await this.sql<{ result: T }[]>`SELECT result FROM pipeline_step WHERE message_id = ${messageId} AND step = ${step}`
    return r ? { result: r.result } : null
  }

  async recordStep<T>(messageId: string, step: string, result: T, at: Date) {
    await this.sql`INSERT INTO pipeline_step (message_id, step, result, at) VALUES (${messageId}, ${step}, ${this.sql.json(result as postgres.JSONValue)}, ${at})
      ON CONFLICT (message_id, step) DO NOTHING`
    const kept = await this.step<T>(messageId, step)
    if (!kept) throw new Error(`support: step ${step} of message ${messageId} was not recorded`)
    return kept.result
  }

  async setMessageAnswers(messageId: string, answers: Record<string, string>) {
    const r = await this.sql`UPDATE message SET answers = ${this.sql.json(answers)} WHERE id = ${messageId}`
    if (r.count !== 1) throw new Error(`support: no message ${messageId}`)
  }

  async queue(p: Omit<Pending, 'attempts'>) {
    await this.sql`INSERT INTO pipeline_pending (message_id, conversation_id, talk_to_person, queued_at)
      VALUES (${p.messageId}, ${p.conversationId}, ${p.talkToPerson}, ${p.queuedAt}) ON CONFLICT (message_id) DO NOTHING`
  }

  async pending(olderThan: Date, limit: number) {
    const rows = await this.sql<{ message_id: string; conversation_id: string; talk_to_person: boolean; queued_at: Date; attempts: number }[]>`
      SELECT message_id::text, conversation_id::text, talk_to_person, queued_at, attempts FROM pipeline_pending
      WHERE queued_at < ${olderThan} ORDER BY queued_at LIMIT ${limit}`
    return rows.map((r) => ({ messageId: r.message_id, conversationId: r.conversation_id, talkToPerson: r.talk_to_person, queuedAt: r.queued_at, attempts: r.attempts }))
  }

  async attempt(messageId: string) {
    await this.sql`UPDATE pipeline_pending SET attempts = attempts + 1 WHERE message_id = ${messageId}`
  }

  async done(messageId: string) {
    await this.sql`DELETE FROM pipeline_pending WHERE message_id = ${messageId}`
  }

  async costUsd(conversationId: string) {
    const [r] = await this.sql<{ usd: string }[]>`SELECT usd::text FROM conversation_cost WHERE conversation_id = ${conversationId}`
    return r ? Number(r.usd) : 0
  }

  async addCostUsd(conversationId: string, usd: number) {
    if (!Number.isFinite(usd) || usd < 0) throw new Error(`support: a cost must be a non-negative number, got ${usd}`)
    const [r] = await this.sql<{ usd: string }[]>`INSERT INTO conversation_cost (conversation_id, usd) VALUES (${conversationId}, ${usd})
      ON CONFLICT (conversation_id) DO UPDATE SET usd = conversation_cost.usd + EXCLUDED.usd RETURNING usd::text`
    return Number(r.usd)
  }

  async notices(conversationId: string, escalatedAt: Date) {
    const rows = await this.sql<{ target: NoticeTarget }[]>`SELECT target FROM escalation_notice WHERE conversation_id = ${conversationId} AND escalated_at = ${escalatedAt}`
    return rows.map((r) => r.target)
  }

  async recordNotice(conversationId: string, escalatedAt: Date, target: NoticeTarget, personId: string | null, at: Date) {
    const r = await this.sql`INSERT INTO escalation_notice (conversation_id, escalated_at, target, person_id, at)
      VALUES (${conversationId}, ${escalatedAt}, ${target}, ${personId}, ${at}) ON CONFLICT DO NOTHING`
    return r.count === 1
  }

  async choreRanAt(name: string) {
    const [r] = await this.sql<{ at: Date }[]>`SELECT at FROM chore_run WHERE name = ${name}`
    return r?.at ?? null
  }

  async choreRan(name: string, at: Date) {
    await this.sql`INSERT INTO chore_run (name, at) VALUES (${name}, ${at}) ON CONFLICT (name) DO UPDATE SET at = EXCLUDED.at`
  }

  async deleteConversationsBefore(before: Date) {
    const r = await this.sql`DELETE FROM conversation WHERE last_message_at < ${before}`
    return r.count
  }

  async forgetMember(memberId: string) {
    await this.sql.begin(async (tx) => {
      await tx`UPDATE desk_answer SET filed_by = ${FORMER_MEMBER} WHERE filed_by = ${memberId}`
      await tx`UPDATE escalation_notice SET person_id = ${FORMER_MEMBER} WHERE person_id = ${memberId}`
    })
  }
}

const cosine = (a: number[], b: number[]) => {
  if (a.length !== b.length) throw new Error('support: embeddings of different lengths')
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  return 1 - dot / (Math.sqrt(na) * Math.sqrt(nb))
}

/** In memory, for specs. `conversationLastAt` answers a conversation's last message time (retention). */
export class MemoryPipelineStore implements PipelineStore {
  chunks: Array<Chunk & { hash: string; embedding: number[] }> = []
  deskAnswers: DeskAnswer[] = []
  steps = new Map<string, unknown>()
  pendingRows = new Map<string, Pending>()
  costs = new Map<string, number>()
  noticeRows: Array<{ conversationId: string; escalatedAt: number; target: NoticeTarget; personId: string | null }> = []
  chores = new Map<string, Date>()
  deleted: Date[] = []
  #n = 0

  constructor(private readonly onDeleteBefore: (before: Date) => Promise<number> = async () => 0) {}

  async indexedHashes(kind: KnowledgeKind) {
    return new Map(this.chunks.filter((c) => c.kind === kind).map((c) => [c.ref, c.hash]))
  }
  async replaceSource(kind: KnowledgeKind, ref: string, hash: string, chunks: Array<Omit<Chunk, 'kind' | 'ref'> & { embedding: number[] }>) {
    this.chunks = this.chunks.filter((c) => !(c.kind === kind && c.ref === ref))
    for (const c of chunks) this.chunks.push({ ...c, kind, ref, hash })
  }
  async pruneSources(kind: KnowledgeKind, keep: ReadonlySet<string>) {
    const before = this.chunks.length
    this.chunks = this.chunks.filter((c) => c.kind !== kind || keep.has(c.ref))
    return before - this.chunks.length
  }
  async nearest(embedding: number[], limit: number) {
    return this.chunks
      .map(({ hash: _h, embedding: e, ...c }) => ({ ...c, distance: cosine(embedding, e) }))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, limit)
  }
  async addDeskAnswer(a: Omit<DeskAnswer, 'id'>) {
    const d = { ...a, id: `desk-${++this.#n}` }
    this.deskAnswers.push(d)
    return d
  }
  async step<T>(messageId: string, step: string) {
    const k = `${messageId}/${step}`
    return this.steps.has(k) ? { result: this.steps.get(k) as T } : null
  }
  async recordStep<T>(messageId: string, step: string, result: T) {
    const k = `${messageId}/${step}`
    if (!this.steps.has(k)) this.steps.set(k, structuredClone(result))
    return this.steps.get(k) as T
  }
  answers = new Map<string, Record<string, string>>()
  async setMessageAnswers(messageId: string, answers: Record<string, string>) {
    this.answers.set(messageId, { ...answers })
  }
  async queue(p: Omit<Pending, 'attempts'>) {
    if (!this.pendingRows.has(p.messageId)) this.pendingRows.set(p.messageId, { ...p, attempts: 0 })
  }
  async pending(olderThan: Date, limit: number) {
    return [...this.pendingRows.values()].filter((p) => p.queuedAt < olderThan).slice(0, limit)
  }
  async attempt(messageId: string) {
    const p = this.pendingRows.get(messageId)
    if (p) p.attempts++
  }
  async done(messageId: string) {
    this.pendingRows.delete(messageId)
  }
  async costUsd(conversationId: string) {
    return this.costs.get(conversationId) ?? 0
  }
  async addCostUsd(conversationId: string, usd: number) {
    const next = (this.costs.get(conversationId) ?? 0) + usd
    this.costs.set(conversationId, next)
    return next
  }
  async notices(conversationId: string, escalatedAt: Date) {
    return this.noticeRows.filter((n) => n.conversationId === conversationId && n.escalatedAt === escalatedAt.getTime()).map((n) => n.target)
  }
  async recordNotice(conversationId: string, escalatedAt: Date, target: NoticeTarget, personId: string | null) {
    if (this.noticeRows.some((n) => n.conversationId === conversationId && n.escalatedAt === escalatedAt.getTime() && n.target === target)) return false
    this.noticeRows.push({ conversationId, escalatedAt: escalatedAt.getTime(), target, personId })
    return true
  }
  async choreRanAt(name: string) {
    return this.chores.get(name) ?? null
  }
  async choreRan(name: string, at: Date) {
    this.chores.set(name, at)
  }
  async deleteConversationsBefore(before: Date) {
    this.deleted.push(before)
    return this.onDeleteBefore(before)
  }
  async forgetMember(memberId: string) {
    for (const d of this.deskAnswers) if (d.filedBy === memberId) d.filedBy = FORMER_MEMBER
    for (const n of this.noticeRows) if (n.personId === memberId) n.personId = FORMER_MEMBER
  }
}
