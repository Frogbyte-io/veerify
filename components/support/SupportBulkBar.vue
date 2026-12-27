<template>
  <div
    class="shrink-0 space-y-1 border-t bg-background px-2 py-1.5"
    role="toolbar"
    aria-label="Selected conversations"
    data-testid="support-bulk-bar"
  >
    <div class="flex items-center gap-1">
      <Button
        variant="ghost"
        size="sm"
        class="px-2"
        :disabled="busy"
        data-testid="support-bulk-all"
        @click="$emit('toggle-all')"
      >
        <Icon :name="allSelected ? 'lucide:square-check' : 'lucide:square'" class="h-4 w-4" />
        {{ allSelected ? 'Select none' : 'Select all' }}
      </Button>
      <span class="min-w-0 flex-1 truncate text-sm font-medium" aria-live="polite" data-testid="support-bulk-count">
        {{ conversations.length }} selected
      </span>
      <Icon v-if="busy" name="lucide:loader-2" class="h-4 w-4 animate-spin text-muted-foreground" />
      <Button
        variant="ghost"
        size="icon"
        class="h-10 w-10 md:h-8 md:w-8"
        aria-label="Done selecting"
        title="Done selecting"
        data-testid="support-bulk-clear"
        @click="$emit('clear')"
      >
        <Icon name="lucide:x" class="h-4 w-4" />
      </Button>
    </div>

    <div class="flex items-center gap-1">
      <template v-if="activeView === 'trash'">
        <Button
          size="sm"
          variant="outline"
          :disabled="disabled"
          data-testid="support-bulk-restore"
          @click="patch({ deleted: false })"
        >
          <Icon name="lucide:undo-2" class="h-4 w-4" />Restore
        </Button>
      </template>

      <template v-else>
        <Button
          v-if="activeView === 'spam'"
          size="sm"
          variant="outline"
          :disabled="disabled"
          data-testid="support-bulk-not-spam"
          @click="patch({ spam: false })"
        >
          <Icon name="lucide:shield-check" class="h-4 w-4" />Not spam
        </Button>

        <template v-else>
          <Button
            size="sm"
            variant="outline"
            :disabled="disabled"
            data-testid="support-bulk-primary"
            @click="patch({ status: primary.status })"
          >
            <Icon :name="primary.icon" class="h-4 w-4" />{{ primary.label }}
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button
                variant="ghost"
                size="icon"
                class="h-10 w-10 md:h-8 md:w-8"
                :disabled="disabled"
                aria-label="Snooze"
                title="Snooze"
                data-testid="support-bulk-snooze"
              >
                <Icon name="lucide:clock" class="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top">
              <DropdownMenuLabel>Snooze until</DropdownMenuLabel>
              <DropdownMenuItem data-testid="support-bulk-snooze-tomorrow" @select="snooze('tomorrow')">
                Tomorrow, 9:00
              </DropdownMenuItem>
              <DropdownMenuItem data-testid="support-bulk-snooze-monday" @select="snooze('monday')">
                Next Monday, 9:00
              </DropdownMenuItem>
              <DropdownMenuItem data-testid="support-bulk-snooze-reply" @select="snooze('reply')">
                The customer replies
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu @update:open="(open) => open && loadPeople()">
            <DropdownMenuTrigger as-child>
              <Button
                variant="ghost"
                size="icon"
                class="h-10 w-10 md:h-8 md:w-8"
                :disabled="disabled"
                aria-label="Assign"
                title="Assign"
                data-testid="support-bulk-assign"
              >
                <Icon name="lucide:user-plus" class="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" class="max-h-72 max-w-64 overflow-y-auto">
              <DropdownMenuItem data-testid="support-bulk-assign-me" @select="assign(currentUserId, 'you')">
                Assign to me
              </DropdownMenuItem>
              <DropdownMenuItem data-testid="support-bulk-assign-none" @select="assign(null)">
                Unassign
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem v-if="!inboxId" disabled>
                Select conversations of one inbox to assign a teammate
              </DropdownMenuItem>
              <DropdownMenuItem v-else-if="people.error" @select.prevent="loadPeople">
                {{ people.error }} Retry
              </DropdownMenuItem>
              <DropdownMenuItem v-else-if="people.key !== inboxId || people.loading" disabled>
                Loading…
              </DropdownMenuItem>
              <DropdownMenuItem v-else-if="!teammates.length" disabled>No teammates in this inbox</DropdownMenuItem>
              <DropdownMenuItem
                v-for="person in teammates"
                v-else
                :key="person.userId"
                :data-testid="`support-bulk-assign-${person.userId}`"
                @select="assign(person.userId, person.userName || person.userEmail)"
              >
                <span class="truncate">{{ person.userName || person.userEmail }}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu @update:open="(open) => open && loadTags()">
            <DropdownMenuTrigger as-child>
              <Button
                variant="ghost"
                size="icon"
                class="h-10 w-10 md:h-8 md:w-8"
                :disabled="disabled"
                aria-label="Tag"
                title="Tag"
                data-testid="support-bulk-tag"
              >
                <Icon name="lucide:tag" class="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" class="max-h-72 max-w-64 overflow-y-auto">
              <DropdownMenuItem v-if="!projectId" disabled>
                Select conversations of one project to tag them
              </DropdownMenuItem>
              <DropdownMenuItem v-else-if="tags.error" @select.prevent="loadTags">
                {{ tags.error }} Retry
              </DropdownMenuItem>
              <DropdownMenuItem v-else-if="tags.key !== projectId || tags.loading" disabled>Loading…</DropdownMenuItem>
              <DropdownMenuItem v-else-if="!tags.items.length" disabled>This project has no tags yet</DropdownMenuItem>
              <template v-else>
                <DropdownMenuLabel>Add a tag</DropdownMenuLabel>
                <DropdownMenuItem
                  v-for="tag in tags.items"
                  :key="`add-${tag.id}`"
                  :data-testid="`support-bulk-tag-add-${tag.id}`"
                  @select="$emit('change', { change: { addTagId: tag.id }, name: tag.name })"
                >
                  <span class="h-2 w-2 shrink-0 rounded-full" :style="{ background: tagColor(tag) }" />
                  <span class="truncate">{{ tag.name }}</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Remove a tag</DropdownMenuLabel>
                <DropdownMenuItem
                  v-for="tag in tags.items"
                  :key="`remove-${tag.id}`"
                  :data-testid="`support-bulk-tag-remove-${tag.id}`"
                  @select="$emit('change', { change: { removeTagId: tag.id }, name: tag.name })"
                >
                  <span class="h-2 w-2 shrink-0 rounded-full" :style="{ background: tagColor(tag) }" />
                  <span class="truncate">{{ tag.name }}</span>
                </DropdownMenuItem>
              </template>
            </DropdownMenuContent>
          </DropdownMenu>
        </template>

        <Button
          variant="ghost"
          size="icon"
          class="h-10 w-10 md:h-8 md:w-8"
          :disabled="disabled"
          aria-label="Move to Trash"
          title="Move to Trash"
          data-testid="support-bulk-delete"
          @click="patch({ deleted: true })"
        >
          <Icon name="lucide:trash-2" class="h-4 w-4" />
        </Button>

        <DropdownMenu v-if="activeView !== 'spam'">
          <DropdownMenuTrigger as-child>
            <Button
              variant="ghost"
              size="icon"
              class="h-10 w-10 md:h-8 md:w-8"
              :disabled="disabled"
              aria-label="More actions"
              title="More actions"
              data-testid="support-bulk-more"
            >
              <Icon name="lucide:ellipsis" class="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top" class="max-h-96 max-w-72 overflow-y-auto">
            <SupportMacroItems :project-id="projectId" @run="$emit('run-macro', $event)" />
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Status</DropdownMenuLabel>
            <DropdownMenuItem
              v-for="option in statuses"
              :key="option.value"
              :data-testid="`support-bulk-status-${option.value}`"
              @select="patch({ status: option.value })"
              >{{ option.label }}</DropdownMenuItem
            >
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Priority</DropdownMenuLabel>
            <DropdownMenuItem
              v-for="option in priorities"
              :key="option.value"
              :data-testid="`support-bulk-priority-${option.value}`"
              @select="patch({ priority: option.value })"
              >{{ option.label }}</DropdownMenuItem
            >
            <DropdownMenuSeparator />
            <DropdownMenuItem data-testid="support-bulk-spam" @select="patch({ spam: true })">
              <Icon name="lucide:shield-alert" class="h-4 w-4" />Mark as spam
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </template>
    </div>
  </div>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'
