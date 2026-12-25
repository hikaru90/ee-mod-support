<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- filters and the picked chat live in the query string */
  import AppWindow from '@lucide/svelte/icons/app-window'
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import Bot from '@lucide/svelte/icons/bot'
  import ChevronDown from '@lucide/svelte/icons/chevron-down'
  import Globe from '@lucide/svelte/icons/globe'
  import Info from '@lucide/svelte/icons/info'
  import Lightbulb from '@lucide/svelte/icons/lightbulb'
  import ListFilter from '@lucide/svelte/icons/list-filter'
  import Settings from '@lucide/svelte/icons/settings'
  import { messageFns } from 'eigen-sdk/official'
  import { Button, docTitle, enhance, ErrorNotice, Label, PageTitle, Popover, resolve, Textarea, uiLocale, UserAvatar, type PageProps, Badge, Heading, Item, Text } from 'eigen-sdk/official/ui'
  import { supportMessages } from '../../../messages'
  import type { ConversationView, MessageView } from '../../../page-server'
  import type { actions, ChannelKind, ListedConversation, load } from './+page.server'

  /**
   * The Support desk, laid out like Messages: the chat list on the left (its own pane), the picked chat in
   * the middle, its details on the right. The list keeps the two kinds of channel apart — the in-app
   * assistant (people asking from inside their eigenEnterprise) and the website chats — and filters by
   * kind, state, who, mood and area. Every button is a support.* tool.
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
  const MOOD = { calm: () => m.support_mood_calm(), unsure: () => m.support_mood_unsure(), annoyed: () => m.support_mood_annoyed(), angry: () => m.support_mood_angry() } as const
  const KIND = { in_app: () => m.support_channel_in_app(), website: () => m.support_channel_website() } as const
  const ATTEMPTED = {
    takeOver: () => m.support_attempted_take_over(),
    reply: () => m.support_attempted_reply(),
    replyByEmail: () => m.support_attempted_reply_by_email(),
    handBack: () => m.support_attempted_hand_back(),
    close: () => m.support_attempted_close(),
    fileAnswer: () => m.support_attempted_file(),
  } as const

  /** The chat opens at its newest message and stays there while new ones arrive, unless someone reads further up. */
  function followNewest(list: HTMLElement) {
    const toEnd = () => (list.scrollTop = list.scrollHeight)
    let atEnd = true
    const onScroll = () => (atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 48)
    toEnd()
    list.addEventListener('scroll', onScroll, { passive: true })
    const seen = new MutationObserver(() => atEnd && toEnd())
    seen.observe(list, { childList: true })
    return () => {
      seen.disconnect()
      list.removeEventListener('scroll', onScroll)
    }
  }

  const when = (iso: string) => new Date(iso).toLocaleString(uiLocale(), { dateStyle: 'short', timeStyle: 'short' })
  /** Today: the time; otherwise the date (the list's right edge). */
  const short = (iso: string) => {
    const d = new Date(iso)
    const sameDay = d.toDateString() === new Date().toDateString()
    return d.toLocaleString(uiLocale(), sameDay ? { timeStyle: 'short' } : { day: 'numeric', month: 'short' })
  }
  const failure = $derived(form && 'error' in form ? form : null)
  const opened = $derived(data.opened)
  const mine = $derived(opened?.conversation.state === 'with_person' && opened.conversation.holderId === data.me)
  const gapCount = $derived(data.gaps.areas.reduce((n, a) => n + a.gaps.length, 0))
  const channelOf = (siteId: string) => data.channels.find((c) => c.id === siteId) ?? null
  const kindOf = (c: ConversationView): ChannelKind => channelOf(c.siteId)?.kind ?? 'website'

  // The two kinds of channel, each its own section (a kind with no channel shows no section).
  const kinds = $derived((['in_app', 'website'] as const).filter((k) => data.channels.some((ch) => ch.kind === k) && (!data.filter.kind || data.filter.kind === k)))
  const websites = $derived(data.channels.filter((ch) => ch.kind === 'website'))
  const listedOf = (k: ChannelKind) => data.listed.conversations.filter((c) => kindOf(c) === k)
  let collapsed = $state<Record<ChannelKind, boolean>>({ in_app: false, website: false })
  let infoOpen = $state(false)

  type Query = { kind: string | null; site: string | null; state: string[]; tier: string[]; mood: string[]; area: string[]; c: string | null; view: string | null }
  const current = (): Query => ({
    kind: data.filter.kind,
    site: data.filter.site,
    state: data.filter.states,
    tier: data.filter.tiers,
    mood: data.filter.moods,
    area: data.filter.areas,
    c: opened?.conversation.id ?? null,
    view: data.view,
  })

  /** The desk's URL with some of the query changed. */
  function href(change: Partial<Query>): string {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries({ ...current(), ...change })) {
      if (Array.isArray(v)) {
        if (v.length) q.set(k, v.join(','))
      } else if (v) q.set(k, v)
    }
    const s = q.toString()
    return `${resolve('/m/support')}${s ? `?${s}` : ''}`
  }
  /** One filter value switched on or off (the list starts over: no chat picked). */
  const toggle = (name: 'state' | 'tier' | 'mood' | 'area', value: string) => {
    const now = current()[name]
    return href({ [name]: now.includes(value) ? now.filter((v) => v !== value) : [...now, value], c: null })
  }
  const filterCount = $derived(data.filter.states.length + data.filter.tiers.length + data.filter.moods.length + data.filter.areas.length)
  const anyFilter = $derived(filterCount > 0 || data.filter.kind !== null || data.filter.site !== null)

  const who = (c: ConversationView) => c.visitorIdentity?.name ?? c.visitorIdentity?.email ?? c.email ?? TIER[c.tier]()
  const author = (msg: MessageView, people: Record<string, string>) =>
    msg.author === 'person' ? (people[msg.personId ?? ''] ?? msg.personId ?? '') : msg.author === 'bot' ? m.support_author_bot() : m.support_author_visitor()
  const lastLine = (c: ListedConversation) => {
    if (!c.last) return ''
    const by = c.last.author === 'visitor' ? '' : `${c.last.author === 'bot' ? m.support_author_bot() : (data.listed.people[c.last.personId ?? ''] ?? '')}: `
    return `${by}${c.last.text}`
  }
  /** A chat's second line in the list: the company (in-app) or the website's name. */
  const where = (c: ConversationView) =>
    c.companyName ? `${c.companyName}${c.plan ? ` · ${PLAN[c.plan]()}` : ''}` : kindOf(c) === 'website' && websites.length > 1 ? (channelOf(c.siteId)?.name ?? '') : ''
  const stateTone = (s: ConversationView['state']) =>
    s === 'waiting' ? 'bg-amber-500' : s === 'with_person' ? 'bg-sky-500' : s === 'open' ? 'bg-emerald-500' : 'bg-foreground/25'
