<template>
  <section class="space-y-2" data-testid="task-links">
    <h2 class="text-sm font-semibold">Links</h2>
    <ul v-if="links.length" class="space-y-1 text-sm">
      <li v-for="link in links" :key="link.id" class="flex items-center gap-2" :data-testid="`task-link-${link.id}`">
        <Icon name="lucide:link" class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <a :href="link.url" target="_blank" rel="noopener noreferrer" class="truncate hover:underline">
          {{ link.title || link.url }}
        </a>
        <button
          type="button"
          class="ml-auto text-xs text-muted-foreground hover:text-destructive"
          :aria-label="`Remove ${link.title || link.url}`"
          :data-testid="`task-link-remove-${link.id}`"
          @click="remove(link)"
        >
          Remove
        </button>
      </li>
    </ul>
    <Skeleton v-else-if="loading" class="h-8 w-full" />
    <p v-else class="text-sm text-muted-foreground">No links.</p>
    <form class="flex flex-wrap gap-2" @submit.prevent="add">
      <Input
        v-model="url"
        class="min-w-0 flex-[2]"
        placeholder="https://…"
        aria-label="Link URL"
        data-testid="task-link-url"
      />
      <Input v-model="title" class="min-w-0 flex-1" placeholder="Title (optional)" aria-label="Link title" />
      <Button type="submit" variant="outline" :disabled="busy || !url.trim()" data-testid="task-link-add">Add</Button>
    </form>
  </section>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'

/** External links on a task (a PR, a document, …). `api` is the task's API path. */
export default {
  name: 'TaskLinks',
  props: { api: { type: String, required: true } },
  data() {
    return { links: [], loading: true, request: 0, url: '', title: '', busy: false }
  },
  watch: {
    api() {
      this.links = []
      this.loading = true
      this.load()
    },
  },
  mounted() {
    this.load()
  },
  methods: {
    async load() {
      const request = ++this.request
      try {
        const response = await $fetch(`${this.api}/links`)
        if (request === this.request) this.links = response.data || []
      } catch {
        // Keep what is shown; the next change tries again.
      } finally {
        if (request === this.request) this.loading = false
      }
    },
    async add() {
      this.busy = true
      try {
        await $fetch(`${this.api}/links`, {
          method: 'POST',
          body: { url: this.url.trim(), ...(this.title.trim() ? { title: this.title.trim() } : {}) },
        })
        this.url = ''
        this.title = ''
        await this.load()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not add the link'))
      } finally {
        this.busy = false
      }
    },
    async remove(link) {
      try {
        await $fetch(`${this.api}/links/${link.id}`, { method: 'DELETE' })
        await this.load()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not remove the link'))
      }
    },
  },
}
</script>
