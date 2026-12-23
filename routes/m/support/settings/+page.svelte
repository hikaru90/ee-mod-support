<script lang="ts">
  import ArrowLeft from '@lucide/svelte/icons/arrow-left'
  import Folder from '@lucide/svelte/icons/folder'
  import { messageFns } from 'eigen-sdk/official'
  import { Button, Checkbox, CopyButton, docTitle, enhance, ErrorNotice, Input, Label, NativeSelect, PageFrame, PageHeader, resolve, Textarea, uiLocale, type PageProps, Heading } from 'eigen-sdk/official/ui'
  import AddChatDialog from '../../../../components/add-chat-dialog.svelte'
  import FolderPicker from '../../../../components/folder-picker.svelte'
  import { supportMessages } from '../../../../messages'
  import type { SiteView } from '../../../../page-server'
  import type { actions, load } from './+page.server'

  /**
   * Support settings: duty (default person, weekly slots, covering), rules, sites (a website's origins
   * and widget line, or the eigenEnterprise-customers channel's pass issuer; the look with a live
   * preview) and the knowledge allowlist. Every button is a support.* tool; admins change most of it,
   * every member can cover. No site has a secret.
   */
  let { data, form }: PageProps<typeof load, typeof actions> = $props()

  const m = messageFns(supportMessages, uiLocale)

  const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const
  const WEEKDAY = {
    1: () => m.support_weekday_1(),
    2: () => m.support_weekday_2(),
    3: () => m.support_weekday_3(),
    4: () => m.support_weekday_4(),
    5: () => m.support_weekday_5(),
    6: () => m.support_weekday_6(),
    7: () => m.support_weekday_7(),
  } as const
  const ATTEMPTED = {
    duty: () => m.support_attempted_duty(),
    override: () => m.support_attempted_override(),
    rules: () => m.support_attempted_rules(),
    siteCreate: () => m.support_attempted_site_create(),
    siteUpdate: () => m.support_attempted_site_update(),
    style: () => m.support_attempted_style(),
    knowledge: () => m.support_attempted_knowledge(),
  } as const

  const myZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const when = (iso: string) => new Date(iso).toLocaleString(uiLocale(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  const name = (id: string | null) => (id ? (data.duty.people[id] ?? data.who.people[id] ?? id) : m.support_duty_none())

  // The weekly slots being edited; saved as a whole with support.duty_set.
  type Row = { personId: string; weekday: number; start: string; end: string; timeZone: string }
  let rows = $state<Row[]>(data.duty.slots.map((s) => ({ personId: s.personId, weekday: s.weekday, start: s.start, end: s.end, timeZone: s.timeZone })))
  function addRow() {
    rows = [...rows, { personId: data.duty.members[0]?.id ?? '', weekday: 1, start: '09:00', end: '17:00', timeZone: myZone }]
  }
  function removeRow(i: number) {
    rows = rows.filter((_, j) => j !== i)
  }

  // The look being edited per site, for the live preview (saved with support.style_set).
  // Unsaved edits per site; a site without edits shows its saved style (so a new site needs no setup).
  type Style = SiteView['style']
  let previewSite = $state<string | null>(null)
  let edits = $state<Record<string, Style>>({})
  const styleFor = (s: SiteView): Style => edits[s.id] ?? s.style
  function edit(s: SiteView, patch: Partial<Style>) {
    edits[s.id] = { ...styleFor(s), ...patch }
    previewSite = s.id
  }
  const preview = $derived(data.sites.find((s) => s.id === (previewSite ?? data.sites[0]?.id)) ?? null)

  // The knowledge folder: the one picked in the dialog (saved with the form), else the saved one by its name.
  let choosing = $state(false)
  let picked = $state<{ folder: { id: string; name: string } | null } | null>(null)
  const savedFolder = $derived(data.knowledge.driveFolderId === null ? null : { id: data.knowledge.driveFolderId, name: (data.folder?.ok && data.folder.value.folder?.name) || data.knowledge.driveFolderId })
  const folder = $derived(picked ? picked.folder : savedFolder)

  // These forms show what is saved. The default empties a form after saving, so a saved folder looked gone
  // and the next Save would have cleared it.
  const keepValues = () => ({ update }: { update: (o: { reset: boolean }) => Promise<void> }) => update({ reset: false })

  const failure = $derived(form && 'error' in form ? form : null)
  const saved = $derived(form && 'ok' in form ? form.action : null)
  const hasKnowledge = $derived(data.knowledge.websitePages || data.knowledge.driveFolderId !== null || data.knowledge.wikiPages.length > 0)
  // "Add a support chat" and each website's installation guide share one dialog (components/add-chat-dialog.svelte).
  // The desk's button opens it with ?add.
  let adding = $state(data.add && data.admin && data.readiness.ready)
  let guide = $state<string | null>(null)
  function showGuide(siteId: string | null) {
    guide = siteId
    adding = true
  }
  function toKnowledge() {
    adding = false
    document.getElementById('support-knowledge')?.scrollIntoView({ behavior: 'smooth' })
  }
</script>

<svelte:head><title>{docTitle(m.support_settings_title())}</title></svelte:head>

{#snippet savedNote(action: string)}
  {#if saved === action}<p class="text-xs text-muted-foreground" role="status">{m.support_saved()}</p>{/if}
{/snippet}

<PageFrame testid="support-settings">
  <PageHeader title={m.support_settings_title()} part="support" description={m.support_settings_intro()}>
    {#snippet actions()}
      <Button href={resolve('/m/support')} variant="outline" data-testid="support-back">
        <ArrowLeft class="size-4" aria-hidden="true" />
        {m.support_settings_back()}
      </Button>
    {/snippet}
  </PageHeader>

  <div class="mt-6 max-w-3xl space-y-6">
    <!-- AI readiness (plan/phase-support-channels.md §9): Support runs only when the decision, chat and embedding models resolve. -->
    {#if !data.readiness.ready}
      <section class="space-y-2 rounded-2xl border border-destructive/40 bg-card p-5" role="alert" data-testid="support-ai-not-ready">
        <Heading level={2}>{m.support_ai_not_ready_title()}</Heading>
        <ul class="list-disc space-y-1 pl-5 text-sm">
          {#each data.readiness.problems as p (p.slot)}<li data-slot={p.slot}><span class="font-medium">{m.support_ai_slot({ slot: p.slot })}</span> {p.message}</li>{/each}
        </ul>
        <p class="text-sm text-muted-foreground">{m.support_ai_not_ready_fix()} <a class="underline underline-offset-2" href={resolve('/settings/llm')}>{m.support_ai_settings_link()}</a></p>
      </section>
    {:else}
      <p class="text-sm text-muted-foreground" data-testid="support-ai-ready">{m.support_ai_ready()}</p>
    {/if}

    {#if failure}
      <ErrorNotice class="text-xs" error={failure.error} agent={failure.agent ?? null} attempted={ATTEMPTED[failure.action as keyof typeof ATTEMPTED]()} />
    {/if}

    <!-- Websites + look -->
    <section class="space-y-4 rounded-2xl border border-border bg-card p-5" data-testid="support-sites">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <Heading level={2}>{m.support_sites_title()}</Heading>
        {#if data.admin}<Button type="button" disabled={!data.readiness.ready} onclick={() => showGuide(null)} data-testid="support-new-chat">{m.support_add_chat()}</Button>{/if}
      </div>
      {#each data.sites as s (s.id)}
        <article class="space-y-3 border-t border-border pt-4 first:border-t-0 first:pt-0" data-testid="support-site" data-kind={s.kind}>
          <p class="text-xs font-medium text-muted-foreground">{s.kind === 'instances' ? m.support_kind_instances() : m.support_kind_website()}</p>
          {#if s.kind === 'instances'}
            <p class="text-xs text-muted-foreground">{m.support_instances_explained({ issuer: s.passIssuer ?? '' })}</p>
          {:else}
            {#if data.readiness.ready}
              <p class="text-xs text-muted-foreground">{m.support_embed_line()}</p>
              <div class="flex items-center gap-2"><code class="text-xs [overflow-wrap:anywhere]">{s.installLine}</code><CopyButton value={s.installLine ?? ''} label={m.support_embed_line()} /></div>
              <Button type="button" variant="outline" onclick={() => showGuide(s.id)} data-testid="support-open-guide">{m.support_guide_button()}</Button>
            {:else}
              <p class="text-xs text-muted-foreground" data-testid="support-embed-hidden">{m.support_embed_hidden()}</p>
            {/if}
          {/if}
          {#if data.admin}
            <form method="post" action="?/siteUpdate" use:enhance={keepValues} class="space-y-2">
              <input type="hidden" name="siteId" value={s.id} />
              <div class="space-y-1"><Label for={`name-${s.id}`}>{m.support_site_name()}</Label><Input id={`name-${s.id}`} name="name" value={s.name} /></div>
              {#if s.kind === 'instances'}
                <div class="space-y-1">
                  <Label for={`issuer-${s.id}`}>{m.support_site_issuer()}</Label>
                  <Input id={`issuer-${s.id}`} name="passIssuer" type="url" value={s.passIssuer ?? ''} required />
                  <p class="text-xs text-muted-foreground">{m.support_site_issuer_help()}</p>
                </div>
              {:else}
                <div class="space-y-1">
                  <Label for={`origins-${s.id}`}>{m.support_site_origins()}</Label>
                  <Textarea id={`origins-${s.id}`} name="origins" rows={2} value={s.allowedOrigins.join('\n')} />
                  <p class="text-xs text-muted-foreground">{m.support_site_origins_help()}</p>
                </div>
              {/if}
              <Button type="submit">{m.support_save()}</Button>
            </form>

            <form method="post" action="?/style" use:enhance={keepValues} class="grid gap-3 border-t border-border pt-3 sm:grid-cols-2" onfocusin={() => (previewSite = s.id)}>
              <Heading level={3} class="sm:col-span-2">{m.support_style_title()}</Heading>
              <input type="hidden" name="siteId" value={s.id} />
              <div class="space-y-1">
                <Label for={`accent-${s.id}`}>{m.support_style_accent()}</Label>
                <div class="flex items-center gap-2">
                  <input id={`accent-${s.id}`} type="color" name="accentColor" value={styleFor(s).accentColor ?? '#444444'} oninput={(e) => edit(s, { accentColor: e.currentTarget.value })} />
                  <Checkbox id={`brand-accent-${s.id}`} name="brandAccent" checked={styleFor(s).accentColor === null} onCheckedChange={(on) => edit(s, { accentColor: on ? null : '#444444' })} />
                  <Label for={`brand-accent-${s.id}`}>{m.support_style_brand_default()}</Label>
                </div>
              </div>
              <div class="space-y-1"><Label for={`radius-${s.id}`}>{m.support_style_radius()}</Label><Input id={`radius-${s.id}`} name="radius" type="number" min="0" max="32" value={styleFor(s).radius} oninput={(e) => edit(s, { radius: Number(e.currentTarget.value) })} /></div>
              <div class="space-y-1">
                <Label for={`position-${s.id}`}>{m.support_style_position()}</Label>
                <NativeSelect id={`position-${s.id}`} name="position" value={styleFor(s).position} onchange={(e) => edit(s, { position: e.currentTarget.value as Style['position'] })} containerClass="w-full">
                  <option value="bottom-right">{m.support_pos_bottom_right()}</option>
                  <option value="bottom-left">{m.support_pos_bottom_left()}</option>
                </NativeSelect>
              </div>
              <div class="space-y-1">
                <Label for={`icon-${s.id}`}>{m.support_style_icon()}</Label>
                <NativeSelect id={`icon-${s.id}`} name="launcherIcon" value={styleFor(s).launcherIcon} onchange={(e) => edit(s, { launcherIcon: e.currentTarget.value as Style['launcherIcon'] })} containerClass="w-full">
                  <option value="chat">{m.support_icon_chat()}</option>
                  <option value="help">{m.support_icon_help()}</option>
                  <option value="sparkle">{m.support_icon_sparkle()}</option>
                </NativeSelect>
              </div>
              <div class="space-y-1"><Label for={`bot-${s.id}`}>{m.support_style_bot_name()}</Label><Input id={`bot-${s.id}`} name="botName" value={styleFor(s).botName} oninput={(e) => edit(s, { botName: e.currentTarget.value })} /></div>
              <div class="space-y-1"><Label for={`greeting-${s.id}`}>{m.support_style_greeting()}</Label><Input id={`greeting-${s.id}`} name="greeting" value={styleFor(s).greeting} oninput={(e) => edit(s, { greeting: e.currentTarget.value })} /></div>
              <div class="space-y-1 sm:col-span-2">
                <Label for={`questions-${s.id}`}>{m.support_style_questions()}</Label>
                <Textarea id={`questions-${s.id}`} name="suggestedQuestions" rows={3} value={styleFor(s).suggestedQuestions.join('\n')}
                  oninput={(e) => edit(s, { suggestedQuestions: e.currentTarget.value.split('\n').map((l) => l.trim()).filter(Boolean) })} />
              </div>
              <div class="sm:col-span-2"><Button type="submit">{m.support_save()}</Button>{@render savedNote('style')}</div>
            </form>
          {:else}
            <p class="text-sm">{s.name}: {s.kind === 'instances' ? s.passIssuer : s.allowedOrigins.join(', ')}</p>
          {/if}
        </article>
      {:else}
        <p class="text-sm text-muted-foreground">{m.support_sites_none()}</p>
      {/each}

      {#if preview}
        {@const st = styleFor(preview)}
        <div class="space-y-1 border-t border-border pt-4">
          <p class="text-xs text-muted-foreground">{m.support_preview()}</p>
          <div class="relative h-64 overflow-hidden rounded-xl border border-border bg-muted/40" data-testid="support-preview">
            <div
              class="absolute bottom-16 w-60 border border-border bg-background p-3 text-sm shadow-sm {st.position === 'bottom-left' ? 'left-3' : 'right-3'}"
              style:border-radius={`${st.radius}px`}
            >
              <p class="text-xs font-medium">{st.botName}</p>
              <p class="mt-1">{st.greeting}</p>
              <ul class="mt-2 space-y-1">
                {#each st.suggestedQuestions as q (q)}<li class="rounded border border-border px-2 py-1 text-xs">{q}</li>{/each}
              </ul>
            </div>
            <div
              class="absolute bottom-3 size-11 rounded-full {st.position === 'bottom-left' ? 'left-3' : 'right-3'} {st.accentColor ? '' : 'bg-primary'}"
              style:background-color={st.accentColor ?? undefined}
              aria-hidden="true"
            ></div>
          </div>
        </div>
      {/if}
    </section>

    <!-- Duty -->
    <section class="space-y-4 rounded-2xl border border-border bg-card p-5" data-testid="support-duty">
      <Heading level={2}>{m.support_duty_title()}</Heading>
      <p class="text-sm text-muted-foreground">{m.support_duty_intro()}</p>
      <p class="text-sm" data-testid="support-on-duty">
        {#if data.who.onDuty}
          {m.support_duty_on_now({ name: name(data.who.onDuty.personId), until: when(data.who.onDuty.until) })}
        {:else if data.who.nextAt}
          {m.support_duty_nobody_next({ when: when(data.who.nextAt) })}
        {:else}
          {m.support_duty_nobody()}
        {/if}
      </p>

      {#if data.admin}
        <form method="post" action="?/duty" use:enhance={keepValues} class="space-y-3">
          <div class="space-y-1">
            <Label for="defaultPersonId">{m.support_duty_default()}</Label>
            <NativeSelect id="defaultPersonId" name="defaultPersonId" containerClass="w-full">
              <option value="" selected={data.duty.defaultPersonId === null}>{m.support_duty_none()}</option>
              {#each data.duty.members as p (p.id)}<option value={p.id} selected={data.duty.defaultPersonId === p.id}>{p.name}</option>{/each}
            </NativeSelect>
          </div>
          <Heading level={3}>{m.support_duty_slots()}</Heading>
          <input type="hidden" name="slots" value={rows.length} />
          <ul class="space-y-2">
            {#each rows as row, i (i)}
              <li class="flex flex-wrap items-end gap-2">
                <NativeSelect aria-label={m.support_duty_person()} name={`slot-${i}-person`} bind:value={row.personId}>
                  {#each data.duty.members as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
                </NativeSelect>
                <NativeSelect aria-label={m.support_duty_weekday()} name={`slot-${i}-weekday`} bind:value={row.weekday}>
                  {#each WEEKDAYS as d (d)}<option value={d}>{WEEKDAY[d]()}</option>{/each}
                </NativeSelect>
                <Input aria-label={m.support_duty_start()} class="w-24" name={`slot-${i}-start`} bind:value={row.start} />
                <Input aria-label={m.support_duty_end()} class="w-24" name={`slot-${i}-end`} bind:value={row.end} />
                <Input aria-label={m.support_duty_tz()} class="w-44" name={`slot-${i}-tz`} bind:value={row.timeZone} />
                <Button type="button" variant="ghost" onclick={() => removeRow(i)}>{m.support_duty_remove()}</Button>
              </li>
            {/each}
          </ul>
          <div class="flex gap-2">
            <Button type="button" variant="outline" onclick={addRow} data-testid="support-add-slot">{m.support_duty_add_slot()}</Button>
            <Button type="submit" data-testid="support-save-duty">{m.support_save()}</Button>
          </div>
          {@render savedNote('duty')}
        </form>
      {:else}
        <ul class="text-sm">
          {#each data.duty.slots as s (s.id)}<li>{WEEKDAY[s.weekday as 1]()} {s.start}–{s.end} ({s.timeZone}): {name(s.personId)}</li>{/each}
        </ul>
      {/if}

      <div class="space-y-2 border-t border-border pt-4">
        <Heading level={3}>{m.support_overrides_title()}</Heading>
        <ul class="space-y-1 text-sm">
          {#each data.duty.overrides as o (o.id)}
            <li class="flex items-center justify-between gap-2">
              <span>{m.support_override_line({ name: name(o.personId), from: o.from, to: o.to })}</span>
              {#if data.admin || o.personId === data.me}
                <form method="post" action="?/overrideRemove" use:enhance>
                  <input type="hidden" name="id" value={o.id} />
                  <Button type="submit" variant="ghost">{m.support_duty_remove()}</Button>
                </form>
              {/if}
            </li>
          {/each}
        </ul>
        <form method="post" action="?/overrideAdd" use:enhance class="flex flex-wrap items-end gap-2">
          {#if data.admin}
            <NativeSelect aria-label={m.support_override_cover()} name="personId">
              {#each data.duty.members as p (p.id)}<option value={p.id} selected={p.id === data.me}>{p.name}</option>{/each}
            </NativeSelect>
          {/if}
          <div class="space-y-1"><Label for="from">{m.support_override_from()}</Label><Input id="from" type="date" name="from" required /></div>
          <div class="space-y-1"><Label for="to">{m.support_override_to()}</Label><Input id="to" type="date" name="to" required /></div>
          <input type="hidden" name="timeZone" value={myZone} />
          <Button type="submit" variant="outline" data-testid="support-cover">{m.support_override_add()}</Button>
        </form>
      </div>
    </section>

    <!-- Rules -->
    <section class="space-y-4 rounded-2xl border border-border bg-card p-5" data-testid="support-rules">
      <Heading level={2}>{m.support_rules_title()}</Heading>
      <p class="text-sm text-muted-foreground">{m.support_rules_tiers_note()}</p>
      <form method="post" action="?/rules" use:enhance={keepValues} class="grid gap-3 sm:grid-cols-2">
        <div class="space-y-1 sm:col-span-2">
          <Label for="areas">{m.support_rules_areas()}</Label>
          <Textarea id="areas" name="areas" rows={4} value={data.rules.areas.join('\n')} disabled={!data.admin} />
          <p class="text-xs text-muted-foreground">{m.support_rules_areas_help()}</p>
        </div>
        <div class="space-y-1"><Label for="costCapCents">{m.support_rules_cost_cap()}</Label><Input id="costCapCents" name="costCapCents" type="number" min="0" value={data.rules.costCapCents} disabled={!data.admin} /></div>
        <div class="space-y-1"><Label for="retentionMonths">{m.support_rules_retention()}</Label><Input id="retentionMonths" name="retentionMonths" type="number" min="1" value={data.rules.retentionMonths} disabled={!data.admin} /></div>
        <div class="space-y-1"><Label for="pickupMinutes">{m.support_rules_pickup()}</Label><Input id="pickupMinutes" name="pickupMinutes" type="number" min="1" value={data.rules.pickupMinutes} disabled={!data.admin} /></div>
        <div class="space-y-1 sm:col-span-2" data-testid="support-booking-page">
          <Label for="bookingPageId">{m.support_rules_booking()}</Label>
          {#if data.bookingPages?.ok}
            <NativeSelect id="bookingPageId" name="bookingPageId" containerClass="w-full">
              <option value="" selected={data.rules.bookingPageId === null}>{m.support_rules_booking_none()}</option>
              {#each data.bookingPages.value.pages as p (p.id)}
                <option value={p.id} selected={data.rules.bookingPageId === p.id}>{p.title}{p.active ? '' : ` ${m.support_rules_booking_off()}`}</option>
              {/each}
            </NativeSelect>
            <p class="text-xs text-muted-foreground">{m.support_rules_booking_help()}</p>
          {:else if data.bookingPages}
            <input type="hidden" name="bookingPageId" value={data.rules.bookingPageId ?? ''} />
            <ErrorNotice class="text-xs" error={data.bookingPages.error.error} agent={data.bookingPages.error.agent} attempted={m.support_rules_booking()} />
          {:else}
            <p class="text-sm">{data.rules.bookingPageId ?? m.support_rules_booking_none()}</p>
          {/if}
        </div>
        <div class="space-y-1 sm:col-span-2" data-testid="support-reply-from">
          <Label for="replyFrom">{m.support_rules_reply_from()}</Label>
          {#if data.senders?.ok}
            <NativeSelect id="replyFrom" name="replyFrom" containerClass="w-full">
              <option value="" selected={data.rules.replyFrom === null}>{m.support_rules_reply_from_none()}</option>
              {#each data.senders.value.senders as x (x.address)}
                <option value={x.address} selected={data.rules.replyFrom === x.address}>{x.displayName ? `${x.displayName} <${x.address}>` : x.address}</option>
              {/each}
            </NativeSelect>
            <p class="text-xs text-muted-foreground">{m.support_rules_reply_from_help()}</p>
          {:else if data.senders}
            <input type="hidden" name="replyFrom" value={data.rules.replyFrom ?? ''} />
            <ErrorNotice class="text-xs" error={data.senders.error.error} agent={data.senders.error.agent} attempted={m.support_rules_reply_from()} />
          {:else}
            <p class="text-sm">{data.rules.replyFrom ?? m.support_rules_reply_from_none()}</p>
          {/if}
        </div>
        <div class="space-y-1 sm:col-span-2"><Label for="docsUrl">{m.support_rules_docs()}</Label><Input id="docsUrl" name="docsUrl" type="url" value={data.rules.docsUrl ?? ''} disabled={!data.admin} /></div>
        {#if data.admin}<div class="sm:col-span-2"><Button type="submit" data-testid="support-save-rules">{m.support_save()}</Button>{@render savedNote('rules')}</div>{/if}
      </form>
    </section>

    <!-- Knowledge -->
    <section class="space-y-4 rounded-2xl border border-border bg-card p-5" id="support-knowledge" data-testid="support-knowledge">
      <Heading level={2}>{m.support_knowledge_title()}</Heading>
      <p class="text-sm text-muted-foreground">{m.support_knowledge_intro()}</p>
      <form method="post" action="?/knowledge" use:enhance={keepValues} class="space-y-3">
        <div class="flex items-center gap-2">
          <Checkbox id="websitePages" name="websitePages" checked={data.knowledge.websitePages} disabled={!data.admin} />
          <Label for="websitePages">{m.support_knowledge_website()}</Label>
        </div>
        <div class="space-y-1"><Label>{m.support_knowledge_drive()}</Label>
          <input type="hidden" name="driveFolderId" value={folder?.id ?? ''} />
          <div class="flex min-h-8 flex-wrap items-center gap-2" data-testid="support-folder">
            <span class={['flex min-w-0 items-center gap-2 text-sm', !folder && 'text-muted-foreground']}>
              <Folder class="size-4 shrink-0" aria-hidden="true" />
              <span class="[overflow-wrap:anywhere]" data-testid="support-folder-name">{folder ? folder.name : m.support_folder_none()}</span>
            </span>
            {#if data.admin}
              <Button type="button" variant="outline" onclick={() => (choosing = true)} data-testid="support-folder-choose">{folder ? m.support_folder_change() : m.support_folder_choose()}</Button>
              {#if folder}<Button type="button" variant="ghost" onclick={() => (picked = { folder: null })} data-testid="support-folder-remove">{m.support_folder_remove()}</Button>{/if}
            {/if}
            {#if (folder?.id ?? null) !== data.knowledge.driveFolderId}<span class="text-xs text-muted-foreground" role="status">{m.support_folder_unsaved()}</span>{/if}
          </div>
          {#if data.folder && !data.folder.ok && !picked}<ErrorNotice class="text-xs" error={data.folder.error.error} agent={data.folder.error.agent} attempted={m.support_folder_title()} />{/if}
        </div>
        <div class="space-y-1">
          <Label for="wikiPages">{m.support_knowledge_wiki()}</Label>
          <Textarea id="wikiPages" name="wikiPages" rows={3} value={data.knowledge.wikiPages.join('\n')} disabled={!data.admin} />
          <p class="text-xs text-muted-foreground">{m.support_knowledge_wiki_help()}</p>
        </div>
        {#if data.admin}<Button type="submit">{m.support_save()}</Button>{@render savedNote('knowledge')}{/if}
      </form>
    </section>
  </div>
</PageFrame>

{#if data.admin}
  <FolderPicker bind:open={choosing} start={folder?.id ?? null} onChoose={(f) => (picked = { folder: f })} />
  <AddChatDialog bind:open={adding} bind:guide sites={data.sites} {hasKnowledge} onKnowledge={toKnowledge} />
{/if}
