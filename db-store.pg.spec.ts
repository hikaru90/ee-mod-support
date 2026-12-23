import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PgSupportStore } from './db-store'
import { PgPipelineStore } from './pipeline/store'
import { conversation, describeSupportStore, site } from './store-contract'

/**
 * The Postgres SupportStore on a real Postgres (the core's test DB, :5433), AS THE MODULE ROLE
 * on its own schema mod_support, after this repo's migrations ran in journal order. Every test
 * starts on empty tables. Needs DATABASE_URL (a role that may create roles and schemas); skipped
 * without it.
 *
 * The role and schema are made the way the core's module-db provisions them (LOGIN, NOINHERIT,
 * search_path = its schema, which it owns), and each migration file runs in its own transaction
 * split on `--> statement-breakpoint`, as the core's module migration runner does. The core's
 * bookkeeping (drizzle.__ee_module_migrations) and add-only lint are the core's own tests, not here.
 */

const url = process.env.DATABASE_URL?.trim()
const ROLE = 'mod_support'
const MIGRATIONS = join(import.meta.dirname, 'migrations')
const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] }

async function dropModuleDb(owner: postgres.Sql): Promise<void> {
  await owner.begin(async (tx) => {
    const [role] = await tx`SELECT 1 FROM pg_roles WHERE rolname = ${ROLE}`
    if (role) await tx`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = ${ROLE}`
    await tx.unsafe(`DROP SCHEMA IF EXISTS "${ROLE}" CASCADE`)
    // A core run on the same test DB leaves the module's bookkeeping policy and rows behind.
    const [book] = await tx`SELECT to_regclass('drizzle.__ee_module_migrations') AS t`
    if (book?.t) {
      await tx.unsafe(`DROP POLICY IF EXISTS "${ROLE}" ON drizzle.__ee_module_migrations`)
      await tx`DELETE FROM drizzle.__ee_module_migrations WHERE module_id = 'support'`
    }
    if (role) {
      await tx.unsafe(`DROP OWNED BY "${ROLE}"`)
      await tx.unsafe(`DROP ROLE "${ROLE}"`)
    }
  })
}

