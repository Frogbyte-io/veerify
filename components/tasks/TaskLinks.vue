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
          :disabled="removing.includes(link.id)"
          @click="remove(link)"
        >
          Remove
        </button>
      </li>
    </ul>
    <Skeleton v-else-if="loading" class="h-8 w-full" />
    <p v-else-if="error" class="text-sm text-destructive">
      {{ error }} <button type="button" class="underline" @click="load()">Retry</button>
    </p>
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
  /** `changed` after a link is added or removed (the Agent section's prompt lists them). */
  emits: ['changed'],
  data() {
    return { links: [], loading: true, error: null, request: 0, url: '', title: '', busy: false, removing: [] }
  },
  watch: {
    api() {
      this.links = []
      this.error = null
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
        if (request !== this.request) return
        this.links = response.data || []
        this.error = null
      } catch (err) {
        // Links already shown stay; with none shown, say the read failed rather than "No links."
        if (request === this.request) this.error = apiErrorMessage(err, 'Could not load links')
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
        this.$emit('changed')
        await this.load()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not add the link'))
      } finally {
        this.busy = false
      }
    },
    async remove(link) {
      if (this.removing.includes(link.id)) return
      this.removing.push(link.id)
      try {
        await $fetch(`${this.api}/links/${link.id}`, { method: 'DELETE' })
        // Gone now, even if the reload below fails (it keeps the links shown).
        this.links = this.links.filter((item) => item.id !== link.id)
        this.$emit('changed')
        await this.load()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not remove the link'))
      } finally {
        this.removing = this.removing.filter((id) => id !== link.id)
      }
    },
  },
}
</script>
