<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right'
  import Folder from '@lucide/svelte/icons/folder'
  import { messageFns } from 'eigen-sdk/official'
  import { Button, Dialog, enhance, ErrorNotice, Item, uiLocale } from 'eigen-sdk/official/ui'
  import type { SubmitFunction } from '@sveltejs/kit'
  import { supportMessages } from '../messages'
  import type { DriveFoldersView } from '../page-server'

  /**
   * Browse Drive's folders and use one (support.drive_folders, one level per step). Opens at `start`'s
   * level, else at the top. Every step is a submit of the one form: `folderId` is the button's value.
   */
  let { open = $bindable(false), start, onChoose }: { open?: boolean; start: string | null; onChoose: (folder: { id: string; name: string }) => void } = $props()

  const m = messageFns(supportMessages, uiLocale)
  let level = $state<DriveFoldersView | null>(null)
  let busy = $state(false)
  let failure = $state<{ error: string; agent?: unknown } | null>(null)

  const step: SubmitFunction = () => {
    busy = true
    failure = null
    return async ({ result }) => {
      busy = false
      if (result.type === 'success') level = (result.data as { level: DriveFoldersView }).level
      else if (result.type === 'failure') failure = result.data as { error: string; agent?: unknown }
      else if (result.type === 'error') failure = { error: result.error.message }
    }
  }
  /** The first level loads when the form appears in the opened dialog. */
  const loadFirst = (form: HTMLFormElement) => {
    level = null
    form.querySelector<HTMLButtonElement>('[data-first]')?.click()
  }
  function use(f: { id: string; name: string }) {
    onChoose({ id: f.id, name: f.name })
    open = false
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg" data-testid="support-folder-dialog">
    <Dialog.Header>
      <Dialog.Title>{m.support_folder_title()}</Dialog.Title>
      <Dialog.Description>{m.support_folder_intro()}</Dialog.Description>
    </Dialog.Header>
    <form method="post" action="?/folders" use:enhance={step} {@attach loadFirst} class="space-y-3" aria-busy={busy}>
      <button type="submit" name="folderId" value={start ?? ''} data-first hidden aria-hidden="true" tabindex="-1"></button>
      <nav class="flex min-h-8 flex-wrap items-center gap-1" data-testid="support-folder-path">
        <Button type="submit" name="folderId" value="" variant="ghost">{m.support_folder_top()}</Button>
        {#each level?.path ?? [] as p (p.id)}
          <ChevronRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <Button type="submit" name="folderId" value={p.id} variant="ghost">{p.name}</Button>
        {/each}
      </nav>
      <div class="h-72 overflow-y-auto rounded-xl border border-border p-1">
        {#each level?.folders ?? [] as f (f.id)}
          <Item.Root size="sm">
            {#snippet child({ props })}
              <button {...props} type="submit" name="folderId" value={f.id} data-testid="support-folder-row">
                <Item.Media variant="icon"><Folder aria-hidden="true" /></Item.Media>
                <Item.Content><Item.Title>{f.name}</Item.Title></Item.Content>
                <Item.Actions><ChevronRight class="size-4 text-muted-foreground" aria-hidden="true" /></Item.Actions>
              </button>
            {/snippet}
          </Item.Root>
        {:else}
          {#if level}<p class="p-3 text-sm text-muted-foreground">{m.support_folder_empty()}</p>{/if}
        {/each}
      </div>
      {#if failure}<ErrorNotice class="text-xs" error={failure.error} agent={(failure.agent ?? null) as never} attempted={m.support_folder_title()} />{/if}
    </form>
    <Dialog.Footer class="items-center">
      <p class="mr-auto text-xs text-muted-foreground" data-testid="support-folder-count">{level?.folder ? m.support_folder_files({ count: String(level.folder.files) }) : m.support_folder_pick_one()}</p>
      <Button type="button" variant="outline" onclick={() => (open = false)}>{m.support_cancel()}</Button>
      {#if level?.folder}{@const f = level.folder}<Button type="button" disabled={busy} onclick={() => use(f)} data-testid="support-folder-use">{m.support_folder_use({ name: f.name })}</Button>{/if}
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
