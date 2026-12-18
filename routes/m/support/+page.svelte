<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- filters and the picked chat live in the query string */
  import Settings from '@lucide/svelte/icons/settings'
  import { messageFns } from 'eigen-sdk/official'
  import { Button, docTitle, enhance, ErrorNotice, Label, PageFrame, PageHeader, resolve, StatusPill, Textarea, uiLocale, type PageProps } from 'eigen-sdk/official/ui'
  import { supportMessages } from '../../../messages'
  import type { ConversationView, MessageView } from '../../../page-server'
  import type { actions, load } from './+page.server'

  /**
   * The Support desk: the chats (filter by channel, state, who, mood; a customer chat names its company and plan), the picked chat with take over / reply /
   * hand back / close, and the knowledge gaps to answer into the desk answers. Every button is a support.* tool.
   */
  let { data, form }: PageProps<typeof load, typeof actions> = $props()

  const m = messageFns(supportMessages, uiLocale)

  const STATE = {
    open: () => m.support_state_open(),
    waiting: () => m.support_state_waiting(),
    with_person: () => m.support_state_with_person(),
    closed: () => m.support_state_closed(),
  } as const
  const TIER = { visitor: () => m.support_tier_visitor(), user: () => m.support_tier_user(), pro: () => m.support_tier_pro() } as const
  const PLAN = { pro: () => m.support_plan_pro(), free: () => m.support_plan_free() } as const
  const CHANNEL = $derived(Object.fromEntries(data.channels.map((ch) => [ch.id, () => ch.name])))
  const MOOD = { calm: () => m.support_mood_calm(), unsure: () => m.support_mood_unsure(), annoyed: () => m.support_mood_annoyed(), angry: () => m.support_mood_angry() } as const
  const ATTEMPTED = {
    takeOver: () => m.support_attempted_take_over(),
    reply: () => m.support_attempted_reply(),
    replyByEmail: () => m.support_attempted_reply_by_email(),
    handBack: () => m.support_attempted_hand_back(),
    close: () => m.support_attempted_close(),
    fileAnswer: () => m.support_attempted_file(),
  } as const

  const when = (iso: string) => new Date(iso).toLocaleString(uiLocale(), { dateStyle: 'short', timeStyle: 'short' })
  const failure = $derived(form && 'error' in form ? form : null)
  const opened = $derived(data.opened)
  const mine = $derived(opened?.conversation.state === 'with_person' && opened.conversation.holderId === data.me)

  /** The desk's URL with one filter changed (or the picked chat). */
  function href(change: Record<string, string | null>): string {
    const q = new URLSearchParams()
    const next = { site: data.filter.site, state: data.filter.state, tier: data.filter.tier, mood: data.filter.mood, c: opened?.conversation.id ?? null, ...change }
    for (const [k, v] of Object.entries(next)) if (v) q.set(k, v)
    const s = q.toString()
    return `${resolve('/m/support')}${s ? `?${s}` : ''}`
  }

  const who = (c: ConversationView) => c.visitorIdentity?.name ?? c.visitorIdentity?.email ?? c.email ?? TIER[c.tier]()
  const author = (msg: MessageView, people: Record<string, string>) =>
    msg.author === 'person' ? (people[msg.personId ?? ''] ?? msg.personId ?? '') : msg.author === 'bot' ? m.support_author_bot() : m.support_author_visitor()
</script>

<svelte:head><title>{docTitle(m.support_title())}</title></svelte:head>

