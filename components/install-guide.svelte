<script lang="ts">
  import { messageFns } from 'eigen-sdk/official'
  import { Button, CopyButton, Label, NativeSelect, resolve, uiLocale } from 'eigen-sdk/official/ui'
  import { supportMessages } from '../messages'
  import type { SiteView } from '../page-server'

  /**
   * How a company puts the chat on its website: copy the line, paste it (per website system), look, and
   * what the AI answers from. Shown right after a website is added and again from its "Installation guide".
   */
  let { site, line, hasKnowledge, onKnowledge }: { site: SiteView; line: string; hasKnowledge: boolean; onKnowledge: () => void } = $props()

  const m = messageFns(supportMessages, uiLocale)

  const PLACES = ['html', 'wordpress', 'shopify', 'wix', 'webflow', 'developer'] as const
  type Place = (typeof PLACES)[number]
  const PLACE: Record<Place, { name: () => string; how: () => string }> = {
    html: { name: () => m.support_guide_html(), how: () => m.support_guide_html_how() },
    wordpress: { name: () => 'WordPress', how: () => m.support_guide_wordpress_how() },
    shopify: { name: () => 'Shopify', how: () => m.support_guide_shopify_how() },
    wix: { name: () => 'Wix', how: () => m.support_guide_wix_how() },
    webflow: { name: () => 'Webflow', how: () => m.support_guide_webflow_how() },
    developer: { name: () => m.support_guide_developer(), how: () => m.support_guide_developer_how() },
  }
  let place = $state<Place>('html')
  const forDeveloper = $derived(m.support_guide_developer_message({ line, origins: site.allowedOrigins.join(', ') }))
</script>

{#snippet step(n: number, title: string)}
  <span class="flex size-6 shrink-0 items-center justify-center rounded-full bg-foreground/[0.06] text-xs font-medium" aria-hidden="true">{n}</span>
  <p class="text-sm font-medium">{title}</p>
{/snippet}

<ol class="min-w-0 space-y-5" data-testid="support-guide">
  <li class="space-y-2">
    <div class="flex items-center gap-2">{@render step(1, m.support_guide_copy())}</div>
    <div class="ml-8 flex items-center gap-2 rounded-xl border border-border bg-muted/40 p-3">
      <code class="min-w-0 flex-1 text-xs [overflow-wrap:anywhere]" data-testid="support-guide-line">{line}</code>
      <CopyButton value={line} label={m.support_guide_copy_line()} testid="support-guide-copy" />
    </div>
  </li>

  <li class="space-y-2">
    <div class="flex items-center gap-2">{@render step(2, m.support_guide_paste())}</div>
    <div class="ml-8 space-y-2">
      <Label for={`guide-place-${site.id}`}>{m.support_guide_place()}</Label>
      <NativeSelect id={`guide-place-${site.id}`} bind:value={place} containerClass="w-full" data-testid="support-guide-place">
        {#each PLACES as p (p)}<option value={p}>{PLACE[p].name()}</option>{/each}
      </NativeSelect>
      <p class="text-sm text-muted-foreground" data-testid="support-guide-how">{PLACE[place].how()}</p>
      {#if place === 'developer'}
        <div class="flex items-center gap-2 rounded-xl border border-border bg-muted/40 p-3">
          <p class="min-w-0 flex-1 whitespace-pre-line text-xs [overflow-wrap:anywhere]">{forDeveloper}</p>
          <CopyButton value={forDeveloper} label={m.support_guide_copy_message()} />
        </div>
      {/if}
    </div>
  </li>

  <li class="space-y-2">
    <div class="flex items-center gap-2">{@render step(3, m.support_guide_check())}</div>
    <div class="ml-8 space-y-2 text-sm text-muted-foreground">
      <p>{m.support_guide_check_how()}</p>
      <ul class="space-y-1">
        {#each site.allowedOrigins as o (o)}
          <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the company's own website -->
          <li><a class="text-foreground underline underline-offset-2 [overflow-wrap:anywhere]" href={o} target="_blank" rel="noopener noreferrer">{o}</a></li>
        {/each}
      </ul>
      <p>{m.support_guide_check_missing()}</p>
    </div>
  </li>

  <li class="space-y-2">
    <div class="flex items-center gap-2">{@render step(4, m.support_guide_knowledge())}</div>
    <div class="ml-8 space-y-2">
      <p class="text-sm text-muted-foreground">{hasKnowledge ? m.support_guide_knowledge_set() : m.support_guide_knowledge_none()}</p>
      <div class="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" onclick={onKnowledge} data-testid="support-guide-knowledge">{m.support_guide_knowledge_open()}</Button>
        <Button href={resolve('/m/support')} variant="outline">{m.support_guide_desk()}</Button>
      </div>
    </div>
  </li>
</ol>
