import { createHash } from 'node:crypto'
import type { KnowledgeSources, MessageSource } from '../types'
import type { PipelineDeps, SourceDoc } from './deps'
import type { KnowledgeKind, ScoredChunk } from './store'

/**
 * The support knowledge (plan §4.1): an allowlist, never the whole brain. `refreshKnowledge` reads
 * the allowlisted sources through their modules' tools, splits them into passages, embeds and keeps
 * them in the module's own index; desk answers are indexed when filed. `searchKnowledge` searches
 * only that index. Splitting is structure (paragraphs, a size bound), never meaning.
 */

const PASSAGE_CHARS = 1_200
export const SEARCH_LIMIT = 6

export function passagesOf(text: string): string[] {
  const out: string[] = []
  let cur = ''
  for (const para of text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)) {
    for (let i = 0; i < para.length; i += PASSAGE_CHARS) {
      const piece = para.slice(i, i + PASSAGE_CHARS)
      if (cur && cur.length + piece.length + 2 > PASSAGE_CHARS) {
        out.push(cur)
        cur = ''
      }
      cur = cur ? `${cur}\n\n${piece}` : piece
    }
  }
  if (cur) out.push(cur)
  return out
}

const hashOf = (d: SourceDoc) => createHash('sha256').update(JSON.stringify([d.title, d.url, d.text])).digest('hex')

/** Indexes one source's passages (its title leads each passage's embedding text). */
export async function indexSource(d: Pick<PipelineDeps, 'pipeline' | 'embed' | 'now'>, kind: KnowledgeKind, doc: SourceDoc, billTo?: string): Promise<void> {
  const passages = passagesOf(doc.text)
  const vectors = passages.length ? await d.embed(passages.map((p) => `${doc.title}\n\n${p}`), billTo) : []
  if (vectors.length !== passages.length) throw new Error(`support: the embedding service answered ${vectors.length} vectors for ${passages.length} passages`)
  await d.pipeline.replaceSource(
    kind,
    doc.ref,
    hashOf(doc),
    passages.map((text, seq) => ({ seq, title: doc.title, url: doc.url, text, embedding: vectors[seq] })),
    d.now(),
  )
}

async function syncKind(d: PipelineDeps, kind: KnowledgeKind, docs: SourceDoc[]): Promise<{ indexed: number; removed: number }> {
  const known = await d.pipeline.indexedHashes(kind)
  let indexed = 0
  for (const doc of docs) {
    if (known.get(doc.ref) === hashOf(doc)) continue
    await indexSource(d, kind, doc)
    indexed++
  }
  const removed = await d.pipeline.pruneSources(kind, new Set(docs.map((x) => x.ref)))
  return { indexed, removed }
}

/**
 * Brings the index in line with the allowlist: new and changed sources embedded, dropped ones removed.
 * Desk answers stay. Each kind syncs on its own: one that fails (e.g. the website has no public domain
 * to cite) loses its passages, so nothing is cited from a source that can't be read as it should be;
 * the others still sync, and the failure is thrown at the end, loud.
 */
export async function refreshKnowledge(d: PipelineDeps, sources: KnowledgeSources): Promise<Record<'website' | 'drive' | 'wiki', { indexed: number; removed: number }>> {
  const failures: string[] = []
  const sync = async (kind: 'website' | 'drive' | 'wiki', read: () => Promise<SourceDoc[]>) => {
    try {
      return await syncKind(d, kind, await read())
    } catch (err) {
      failures.push(`${kind}: ${err instanceof Error ? err.message : String(err)}`)
      return { indexed: 0, removed: await d.pipeline.pruneSources(kind, new Set()) }
    }
  }
  const out = {
    website: await sync('website', async () => (sources.websitePages ? d.readSources.website() : [])),
    drive: await sync('drive', async () => (sources.driveFolderId ? d.readSources.drive(sources.driveFolderId) : [])),
    wiki: await sync('wiki', async () => (sources.wikiPages.length ? d.readSources.wiki(sources.wikiPages) : [])),
  }
  if (failures.length) throw new Error(`support knowledge refresh: ${failures.join('; ')}`)
  return out
}

export type Passage = { ref: string; text: string; source: MessageSource }

/** The passages nearest the visitor's message, each with the source it came from. */
export async function searchKnowledge(d: Pick<PipelineDeps, 'pipeline' | 'embed'>, query: string): Promise<Passage[]> {
  const [vector] = await d.embed([query])
  if (!vector) throw new Error('support: the embedding service answered no vector for the visitor’s message')
  const hits: ScoredChunk[] = await d.pipeline.nearest(vector, SEARCH_LIMIT)
  return hits.map((h, i) => ({ ref: `P${i + 1}`, text: h.text, source: { kind: h.kind, ref: h.ref, title: h.title, url: h.url } }))
}