</script>

<svelte:head><title>{docTitle(m.support_title())}</title></svelte:head>

{#snippet chip(label: string, on: boolean, to: string, testid: string)}
  <Badge href={to} variant={on ? 'default' : 'outline'} aria-pressed={on} data-testid={testid}>{label}</Badge>
{/snippet}

{#snippet filterGroup(label: string, name: 'state' | 'tier' | 'mood' | 'area', chosen: string[], options: Array<[string, string]>)}
  <div class="space-y-1.5" role="group" aria-label={label}>
    <Text as="p" size="small" tone="muted">{label}</Text>
    <div class="flex flex-wrap gap-1.5">
      {#each options as [value, word] (value)}{@render chip(word, chosen.includes(value), toggle(name, value), `support-filter-${name}-${value}`)}{/each}
    </div>
  </div>
{/snippet}

{#snippet row(c: ListedConversation)}
  {@const on = opened?.conversation.id === c.id}
  <li>
    <Item.Root size="xs" class="min-w-0 flex-nowrap {on ? 'bg-primary text-primary-foreground [a]:hover:bg-primary' : ''}">
      {#snippet child({ props })}
    <a
      {...props}
      href={href({ c: c.id, view: null })}
      aria-current={on ? 'true' : undefined}
      data-testid="support-conversation-row"
      data-kind={kindOf(c)}
      data-state={c.state}
    >
      <span class="relative shrink-0">
        <UserAvatar name={who(c)} size="sm" testid="support-row-avatar" />
        <span class="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background {stateTone(c.state)}" title={STATE[c.state]()} aria-hidden="true"></span>
      </span>
      <span class="min-w-0 flex-1">
        <span class="flex items-center gap-2">
          <span class="min-w-0 flex-1 truncate type-label">{who(c)}</span>
          <span class="shrink-0 type-small {on ? 'text-primary-foreground/75' : 'text-muted-foreground'}">{short(c.lastMessageAt)}</span>
        </span>
        {#if where(c)}
          <span class="block truncate type-small {on ? 'text-primary-foreground/75' : 'text-muted-foreground'}" data-testid="support-company">{where(c)}</span>
        {/if}
        <span class="block truncate type-small {on ? 'text-primary-foreground/90' : c.last?.failed ? 'text-destructive' : 'text-foreground/70'}">
          {c.last?.failed ? `${m.support_failed_short()} · ` : ''}{lastLine(c)}
        </span>
        <span class="sr-only">{STATE[c.state]()}</span>
      </span>
    </a>
      {/snippet}
    </Item.Root>
  </li>
{/snippet}

<div class="flex h-full min-h-0 w-full flex-1 overflow-hidden bg-background" data-testid="support-desk">
  <!-- ── The chat list: channels apart, filters on top (on phones the whole page until a chat is open) ── -->
  <nav
    class={['min-h-0 w-full shrink-0 flex-col border-border bg-foreground/[0.025] @lg:flex @lg:w-[320px] @lg:border-r', opened || data.view ? 'hidden' : 'flex']}
    aria-label={m.support_title()}
    data-testid="support-list"
  >
    <PageTitle title={m.support_title()} part="support" class="border-b border-border px-6">
      {#snippet actions()}
        <Button href={resolve('/m/support/settings')} variant="outline" size="icon" aria-label={m.support_settings()} title={m.support_settings()} data-testid="support-settings-link">
          <Settings class="size-4" aria-hidden="true" />
        </Button>
      {/snippet}
    </PageTitle>

    <div class="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2.5">
      <div class="flex min-w-0 flex-1 flex-wrap gap-1.5" role="group" aria-label={m.support_filter_channel()}>
        {@render chip(m.support_all(), data.filter.kind === null && data.filter.site === null, href({ kind: null, site: null, c: null }), 'support-kind-all')}
        {#each ['in_app', 'website'] as const as k (k)}
          {#if data.channels.some((ch) => ch.kind === k)}
            {@render chip(KIND[k](), data.filter.kind === k, href({ kind: k, site: null, c: null }), `support-kind-${k}`)}
          {/if}
        {/each}
      </div>
      <Popover.Root>
        <Popover.Trigger>
          {#snippet child({ props })}
            <Button {...props} variant={filterCount ? 'default' : 'outline'} size="xs" data-testid="support-filters">
              <ListFilter aria-hidden="true" />
              {m.support_filters()}{filterCount ? ` · ${filterCount}` : ''}
            </Button>
          {/snippet}
        </Popover.Trigger>
        <Popover.Content align="end" class="w-72 space-y-3 p-4" data-testid="support-filters-panel">
          {@render filterGroup(m.support_filter_state(), 'state', data.filter.states, Object.entries(STATE).map(([k, f]) => [k, f()]))}
          {@render filterGroup(m.support_filter_tier(), 'tier', data.filter.tiers, Object.entries(TIER).map(([k, f]) => [k, f()]))}
          {@render filterGroup(m.support_filter_mood(), 'mood', data.filter.moods, Object.entries(MOOD).map(([k, f]) => [k, f()]))}
          {#if data.areas.length}{@render filterGroup(m.support_filter_area(), 'area', data.filter.areas, data.areas.map((a) => [a, a]))}{/if}
          {#if websites.length > 1}
            <div class="space-y-1.5" role="group" aria-label={m.support_channel_website()}>
              <p class="text-xs font-medium text-muted-foreground">{m.support_channel_website()}</p>
              <div class="flex flex-wrap gap-1.5">
                {#each websites as w (w.id)}{@render chip(w.name, data.filter.site === w.id, href({ site: data.filter.site === w.id ? null : w.id, kind: null, c: null }), 'support-filter-site')}{/each}
              </div>
            </div>
          {/if}
          {#if anyFilter}
            <a href={href({ kind: null, site: null, state: [], tier: [], mood: [], area: [], c: null })} class="block text-xs underline underline-offset-2" data-testid="support-clear-filters">{m.support_clear_filters()}</a>
          {/if}
        </Popover.Content>
      </Popover.Root>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto overscroll-none px-3 py-3">
      {#if !data.hasSite}
        <div class="space-y-2 px-2 py-4 text-sm text-muted-foreground" data-testid="support-conversations-empty">
          <p>{m.support_no_site()}</p>
          {#if data.admin}<Button href="{resolve('/m/support/settings')}?add" variant="outline" data-testid="support-add-site">{m.support_no_site_action()}</Button>{/if}
        </div>
      {/if}

      {#each kinds as k, i (k)}
        {@const list = listedOf(k)}
        <section class={i > 0 ? 'mt-4 border-t border-border pt-4' : ''} data-testid="support-section-{k}">
          <Button
            type="button"
            variant="ghost"
            class="w-full justify-start text-foreground/80"
            aria-expanded={!collapsed[k]}
            onclick={() => (collapsed[k] = !collapsed[k])}
          >
            {#if k === 'in_app'}<AppWindow class="opacity-70" aria-hidden="true" />{:else}<Globe class="opacity-70" aria-hidden="true" />{/if}
            <span class="min-w-0 flex-1 truncate text-left">{KIND[k]()}</span>
            <span class="type-small text-muted-foreground">{list.length}</span>
            <ChevronDown class="opacity-60 transition-transform {collapsed[k] ? '-rotate-90' : ''}" aria-hidden="true" />
          </Button>
          <p class="px-2 pb-1 type-small text-muted-foreground">{k === 'in_app' ? m.support_channel_in_app_hint() : m.support_channel_website_hint()}</p>
          {#if !collapsed[k]}
            <ul class="flex flex-col gap-px" data-testid={k === 'in_app' ? 'support-conversations-in-app' : 'support-conversations'}>
              {#each list as c (c.id)}{@render row(c)}{:else}
                <li class="px-2 py-1.5 text-xs text-muted-foreground" data-testid="support-section-empty">
                  {anyFilter ? m.support_no_conversations_filtered() : m.support_no_conversations()}
                </li>
              {/each}
            </ul>
          {/if}
        </section>
      {/each}
    </div>

    <a
      href={href({ view: data.view === 'gaps' ? null : 'gaps', c: null })}
      class="flex h-12 shrink-0 items-center gap-2 border-t border-border px-5 text-sm {data.view === 'gaps' ? 'bg-foreground/[0.06] font-medium' : 'text-foreground/80 hover:bg-foreground/[0.04]'}"
      data-testid="support-gaps-link"
    >
      <Lightbulb class="size-4 opacity-70" aria-hidden="true" />
      <span class="flex-1">{m.support_gaps_title()}</span>
      {#if gapCount}<span class="rounded-full bg-amber-500/15 px-2 text-xs font-medium text-amber-700 dark:text-amber-300">{gapCount}</span>{/if}
    </a>
  </nav>

  <!-- ── The picked chat (or the knowledge gaps) ── -->
  <section class={['min-h-0 min-w-0 flex-1 flex-col', opened || data.view ? 'flex' : 'hidden @lg:flex']} data-testid="support-conversation">
    {#if failure}
      <ErrorNotice class="border-b border-border px-5 py-2.5 text-xs" error={failure.error} agent={failure.agent ?? null} attempted={ATTEMPTED[failure.action as keyof typeof ATTEMPTED]()} />
    {/if}

    {#if data.view === 'gaps'}
      <header class="flex h-20 shrink-0 items-center gap-2 border-b border-border px-3 sm:px-5">
        <Button href={href({ view: null })} variant="ghost" size="icon" class="-ml-1 text-muted-foreground @lg:hidden" aria-label={m.support_back()}><ArrowLeft /></Button>
        <div class="min-w-0 flex-1">
          <Heading level={2}>{m.support_gaps_title()}</Heading>
          <p class="truncate text-xs text-muted-foreground">{m.support_gaps_intro()}</p>
        </div>
      </header>
      <div class="min-h-0 flex-1 space-y-4 overflow-y-auto p-5" data-testid="support-gaps">
        {#each data.gaps.areas as group (group.area ?? '')}
          <div class="space-y-2">
            <Heading level={3}>{group.area ?? m.support_gap_unsorted()}</Heading>
            <ul class="divide-y divide-border rounded-xl border border-border">
              {#each group.gaps as g (g.id)}
                <li class="space-y-2 p-4">
                  <p class="text-sm [overflow-wrap:anywhere]">{g.question}</p>
                  <details>
                    <summary class="cursor-pointer text-xs text-muted-foreground">{m.support_file_answer()}</summary>
                    <form method="post" action="?/fileAnswer" use:enhance class="mt-2 space-y-2">
                      <input type="hidden" name="gapId" value={g.id} />
                      <input type="hidden" name="question" value={g.question} />
                      <Label for={`answer-${g.id}`}>{m.support_answer_label()}</Label>
                      <Textarea id={`answer-${g.id}`} name="answer" rows={3} required />
                      <Button type="submit">{m.support_file_answer()}</Button>
                    </form>
                  </details>
                </li>
              {/each}
            </ul>
          </div>
        {:else}
          <p class="text-sm text-muted-foreground">{m.support_gaps_none()}</p>
        {/each}
      </div>
    {:else if !opened}
      <div class="flex h-full items-center justify-center p-8 text-center">
        <div class="max-w-sm space-y-2">
          <p class="text-sm text-muted-foreground">{m.support_pick_conversation()}</p>
          <p class="text-xs text-muted-foreground">{m.support_intro()}</p>
        </div>
      </div>
    {:else}
      {@const c = opened.conversation}
      {@const k = kindOf(c)}
      <header class="flex h-20 shrink-0 items-center gap-3 border-b border-border px-3 sm:px-5">
        <Button href={href({ c: null })} variant="ghost" size="icon" class="-ml-1 shrink-0 text-muted-foreground @lg:hidden" aria-label={m.support_back()} data-testid="support-back"><ArrowLeft /></Button>
        <UserAvatar name={who(c)} size="default" testid="support-chat-avatar" />
        <div class="min-w-0 flex-1">
          <Heading level={2}><span class="truncate">{who(c)}</span></Heading>
          <p class="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <Badge variant="outline" data-testid="support-channel-badge" data-kind={k}>
              {#if k === 'in_app'}<AppWindow aria-hidden="true" />{:else}<Globe aria-hidden="true" />{/if}
              {KIND[k]()}
            </Badge>
            <span class="truncate">{c.companyName ? where(c) : (channelOf(c.siteId)?.name ?? '')} · {STATE[c.state]()}</span>
          </p>
        </div>
        <div class="flex shrink-0 flex-wrap justify-end gap-2">
          {#if c.state === 'open' || c.state === 'waiting'}
            <form method="post" action="?/takeOver" use:enhance>
              <input type="hidden" name="conversationId" value={c.id} />
              <Button type="submit" data-testid="support-take-over">{m.support_take_over()}</Button>
            </form>
          {/if}
          {#if c.state === 'with_person' && (mine || data.admin)}
            <form method="post" action="?/handBack" use:enhance>
              <input type="hidden" name="conversationId" value={c.id} />
              <Button type="submit" variant="outline" data-testid="support-hand-back">{m.support_hand_back()}</Button>
            </form>
          {/if}
          {#if c.state !== 'closed'}
            <form method="post" action="?/close" use:enhance>
              <input type="hidden" name="conversationId" value={c.id} />
              <Button type="submit" variant="outline" data-testid="support-close">{m.support_close()}</Button>
            </form>
          {/if}
          <Button variant={infoOpen ? 'default' : 'outline'} size="icon" class="@5xl:hidden" aria-label={m.support_details()} aria-expanded={infoOpen} onclick={() => (infoOpen = !infoOpen)} data-testid="support-info-toggle">
            <Info class="size-4" aria-hidden="true" />
          </Button>
        </div>
      </header>

      {#if infoOpen}
        <div class="shrink-0 border-b border-border px-5 py-4 @5xl:hidden">{@render details(c)}</div>
      {/if}

      {#key c.id}
      <ol {@attach followNewest} class="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-4 sm:px-5" data-testid="support-messages">
        {#each opened.messages as msg (msg.id)}
          <li class="flex gap-3" data-author={msg.author}>
            {#if msg.author === 'bot'}
              <span class="flex size-8 shrink-0 items-center justify-center rounded-md bg-foreground/[0.06] text-foreground/70"><Bot class="size-4" aria-hidden="true" /></span>
            {:else}
              <UserAvatar name={msg.author === 'person' ? author(msg, opened.people) : who(c)} size="default" testid="support-message-avatar" />
            {/if}
            <div class="min-w-0 flex-1">
              <p class="flex items-center gap-2">
                <span class="type-label">{msg.author === 'visitor' ? who(c) : author(msg, opened.people)}</span>
                <span class="text-xs text-muted-foreground">{when(msg.at)}</span>
              </p>
              <p class="type-body whitespace-pre-wrap [overflow-wrap:anywhere]">{msg.text}</p>
              {#if msg.failedAt}
                <p class="mt-1 rounded-md bg-destructive/10 px-2 py-1 text-xs text-destructive" data-testid="support-message-failed">{m.support_message_failed()} {msg.failure}</p>
              {/if}
              {#if msg.sources.length}
                <p class="mt-1 text-xs text-muted-foreground">
                  {m.support_sources()}:
                  {#each msg.sources as s, i (s.ref)}{#if i > 0}, {/if}{#if s.url}<a class="underline underline-offset-2" href={s.url} rel="noopener noreferrer" target="_blank">{s.title}</a>{:else}{s.title}{/if}{/each}
                </p>
              {/if}
              {#if Object.keys(msg.answers).length}
                <details class="mt-1 text-xs text-muted-foreground">
                  <summary class="cursor-pointer">{m.support_jev_answers()}</summary>
                  <ul class="mt-1">
                    {#each Object.entries(msg.answers) as [kind, choice] (kind)}<li>{kind}: {choice}</li>{/each}
                  </ul>
                </details>
              {/if}
            </div>
          </li>
        {/each}
      </ol>
      {/key}

      <footer class="shrink-0 border-t border-border px-3 py-3 sm:px-5">
        {#if mine}
          <form method="post" action="?/reply" use:enhance class="flex items-end gap-2">
            <input type="hidden" name="conversationId" value={c.id} />
            <Textarea name="text" rows={2} required placeholder={m.support_reply_placeholder()} class="min-h-0 flex-1" data-testid="support-reply-text" />
            <Button type="submit" data-testid="support-reply-send">{m.support_send()}</Button>
          </form>
        {:else if c.state !== 'closed'}
          <p class="text-xs text-muted-foreground">{m.support_take_over_hint()}</p>
        {:else}
          <p class="text-xs text-muted-foreground">{m.support_state_closed()}</p>
        {/if}

        {#if c.email && c.state !== 'closed' && (c.state !== 'with_person' || mine || data.admin)}
          <details class="mt-3" data-testid="support-reply-by-email">
            <summary class="cursor-pointer text-sm font-medium">{m.support_reply_by_email()}</summary>
            {#if data.replyFrom}
              <p class="mt-1 text-xs text-muted-foreground">{m.support_reply_by_email_intro({ email: c.email })}</p>
              <form method="post" action="?/replyByEmail" use:enhance class="mt-2 space-y-2">
                <input type="hidden" name="conversationId" value={c.id} />
                <Textarea name="text" rows={4} required placeholder={m.support_reply_placeholder()} data-testid="support-email-text" />
                <Button type="submit" data-testid="support-email-send">{m.support_reply_by_email()}</Button>
              </form>
            {:else}
              <p class="mt-1 text-xs text-muted-foreground">{m.support_reply_by_email_no_sender()}</p>
            {/if}
          </details>
        {/if}
      </footer>
    {/if}
  </section>

  <!-- ── The chat's details (wide panes; narrower ones open them under the header) ── -->
  {#if opened && !data.view}
    <aside class="hidden min-h-0 w-[300px] shrink-0 flex-col border-l border-border @5xl:flex" aria-label={m.support_details()} data-testid="support-details">
      <header class="flex h-20 shrink-0 items-center border-b border-border px-5">
        <Heading level={2}>{m.support_details()}</Heading>
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4">{@render details(opened.conversation)}</div>
    </aside>
  {/if}
</div>

{#snippet details(c: ConversationView)}
  {@const k = kindOf(c)}
  <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm" data-testid="support-company-detail">
    <dt class="text-muted-foreground">{m.support_filter_channel()}</dt>
    <dd class="[overflow-wrap:anywhere]">{KIND[k]()}{k === 'website' ? ` · ${channelOf(c.siteId)?.name ?? ''}` : ''}</dd>
    {#if c.companyName}
      <dt class="text-muted-foreground">{m.support_detail_company()}</dt>
      <dd class="[overflow-wrap:anywhere]">{c.companyName}{c.plan ? ` · ${PLAN[c.plan]()}` : ''}</dd>
    {/if}
    {#if c.visitorIdentity?.name}
      <dt class="text-muted-foreground">{m.support_detail_person()}</dt>
      <dd class="[overflow-wrap:anywhere]">{c.visitorIdentity.name}</dd>
    {/if}
    {#if c.email}
      <dt class="text-muted-foreground">{m.support_detail_email()}</dt>
      <dd class="[overflow-wrap:anywhere]">{c.email}</dd>
    {/if}
    <dt class="text-muted-foreground">{m.support_filter_tier()}</dt>
    <dd>{TIER[c.tier]()}</dd>
    <dt class="text-muted-foreground">{m.support_filter_state()}</dt>
    <dd>{STATE[c.state]()}</dd>
    <dt class="text-muted-foreground">{m.support_detail_holder()}</dt>
    <dd class="[overflow-wrap:anywhere]">{c.holderId ? (opened?.people[c.holderId] ?? data.listed.people[c.holderId] ?? c.holderId) : m.support_nobody()}</dd>
    {#if c.mood}
      <dt class="text-muted-foreground">{m.support_filter_mood()}</dt>
      <dd>{MOOD[c.mood]()}</dd>
    {/if}
    {#if c.area}
      <dt class="text-muted-foreground">{m.support_filter_area()}</dt>
      <dd class="[overflow-wrap:anywhere]">{c.area}</dd>
    {/if}
    {#if c.language}
      <dt class="text-muted-foreground">{m.support_detail_language()}</dt>
      <dd>{c.language}</dd>
    {/if}
    <dt class="text-muted-foreground">{m.support_detail_started()}</dt>
    <dd>{when(c.startedAt)}</dd>
    {#if c.consentAt}
      <dt class="text-muted-foreground">{m.support_detail_consent()}</dt>
      <dd>{when(c.consentAt)}</dd>
    {/if}
  </dl>
{/snippet}
