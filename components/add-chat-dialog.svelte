<script lang="ts">
  import { messageFns } from 'eigen-sdk/official'
  import { Button, Dialog, enhance, ErrorNotice, Input, Label, NativeSelect, uiLocale } from 'eigen-sdk/official/ui'
  import type { SubmitFunction } from '@sveltejs/kit'
  import { supportMessages } from '../messages'
  import type { SiteView } from '../page-server'
  import InstallGuide from './install-guide.svelte'
  import { websiteOrigins } from './website-origins'

  /**
   * "Add a support chat" (support.site_create), then in the same dialog how to put it on the website.
   * `guide` names the site whose installation guide shows; null = the form.
   */
  let {
    open = $bindable(false),
    guide = $bindable(null),
    sites,
    hasKnowledge,
    onKnowledge,
  }: {
    open?: boolean
    guide?: string | null
    sites: SiteView[]
    hasKnowledge: boolean
    onKnowledge: () => void
  } = $props()

  const m = messageFns(supportMessages, uiLocale)
  const CLOUD_ISSUER = 'https://cloud.eigenenterprise.app'

  // The kind being added: a website, or the eigenEnterprise-customers channel (at most one, so only while there is none).
  let kind = $state<'website' | 'instances'>('website')
  const hasInstances = $derived(sites.some((s) => s.kind === 'instances'))
  let address = $state('')
  let busy = $state(false)
  let failure = $state<{ error: string; agent?: unknown } | null>(null)
  const origins = $derived(websiteOrigins(address))
  const shown = $derived(guide ? (sites.find((s) => s.id === guide) ?? null) : null)

  function reset() {
    kind = 'website'
    address = ''
    failure = null
  }

  const submit: SubmitFunction = () => {
    busy = true
    failure = null
    return async ({ result, update }) => {
      await update({ reset: false })
      busy = false
      if (result.type === 'failure') failure = result.data as { error: string; agent?: unknown }
      if (result.type !== 'success') return
      const id = (result.data as { siteId: string }).siteId
      const website = kind === 'website'
      reset()
      // A website goes on to its guide; the customers channel needs nothing installed.
      if (website) guide = id
      else open = false
    }
  }
</script>

<Dialog.Root bind:open onOpenChange={(o) => { if (!o) reset() }}>
  <Dialog.Content class="max-w-xl" data-testid="support-add-dialog">
    {#if shown}
      <Dialog.Header>
        <Dialog.Title>{m.support_guide_title({ name: shown.name })}</Dialog.Title>
        <Dialog.Description>{m.support_guide_intro()}</Dialog.Description>
      </Dialog.Header>
      <InstallGuide site={shown} line={shown.installLine ?? ''} {hasKnowledge} {onKnowledge} />
      <Dialog.Footer>
        <Button type="button" onclick={() => (open = false)} data-testid="support-guide-done">{m.support_guide_done()}</Button>
      </Dialog.Footer>
    {:else}
      <Dialog.Header>
        <Dialog.Title>{m.support_add_title()}</Dialog.Title>
        <Dialog.Description>{m.support_add_intro()}</Dialog.Description>
      </Dialog.Header>
      <form method="post" action="?/siteCreate" use:enhance={submit} class="space-y-4">
        {#if hasInstances}
          <input type="hidden" name="kind" value="website" />
        {:else}
          <div class="space-y-1">
            <Label for="new-kind">{m.support_site_kind()}</Label>
            <NativeSelect id="new-kind" name="kind" bind:value={kind} containerClass="w-full" data-testid="support-new-kind">
              <option value="website">{m.support_kind_website()}</option>
              <option value="instances">{m.support_kind_instances()}</option>
            </NativeSelect>
            <p class="text-xs text-muted-foreground">{kind === 'instances' ? m.support_kind_instances_help() : m.support_kind_website_help()}</p>
          </div>
        {/if}
        <div class="space-y-1">
          <Label for="new-name">{m.support_site_name()}</Label>
          <Input id="new-name" name="name" required maxlength={100} />
        </div>
        {#if kind === 'instances'}
          <div class="space-y-1">
            <Label for="new-issuer">{m.support_site_issuer()}</Label>
            <Input id="new-issuer" name="passIssuer" type="url" required value={CLOUD_ISSUER} />
            <p class="text-xs text-muted-foreground">{m.support_site_issuer_help()}</p>
          </div>
        {:else}
          <div class="space-y-1">
            <Label for="new-address">{m.support_add_address()}</Label>
            <Input id="new-address" bind:value={address} placeholder="https://example.com" required autocomplete="url" inputmode="url" data-testid="support-new-address" />
            <input type="hidden" name="origins" value={(origins ?? []).join('\n')} />
            <p class="min-h-8 text-xs text-muted-foreground [overflow-wrap:anywhere]" data-testid="support-new-origins">
              {origins ? m.support_add_opens_on({ origins: origins.join(', ') }) : m.support_add_address_help()}
            </p>
          </div>
        {/if}
        {#if failure}<ErrorNotice class="text-xs" error={failure.error} agent={(failure.agent ?? null) as never} attempted={m.support_attempted_site_create()} />{/if}
        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => { open = false; reset() }}>{m.support_cancel()}</Button>
          <Button type="submit" disabled={busy || (kind === 'website' && !origins)} data-testid="support-add-site">{m.support_add_next()}</Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
