<template>
  <section class="space-y-3" data-testid="task-comments">
    <h2 class="text-sm font-semibold">Comments</h2>

    <div v-if="loading" class="space-y-2">
      <Skeleton v-for="n in 2" :key="n" class="h-16 w-full" />
    </div>
    <p v-else-if="!comments.length && !error" class="text-sm text-muted-foreground">No comments yet.</p>
    <!-- A failed refresh keeps the comments (and an open edit) shown, with Retry above them. -->
    <p v-if="!loading && error" class="text-sm text-destructive">
      {{ error }} <button type="button" class="underline" @click="load()">Retry</button>
    </p>

    <article
      v-for="comment in loading ? [] : comments"
      :key="comment.id"
      :class="['space-y-2 rounded-lg border p-3', comment.kind === 'recap' ? 'border-l-4 border-l-chart-2' : '']"
      :data-testid="`task-comment-${comment.id}`"
      :data-kind="comment.kind || 'comment'"
    >
      <header class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <!-- Stage 12J: a meeting's recap on an epic. -->
        <span v-if="comment.kind === 'recap'" class="inline-flex items-center gap-1 font-medium text-foreground">
          <Icon name="lucide:users" class="h-3.5 w-3.5" />Meeting recap
        </span>
        <span v-else class="font-medium text-foreground">{{ authorName(comment) }}</span>
        <span>{{ formatDate(comment.createdAt) }}</span>
        <span v-if="isEdited(comment)">(edited)</span>
        <Badge v-if="comment.internal" variant="secondary" data-testid="task-comment-internal-badge">Internal</Badge>
        <Badge
          v-if="personalOwnerId && comment.author?.id !== personalOwnerId"
          variant="outline"
          data-testid="task-comment-earlier-badge"
          >From before it was personal</Badge
        >
        <span class="ml-auto flex gap-2">
          <button
            v-if="isOwn(comment) && comment.kind !== 'recap'"
            type="button"
            class="hover:text-foreground"
            @click="startEdit(comment)"
          >
            Edit
          </button>
          <button
            v-if="(isOwn(comment) && comment.kind !== 'recap') || canManage"
            type="button"
            class="hover:text-destructive"
            :data-testid="`task-comment-delete-${comment.id}`"
            :disabled="deleting.includes(comment.id)"
            @click="remove(comment)"
          >
            Delete
          </button>
        </span>
      </header>
      <div v-if="editing?.id === comment.id" class="space-y-2">
        <TaskMentionTextarea
          v-model="editing.body"
          :members="members"
          aria-label="Edit comment"
          :mention-note="mentionNote"
          testid="task-comment-edit-input"
        />
        <div class="flex items-center gap-3">
          <label v-if="!personalOwnerId && internalToggle" class="flex items-center gap-2 text-xs">
            <Switch v-model="editing.internal" />
            Internal
          </label>
          <Button
            size="sm"
            :disabled="saving || !editing.body.trim()"
            data-testid="task-comment-save"
            @click="saveEdit"
          >
            {{ confirmInternal ? 'Make internal' : 'Save' }}
          </Button>
          <Button size="sm" variant="ghost" @click="editing = null">Cancel</Button>
        </div>
        <p v-if="confirmInternal" class="text-xs text-destructive" data-testid="task-comment-internal-warning">
          <template v-if="githubOneWay">
            This comment is on {{ githubIssue }}. The repository syncs one-way, so its copy there stays visible on
            GitHub.
          </template>
          <template v-else>This comment is on {{ githubIssue }}. Making it internal deletes it there.</template>
        </p>
      </div>
      <TaskMentionText v-else :text="comment.body" :members="members" />
    </article>

    <!-- `composerTo` pins the composer elsewhere (the detail panel's footer), outside the scrolling comments. -->
    <Teleport defer :to="composerTo || 'body'" :disabled="!composerTo">
      <form class="space-y-2" data-testid="task-comment-form" @submit.prevent="submit">
        <TaskMentionTextarea
          v-model="form.draft"
          :members="members"
          :disabled="form.posting"
          :mention-note="mentionNote"
          :placeholder="personalOwnerId ? 'Write a note.' : 'Write a comment. Type @ to mention someone.'"
          :picker-above="Boolean(composerTo)"
          :textarea-class="composerTo ? 'min-h-[2.5rem] max-h-40' : ''"
          testid="task-comment-input"
        />
        <div class="flex items-center justify-between gap-3">
          <span v-if="personalOwnerId || !internalToggle" />
          <label v-else class="flex items-center gap-2 text-xs text-muted-foreground">
            <Switch v-model="form.internal" :disabled="form.posting" data-testid="task-comment-internal" />
            Internal (never leaves Veerify)
          </label>
          <Button
            type="submit"
            size="sm"
            :disabled="form.posting || !form.draft.trim()"
            data-testid="task-comment-submit"
          >
            Comment
          </Button>
        </div>
      </form>
    </Teleport>
  </section>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'

/** A task's comment thread with the Internal toggle and mentions. `api` is the task's API path. */
export default {
  name: 'TaskComments',
  props: {
    api: { type: String, required: true },
    members: { type: Array, default: () => [] },
    canManage: { type: Boolean, default: false },
    /** Set on a personal task: the owner. Other people's comments (from its project days) are marked. */
    personalOwnerId: { type: String, default: '' },
    mentionNote: { type: String, default: '' },
    /** The linked GitHub issue (`acme/web#12`) whose comments mirror the public ones (07B), or empty. */
    githubIssue: { type: String, default: '' },
    /** The issue's repository syncs GitHub → Veerify only (07C): nothing is deleted there. */
    githubOneWay: { type: Boolean, default: false },
    /** A selector to render the new-comment form into (pinned below the thread), or empty to keep it below. */
    composerTo: { type: String, default: '' },
    /** Stage 12J: epics have no Internal switch (they never leave Veerify); comments are sent without it. */
    internalToggle: { type: Boolean, default: true },
    /** Changes when the host hears about a change elsewhere: the thread reads again (new comments, recaps). */
    reloadToken: { type: Number, default: 0 },
    /**
     * The new comment being written (`{ draft, internal, posting }`), kept by a host that unmounts the thread while the
     * task stays (the pane's Choose fields… and compact width), so an unsent comment survives. Absent: kept here.
     */
    composer: { type: Object, default: null },
  },
  data() {
    return {
      comments: [],
      loading: true,
      error: null,
      request: 0,
      currentUserId: '',
      ownComposer: { draft: '', internal: false, posting: false },
      editing: null,
      // A public comment of a task with a GitHub issue is being made internal: the next Save confirms it.
      confirmInternal: false,
      saving: false,
      deleting: [],
    }
  },
  computed: {
    form() {
      return this.composer || this.ownComposer
    },
  },
  watch: {
    reloadToken() {
      this.load()
    },
    'editing.internal'(value) {
      if (!value) this.confirmInternal = false
    },
    api() {
      this.comments = []
      this.error = null
      this.loading = true
      this.editing = null
      this.load()
    },
  },
  async mounted() {
    $fetch('/api/auth/session')
      .then((session) => (this.currentUserId = session?.data?.user?.id || ''))
      .catch(() => {})
    await this.load()
  },
  methods: {
    /** Reads the thread; a newer read never shows an older answer. A failed read offers Retry. */
    async load() {
      const request = ++this.request
      try {
        const response = await $fetch(`${this.api}/comments`)
        if (request !== this.request) return
        this.comments = response.data || []
        this.error = null
        if (this.editing && !this.comments.some((comment) => comment.id === this.editing.id)) this.editing = null
      } catch (err) {
        if (request === this.request) this.error = apiErrorMessage(err, 'Could not load comments')
      } finally {
        if (request === this.request) this.loading = false
      }
    },
    isEdited(comment) {
      // Created and updated times of a new comment can differ by a millisecond.
      return new Date(comment.updatedAt).getTime() - new Date(comment.createdAt).getTime() > 1000
    },
    isOwn(comment) {
      return Boolean(this.currentUserId) && comment.author?.id === this.currentUserId
    },
    authorName(comment) {
      return comment.author?.name || comment.githubAuthor?.login || 'Someone'
    },
    formatDate(value) {
      return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    },
    async submit() {
      // The same composer throughout, also when the thread is unmounted before the answer.
      const form = this.form
      if (form.posting || !form.draft.trim()) return
      form.posting = true
      const sent = this.internalToggle ? { body: form.draft, internal: form.internal } : { body: form.draft }
      try {
        await $fetch(`${this.api}/comments`, { method: 'POST', body: sent })
        // The composer is locked while sending, so what it holds is what was sent.
        form.draft = ''
        form.internal = false
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not add the comment'))
        return
      } finally {
        // Unlock once the comment is saved; the refresh below runs on its own.
        form.posting = false
      }
      await this.load()
    },
    startEdit(comment) {
      this.editing = { id: comment.id, body: comment.body, internal: comment.internal, wasInternal: comment.internal }
      this.confirmInternal = false
    },
    async saveEdit() {
      const { id, body, internal, wasInternal } = this.editing
      // Hiding a comment GitHub shows deletes it there: say so once before saving.
      if (this.githubIssue && internal && !wasInternal && !this.confirmInternal) {
        this.confirmInternal = true
        return
      }
      this.confirmInternal = false
      this.saving = true
      try {
        await $fetch(`${this.api}/comments/${id}`, {
          method: 'PATCH',
          body: this.internalToggle ? { body, internal } : { body },
        })
        const current = this.editing
        if (current?.id === id && current.body === body && current.internal === internal) this.editing = null
        await this.load()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not save the comment'))
      } finally {
        this.saving = false
      }
    },
    async remove(comment) {
      if (this.deleting.includes(comment.id)) return
      this.deleting.push(comment.id)
      try {
        await $fetch(`${this.api}/comments/${comment.id}`, { method: 'DELETE' })
        await this.load()
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not delete the comment'))
      } finally {
        this.deleting = this.deleting.filter((id) => id !== comment.id)
      }
    },
  },
}
</script>