{#snippet filterRow(label: string, name: 'site' | 'state' | 'tier' | 'mood', current: string | null, options: Record<string, () => string>)}
  <div class="flex flex-wrap items-center gap-1.5 text-xs" role="group" aria-label={label}>
    <span class="mr-1 text-muted-foreground">{label}</span>
    <a href={href({ [name]: null, c: null })} class="rounded-full border px-2.5 py-1 {current === null ? 'border-foreground' : 'border-border text-muted-foreground'}">{m.support_all()}</a>
    {#each Object.entries(options) as [value, word] (value)}
      <a href={href({ [name]: value, c: null })} class="rounded-full border px-2.5 py-1 {current === value ? 'border-foreground' : 'border-border text-muted-foreground'}">{word()}</a>
    {/each}
  </div>
{/snippet}

<PageFrame testid="support-desk">
  <PageHeader title={m.support_title()} part="support" description={m.support_intro()}>
    {#snippet actions()}
      <Button href={resolve('/m/support/settings')} variant="outline" data-testid="support-settings-link">
        <Settings class="size-4" aria-hidden="true" />
        {m.support_settings()}
      </Button>
    {/snippet}
  </PageHeader>

  {#if failure}
    <ErrorNotice class="mt-4 text-xs" error={failure.error} agent={failure.agent ?? null} attempted={ATTEMPTED[failure.action as keyof typeof ATTEMPTED]()} />
  {/if}

  <div class="mt-6 space-y-2">
    {#if data.channels.length > 1}{@render filterRow(m.support_filter_channel(), 'site', data.filter.site, CHANNEL)}{/if}
    {@render filterRow(m.support_filter_state(), 'state', data.filter.state, STATE)}
    {@render filterRow(m.support_filter_tier(), 'tier', data.filter.tier, TIER)}
    {@render filterRow(m.support_filter_mood(), 'mood', data.filter.mood, MOOD)}
  </div>

  <div class="mt-4 grid gap-4 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
    <ul class="divide-y divide-border self-start rounded-xl border border-border" data-testid="support-conversations">
      {#each data.listed.conversations as c (c.id)}
        <li>
          <a href={href({ c: c.id })} class="block px-4 py-3 hover:bg-muted/50 {opened?.conversation.id === c.id ? 'bg-muted' : ''}">
            <span class="flex items-center justify-between gap-2">
              <span class="truncate text-sm font-medium">{who(c)}</span>
              <span class="shrink-0 text-xs text-muted-foreground">{when(c.lastMessageAt)}</span>
            </span>
            <span class="mt-1 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
              <StatusPill label={STATE[c.state]()} on={c.state === 'waiting'} />
              <span>{TIER[c.tier]()}</span>
              {#if c.companyName}<span data-testid="support-company">· {c.companyName}{c.plan ? ` (${PLAN[c.plan]()})` : ''}</span>{/if}
              {#if c.mood}<span>· {MOOD[c.mood]()}</span>{/if}
              {#if c.area}<span>· {c.area}</span>{/if}
              {#if c.holderId}<span>· {m.support_held_by({ name: data.listed.people[c.holderId] ?? c.holderId })}</span>{/if}
            </span>
          </a>
        </li>
      {:else}
        <li class="space-y-2 px-4 py-6 text-sm text-muted-foreground" data-testid="support-conversations-empty">
          {#if !data.hasSite}
            <p>{m.support_no_site()}</p>
            <Button href={resolve('/m/support/settings')} size="sm" variant="outline" data-testid="support-add-site">{m.support_no_site_action()}</Button>
          {:else if data.filter.site || data.filter.state || data.filter.tier || data.filter.mood}
            <p>{m.support_no_conversations_filtered()}</p>
            <a href={href({ site: null, state: null, tier: null, mood: null, c: null })} class="underline underline-offset-2" data-testid="support-clear-filters">{m.support_clear_filters()}</a>
          {:else}
            <p>{m.support_no_conversations()}</p>
          {/if}
        </li>
      {/each}
    </ul>

    <section class="min-w-0 rounded-xl border border-border p-4" data-testid="support-conversation">
      {#if !opened}
        <p class="text-sm text-muted-foreground">{m.support_pick_conversation()}</p>
      {:else}
        {@const c = opened.conversation}
        <header class="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
          <div class="space-y-0.5">
            <h2 class="text-base font-medium">{who(c)}</h2>
            <p class="text-xs text-muted-foreground">{TIER[c.tier]()} · {STATE[c.state]()}{c.area ? ` · ${c.area}` : ''}{c.mood ? ` · ${MOOD[c.mood]()}` : ''}</p>
            {#if c.companyName}<p class="text-xs text-muted-foreground" data-testid="support-company-detail">{m.support_company({ company: c.companyName, plan: c.plan ? PLAN[c.plan]() : '' })}</p>{/if}
            {#if c.visitorIdentity?.name}<p class="text-xs text-muted-foreground">{m.support_identity({ name: c.visitorIdentity.name })}</p>{/if}
            {#if c.email}<p class="text-xs text-muted-foreground">{m.support_visitor_email({ email: c.email })}</p>{/if}
            {#if c.consentAt}<p class="text-xs text-muted-foreground">{m.support_visitor_consent({ when: when(c.consentAt) })}</p>{/if}
          </div>
          <div class="flex flex-wrap gap-2">
            {#if c.state === 'open' || c.state === 'waiting'}
              <form method="post" action="?/takeOver" use:enhance>
                <input type="hidden" name="conversationId" value={c.id} />
                <Button type="submit" size="sm" data-testid="support-take-over">{m.support_take_over()}</Button>
              </form>
            {/if}
            {#if c.state === 'with_person' && (mine || data.admin)}
              <form method="post" action="?/handBack" use:enhance>
                <input type="hidden" name="conversationId" value={c.id} />
                <Button type="submit" size="sm" variant="outline" data-testid="support-hand-back">{m.support_hand_back()}</Button>
              </form>
            {/if}
            {#if c.state !== 'closed'}
              <form method="post" action="?/close" use:enhance>
                <input type="hidden" name="conversationId" value={c.id} />
                <Button type="submit" size="sm" variant="outline" data-testid="support-close">{m.support_close()}</Button>
              </form>
            {/if}
          </div>
        </header>

        <ol class="mt-4 space-y-3" data-testid="support-messages">
          {#each opened.messages as msg (msg.id)}
            <li class="rounded-lg px-3 py-2 text-sm {msg.author === 'visitor' ? 'bg-muted' : 'border border-border'}">
              <p class="text-xs text-muted-foreground">{author(msg, opened.people)} · {when(msg.at)}</p>
              <p class="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{msg.text}</p>
              {#if msg.failedAt}
                <p class="mt-1 text-xs text-destructive" data-testid="support-message-failed">{m.support_message_failed()} {msg.failure}</p>
              {/if}
              {#if msg.sources.length}
                <p class="mt-2 text-xs text-muted-foreground">
                  {m.support_sources()}:
                  {#each msg.sources as s, i (s.ref)}{#if i > 0}, {/if}{#if s.url}<a class="underline underline-offset-2" href={s.url} rel="noopener noreferrer" target="_blank">{s.title}</a>{:else}{s.title}{/if}{/each}
                </p>
              {/if}
              {#if Object.keys(msg.answers).length}
                <details class="mt-1 text-xs text-muted-foreground">
                  <summary>{m.support_jev_answers()}</summary>
                  <ul class="mt-1">
                    {#each Object.entries(msg.answers) as [kind, choice] (kind)}<li>{kind}: {choice}</li>{/each}
                  </ul>
                </details>
              {/if}
            </li>
          {/each}
        </ol>

        {#if mine}
          <form method="post" action="?/reply" use:enhance class="mt-4 space-y-2">
            <input type="hidden" name="conversationId" value={c.id} />
            <Textarea name="text" rows={3} required placeholder={m.support_reply_placeholder()} data-testid="support-reply-text" />
            <Button type="submit" size="sm" data-testid="support-reply-send">{m.support_send()}</Button>
          </form>
        {:else if c.state !== 'closed'}
          <p class="mt-4 text-xs text-muted-foreground">{m.support_take_over_hint()}</p>
        {/if}

        {#if c.state === 'waiting' && c.email}
          <section class="mt-4 space-y-2 border-t border-border pt-4" data-testid="support-reply-by-email">
            <h3 class="text-sm font-medium">{m.support_reply_by_email()}</h3>
            {#if data.replyFrom}
              <p class="text-xs text-muted-foreground">{m.support_reply_by_email_intro({ email: c.email })}</p>
              <form method="post" action="?/replyByEmail" use:enhance class="space-y-2">
                <input type="hidden" name="conversationId" value={c.id} />
                <Textarea name="text" rows={4} required placeholder={m.support_reply_placeholder()} data-testid="support-email-text" />
                <Button type="submit" size="sm" data-testid="support-email-send">{m.support_reply_by_email()}</Button>
              </form>
            {:else}
              <p class="text-xs text-muted-foreground">{m.support_reply_by_email_no_sender()}</p>
            {/if}
          </section>
        {/if}
      {/if}
    </section>
  </div>

  <section class="mt-8 space-y-3" data-testid="support-gaps">
    <h2 class="text-base font-medium">{m.support_gaps_title()}</h2>
    <p class="text-sm text-muted-foreground">{m.support_gaps_intro()}</p>
    {#each data.gaps.areas as group (group.area ?? '')}
      <div class="space-y-2">
        <h3 class="text-sm font-medium">{group.area ?? m.support_gap_unsorted()}</h3>
        <ul class="divide-y divide-border rounded-xl border border-border">
          {#each group.gaps as g (g.id)}
            <li class="space-y-2 px-4 py-3">
              <p class="text-sm [overflow-wrap:anywhere]">{g.question}</p>
              <details>
                <summary class="cursor-pointer text-xs text-muted-foreground">{m.support_file_answer()}</summary>
                <form method="post" action="?/fileAnswer" use:enhance class="mt-2 space-y-2">
                  <input type="hidden" name="gapId" value={g.id} />
                  <input type="hidden" name="question" value={g.question} />
                  <Label for={`answer-${g.id}`}>{m.support_answer_label()}</Label>
                  <Textarea id={`answer-${g.id}`} name="answer" rows={3} required />
                  <Button type="submit" size="sm">{m.support_file_answer()}</Button>
                </form>
              </details>
            </li>
          {/each}
        </ul>
      </div>
    {:else}
      <p class="text-sm text-muted-foreground">{m.support_gaps_none()}</p>
    {/each}
  </section>
</PageFrame>