import { SUPPORT_BULK_LIMIT } from '~/lib/support-bulk'
import { snoozeNextMonday, snoozeTomorrow } from '~/lib/support-snooze'
import { supportTagColor } from '~/lib/support-tags'

const emptyList = () => ({ key: '', items: [], loading: false, error: '' })

/**
 * What to do with the selected Inbox conversations (#44), at the foot of the list. It only emits `change`
 * (`{ change, name }`, see `lib/support-bulk.ts`) or `run-macro` (#41); the page sends it and offers Undo.
 */
export default {
  name: 'SupportBulkBar',

  props: {
    conversations: { type: Array, required: true },
    total: { type: Number, default: 0 },
    activeView: { type: String, default: 'inbox' },
    currentUserId: { type: String, default: '' },
    busy: { type: Boolean, default: false },
  },

  emits: ['change', 'run-macro', 'toggle-all', 'clear'],

  data() {
    return {
      people: emptyList(),
      tags: emptyList(),
      statuses: [
        { value: 'open', label: 'Open' },
        { value: 'pending', label: 'Pending' },
        { value: 'resolved', label: 'Resolved' },
        { value: 'closed', label: 'Archived' },
      ],
      priorities: [
        { value: 'low', label: 'Low' },
        { value: 'normal', label: 'Normal' },
        { value: 'high', label: 'High' },
        { value: 'urgent', label: 'Urgent' },
      ],
    }
  },

  computed: {
    disabled() {
      return this.busy || !this.conversations.length
    },

    allSelected() {
      return this.total > 0 && this.conversations.length >= Math.min(this.total, SUPPORT_BULK_LIMIT)
    },

    primary() {
      if (['resolved', 'archived'].includes(this.activeView)) {
        return { status: 'open', label: 'Reopen', icon: 'lucide:rotate-ccw' }
      }
      const mailOnly = this.conversations.length > 0 && this.conversations.every((item) => item.behaviour === 'mail')
      return { status: 'resolved', label: mailOnly ? 'Done' : 'Resolve', icon: 'lucide:check' }
    },

    /** The one inbox / project every selected conversation is in, or empty when they are in several. */
    inboxId() {
      return this.shared('inboxId')
    },

    projectId() {
      return this.shared('projectId')
    },

    teammates() {
      return this.people.items.filter((person) => person.userId !== this.currentUserId)
    },
  },

  methods: {
    shared(field) {
      const values = new Set(this.conversations.map((item) => item[field]))
      return values.size === 1 ? [...values][0] || '' : ''
    },

    tagColor(tag) {
      return supportTagColor(tag)
    },

    patch(patch, name = '') {
      this.$emit('change', { change: { patch }, name })
    },

    assign(userId, name = '') {
      this.patch({ assigneeUserId: userId }, name)
    },

    /** The time is worked out when it is picked, so a bar left open past midnight still gets it right. */
    snooze(until) {
      const at = { tomorrow: snoozeTomorrow, monday: snoozeNextMonday }[until]?.()
      this.patch({ status: 'snoozed', snoozedUntil: at ? at.toISOString() : null })
    },

    loadPeople() {
      return this.loadList('people', this.inboxId, async (id) => {
        const response = await $fetch(`/api/support/inboxes/${encodeURIComponent(id)}/members`)
        return response?.data?.members || []
      })
    },

    loadTags() {
      return this.loadList('tags', this.projectId, async (projectId) => {
        const response = await $fetch('/api/support/tags', { params: { projectId } })
        return response?.data?.tags || []
      })
    },

    /** Fill a menu when it opens; an answer for an earlier selection is dropped. */
    async loadList(name, key, fetchItems) {
      if (!key || (this[name].key === key && !this[name].error)) return
      this[name] = { ...emptyList(), key, loading: true }
      const list = this[name]
      try {
        list.items = await fetchItems(key)
      } catch (err) {
        list.error = apiErrorMessage(err, 'Could not load this.')
      } finally {
        list.loading = false
      }
    },
  },
}
</script>