describe.skipIf(!url)('Support store (Postgres, module role)', () => {
  let owner: postgres.Sql
  let sql: postgres.Sql
  const applied: string[] = []

  beforeAll(async () => {
    owner = postgres(url!, { prepare: false, max: 2, onnotice: () => {} })
    await dropModuleDb(owner)
    const password = randomBytes(16).toString('hex')
    const [{ db }] = await owner<{ db: string }[]>`SELECT current_database() AS db`
    await owner.unsafe(`CREATE ROLE "${ROLE}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`)
    await owner.unsafe(`ALTER ROLE "${ROLE}" SET search_path = "${ROLE}"`)
    await owner.unsafe(`GRANT CONNECT ON DATABASE "${db}" TO "${ROLE}"`)
    await owner.unsafe(`CREATE SCHEMA "${ROLE}" AUTHORIZATION "${ROLE}"`)

    const u = new URL(url!)
    u.username = ROLE
    u.password = password
    sql = postgres(u.toString(), { prepare: false, max: 2, onnotice: () => {} })
    for (const { tag } of journal.entries) {
      // A site from before 0004 holds a sealed secret; 0004_channels must erase it.
      if (tag === '0004_channels')
        await sql`INSERT INTO site (id, name, style, secret_sealed, secret_rotated_at) VALUES ('old', 'Old', '{}'::jsonb, 'sealed-old', now())`
      const statements = readFileSync(join(MIGRATIONS, `${tag}.sql`), 'utf8')
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
      await sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL search_path TO "${ROLE}"`)
        for (const stmt of statements) await tx.unsafe(stmt)
      })
      applied.push(tag)
    }
  })
  afterAll(async () => {
    await sql?.end()
    if (owner) {
      await dropModuleDb(owner)
      await owner.end()
    }
  })

  it('runs every migration as the module role inside its own schema, which holds its tables', async () => {
    expect(applied).toEqual(journal.entries.map((e: { tag: string }) => e.tag))
    const [who] = await sql`SELECT current_user AS u, current_schema() AS s`
    expect(who).toEqual({ u: ROLE, s: ROLE })
    const tables = await owner`SELECT table_name FROM information_schema.tables WHERE table_schema = ${ROLE} ORDER BY table_name`
    expect(tables.map((r) => r.table_name)).toEqual(expect.arrayContaining(['conversation', 'desk_answer', 'duty_override', 'duty_slot', 'gap', 'knowledge_chunk', 'knowledge_source', 'message', 'pipeline_step', 'rules', 'site']))
    // 0004_channels: the stored secret is erased, the site became a website.
    expect(await sql`SELECT secret_sealed, secret_rotated_at, kind, pass_issuer FROM site WHERE id = 'old'`).toEqual([
      { secret_sealed: null, secret_rotated_at: null, kind: 'website', pass_issuer: null },
    ])
    await sql`DELETE FROM site WHERE id = 'old'`
    // Nothing of the company schema: the module role has no usage on public (core migration 0256).
    const [{ usage }] = await sql`SELECT has_schema_privilege('public', 'USAGE') AS usage`
    expect(usage).toBe(false)
  })

  it('pipeline store on Postgres: knowledge chunks ranked by cosine, steps once, queue, cost, notices, chores, retention', async () => {
    const AT = new Date('2026-12-14T10:00:00.000Z')
    const support = new PgSupportStore(sql)
    const p = new PgPipelineStore(sql)
    await sql`TRUNCATE site, conversation, message, gap, knowledge_chunk, desk_answer CASCADE`

    await p.replaceSource('website', 'pricing', 'h1', [
      { seq: 0, title: 'Pricing', url: 'https://k.de/pricing', text: 'Pro costs 30 euro', embedding: [1, 0, 0] },
      { seq: 1, title: 'Pricing', url: 'https://k.de/pricing', text: 'Free is free', embedding: [0, 1, 0] },
    ], AT)
    await p.replaceSource('desk', 'd1', 'h2', [{ seq: 0, title: 'Refunds', url: null, text: 'Refunds within 14 days', embedding: [0, 0, 1] }], AT)
    expect([...(await p.indexedHashes('website')).entries()]).toEqual([['pricing', 'h1']])
    const near = await p.nearest([0.9, 0.1, 0], 2)
    expect(near.map((c) => c.text)).toEqual(['Pro costs 30 euro', 'Free is free'])
    expect(near[0].distance).toBeLessThan(near[1].distance)
    await p.replaceSource('website', 'pricing', 'h3', [{ seq: 0, title: 'Pricing', url: null, text: 'new', embedding: [1, 1, 0] }], AT)
    expect((await p.nearest([1, 1, 0], 5)).filter((c) => c.kind === 'website').map((c) => c.text)).toEqual(['new'])
    expect(await p.pruneSources('website', new Set())).toBe(1)
    await expect(p.replaceSource('wiki', 'x', 'h', [{ seq: 0, title: 't', url: null, text: 't', embedding: [] }], AT)).rejects.toThrow(/non-empty/)

    const desk = await p.addDeskAnswer({ question: 'q', answer: 'a', filedBy: 'anna', gapId: null, filedAt: AT })
    expect(desk.id).toMatch(/[0-9a-f-]{36}/)

    await support.addSite(site('s'))
    const c = await support.addConversation(conversation('s'))
    const m = await support.addMessage({ conversationId: c.id, author: 'visitor', personId: null, text: 'hi', sources: [], decisionIds: [], answers: {}, at: AT })
    expect(await p.step(m.id, 'understand')).toBeNull()
    expect(await p.recordStep(m.id, 'understand', { intent: 'question' }, AT)).toEqual({ intent: 'question' })
    expect(await p.recordStep(m.id, 'understand', { intent: 'other' }, AT)).toEqual({ intent: 'question' })
    await p.setMessageAnswers(m.id, { 'support.mood': 'calm' })

    await p.queue({ messageId: m.id, conversationId: c.id, talkToPerson: false, queuedAt: AT })
    expect((await p.pending(new Date(AT.getTime() + 1000), 10)).map((x) => x.messageId)).toEqual([m.id])
    await p.attempt(m.id)
    expect((await p.pending(new Date(AT.getTime() + 1000), 10))[0].attempts).toBe(1)
    await p.done(m.id)
    expect(await p.pending(new Date(AT.getTime() + 1000), 10)).toEqual([])

    expect(await p.costUsd(c.id)).toBe(0)
    expect(await p.addCostUsd(c.id, 0.25)).toBeCloseTo(0.25)
    expect(await p.addCostUsd(c.id, 0.5)).toBeCloseTo(0.75)

    const told = { step: 'bell' as const, personId: 'anna', at: AT }
    expect(await p.recordTold(c.id, 'waiting:1', told)).toBe(true)
    expect(await p.recordTold(c.id, 'waiting:1', told)).toBe(false)
    expect(await p.told(c.id, 'waiting:1')).toEqual([told])
    expect(await p.told(c.id, 'waiting:2')).toEqual([])

    expect(await p.choreRanAt('retention')).toBeNull()
    await p.choreRan('retention', AT)
    expect(await p.choreRanAt('retention')).toEqual(AT)

    await p.forgetMember('anna')
    expect(await p.deleteConversationsBefore(new Date(AT.getTime() + 1000))).toBe(1)
    expect(await support.messages(c.id)).toEqual([])
  })

  describeSupportStore('Postgres', async () => {
    await sql`TRUNCATE site, conversation, message, gap, duty_slot, duty_override, rules, knowledge_source CASCADE`
    return new PgSupportStore(sql)
  })
})
