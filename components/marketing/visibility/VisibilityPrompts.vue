<template>
  <SettingsSection title="Prompts" data-testid="visibility-prompts">
    <template #description>
      Questions a potential customer might ask an AI assistant. {{ activeCount }} of {{ maxActive }} active.
    </template>
    <template #actions>
      <Button
        variant="outline"
        size="sm"
        class="gap-2"
        :disabled="isLoading"
        data-testid="visibility-import"
        @click="importOpen = true"
      >
        <Icon name="lucide:file-up" class="h-4 w-4" />
        Import
      </Button>
    </template>

    <div v-if="isLoading" class="space-y-2 p-4">
      <Skeleton class="h-8 w-full" />
      <Skeleton class="h-10 w-full" />
      <Skeleton class="h-10 w-full" />
    </div>

    <div v-else-if="error" class="flex items-center gap-2 px-4 py-3 text-sm text-destructive">
      <span>{{ error }}</span>
      <Button variant="outline" size="sm" @click="load">Retry</Button>
    </div>

    <div v-else class="divide-y">
      <div class="space-y-2 p-4">
        <form class="flex gap-2" @submit.prevent="add" @keydown.esc="newText = ''">
          <Input
            v-model="newText"
            placeholder="e.g. What is the best tool for collecting user feedback for a small SaaS?"
            maxlength="300"
            aria-label="New AI visibility prompt"
            data-testid="visibility-prompt-input"
          />
          <Button type="submit" :disabled="saving || newText.trim().length < 10" data-testid="visibility-prompt-add"
            >Add</Button
          >
        </form>
        <p v-if="formError" class="text-sm text-destructive">{{ formError }}</p>

        <div class="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            class="gap-2"
            :aria-expanded="searchOpen"
            data-testid="visibility-from-search"
            @click="searchOpen = !searchOpen"
          >
            <Icon name="lucide:search" class="h-4 w-4" />
            From Google searches
          </Button>
          <Button
            variant="outline"
            size="sm"
            class="gap-2"
            :disabled="suggesting"
            data-testid="visibility-suggest"
            @click="suggest"
          >
            <Icon
              :name="suggesting ? 'lucide:loader-circle' : 'lucide:sparkles'"
              :class="['h-4 w-4', suggesting && 'animate-spin']"
            />
            Suggest prompts
          </Button>
        </div>

        <div v-if="suggestError" class="flex items-center gap-2 text-sm text-destructive">
          <span>{{ suggestError }}</span>
          <Button variant="outline" size="sm" @click="suggest">Retry</Button>
        </div>
      </div>

      <div v-if="suggestions.length" class="space-y-2 bg-muted/40 px-4 py-3" data-testid="visibility-suggestions">
        <p class="text-sm font-medium">Suggestions</p>
        <div v-for="item in suggestions" :key="item.text" class="flex items-start justify-between gap-2 text-sm">
          <div class="min-w-0 space-y-1">
            <span>{{ item.text }}</span>
            <div v-if="item.tags.length" class="flex flex-wrap gap-1">
              <TaskLabelChip v-for="tag in item.tags" :key="tag" :label="chip(tag)" />
            </div>
          </div>
          <div class="flex shrink-0 gap-1">
            <Button
              size="sm"
              variant="outline"
              :disabled="saving"
              :aria-label="`Add suggestion: ${item.text}`"
              @click="accept(item)"
            >
              Add
            </Button>
            <Button size="sm" variant="ghost" aria-label="Dismiss suggestion" @click="dismiss(item.text)">
              <Icon name="lucide:x" class="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>

      <VisibilitySearchSuggestions
        v-if="searchOpen"
        :key="projectId"
        :api="base"
        :prompts="prompts"
        :saving="saving"
        @add="acceptSearch"
        @close="searchOpen = false"
      />

      <p v-if="prompts.length === 0" class="px-4 py-3 text-sm text-muted-foreground">
        No prompts yet. Add one above, use Suggest prompts, or take some from your Google searches.
      </p>

      <div v-else class="flex min-h-12 flex-wrap items-center gap-2 px-4 py-2">
        <Checkbox
          :model-value="allSelected ? true : selectedIds.length ? 'indeterminate' : false"
          :aria-label="allSelected ? 'Select none' : 'Select all prompts'"
          :disabled="saving || visiblePrompts.length === 0"
          data-testid="visibility-select-all"
          @update:model-value="toggleAll"
        />
        <template v-if="selectedIds.length">
          <span class="text-sm font-medium" aria-live="polite" data-testid="visibility-selected-count">
            {{ selectedIds.length }} selected
          </span>
          <VisibilityTagPicker
            label="Add tag"
            :tags="tagNames"
            :disabled="saving"
            testid="visibility-bulk-tag"
            @toggle="(tag) => bulk('tag', [tag])"
          />
          <VisibilityTagPicker
            v-if="selectedTags.length"
            label="Remove tag"
            :tags="selectedTags"
            :can-create="false"
            :disabled="saving"
            testid="visibility-bulk-untag"
            @toggle="(tag) => bulk('untag', [tag])"
          />
          <Button
            size="sm"
            variant="outline"
            :disabled="saving"
            data-testid="visibility-bulk-activate"
            @click="bulk('activate')"
            >Activate</Button
          >
          <Button
            size="sm"
            variant="outline"
            :disabled="saving"
            data-testid="visibility-bulk-pause"
            @click="bulk('pause')"
            >Pause</Button
          >
          <Button
            size="sm"
            variant="outline"
            :disabled="saving"
            data-testid="visibility-bulk-delete"
            @click="bulkDelete"
            >Delete</Button
          >
        </template>
        <template v-else>
          <span class="text-sm text-muted-foreground">Select prompts to tag, pause or delete them</span>
          <div v-if="tagNames.length" class="ml-auto flex items-center gap-2">
            <Select :model-value="listTag || 'all'" @update:model-value="setListTag">
              <SelectTrigger
                size="sm"
                class="max-w-40"
                aria-label="Show prompts with tag"
                data-testid="visibility-prompt-list-tag"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All tags</SelectItem>
                <SelectItem v-for="tag in tagNames" :key="tag" :value="tag">{{ tag }}</SelectItem>
              </SelectContent>
            </Select>
            <Button size="sm" variant="ghost" data-testid="visibility-manage-tags" @click="tagsOpen = true"
              >Manage tags</Button
            >
          </div>
        </template>
      </div>

      <ul v-if="visiblePrompts.length" class="divide-y">
        <li
          v-for="prompt in visiblePrompts"
          :key="prompt.id"
          class="flex items-start gap-3 px-4 py-3"
          data-testid="visibility-prompt-row"
        >
          <Checkbox
            class="mt-0.5"
            :model-value="selectedIds.includes(prompt.id)"
            :aria-label="`Select prompt: ${prompt.text}`"
            :disabled="saving"
            data-testid="visibility-prompt-select"
            @update:model-value="toggleSelected(prompt.id)"
          />
          <Switch
            :model-value="prompt.active"
            :aria-label="prompt.active ? 'Pause prompt' : 'Activate prompt'"
            :disabled="saving"
            @update:model-value="(value) => toggle(prompt, value)"
          />
          <div class="min-w-0 flex-1">
            <div v-if="editingId === prompt.id" class="flex flex-wrap gap-2" :data-inline-form="`edit-${prompt.id}`">
              <Input
                v-model="editText"
                class="min-w-48 flex-1"
                maxlength="300"
                aria-label="Edit prompt text"
                @keydown.enter.prevent="saveEdit(prompt)"
                @keydown.esc="editingId = null"
              />
              <Select v-model="editLocale">
                <SelectTrigger aria-label="Prompt language" data-testid="visibility-prompt-locale"
                  ><SelectValue
                /></SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="locale in localeOptions" :key="locale.code" :value="locale.code">{{
                    locale.label
                  }}</SelectItem>
                </SelectContent>
              </Select>
              <Button size="sm" :disabled="saving || editText.trim().length < 10" @click="saveEdit(prompt)"
                >Save</Button
              >
              <Button size="sm" variant="ghost" @click="editingId = null">Cancel</Button>
            </div>
            <p v-else :class="['text-sm', !prompt.active && 'text-muted-foreground']">{{ prompt.text }}</p>
            <div v-if="prompt.tags.length || prompt.locale !== 'en'" class="mt-1.5 flex flex-wrap items-center gap-1">
              <TaskLabelChip
                v-for="tag in prompt.tags"
                :key="tag"
                :label="chip(tag)"
                removable
                :disabled="saving"
                @remove="toggleTag(prompt, tag)"
              />
              <span v-if="prompt.locale !== 'en'" class="text-xs text-muted-foreground">{{
                localeLabel(prompt.locale)
              }}</span>
            </div>
            <p
              v-if="prompt.sourceQuery"
              class="mt-1 break-words text-xs text-muted-foreground"
              data-testid="visibility-prompt-search"
            >
              {{ searchText(prompt) }}
            </p>
          </div>
          <div v-if="editingId !== prompt.id" class="flex shrink-0 gap-1">
            <VisibilityTagPicker
              icon-only
              label="Edit tags"
              :tags="tagNames"
              :selected="prompt.tags"
              :disabled="saving"
              testid="visibility-prompt-tags"
              @toggle="(tag) => toggleTag(prompt, tag)"
            />
            <Button
              size="sm"
              variant="ghost"
              aria-label="Edit prompt"
              :data-inline-opener="`edit-${prompt.id}`"
              @click="startEdit(prompt)"
            >
              <Icon name="lucide:pencil" class="h-4 w-4" />
            </Button>
            <Button size="sm" variant="ghost" aria-label="Delete prompt" :disabled="saving" @click="remove(prompt)">
              <Icon name="lucide:trash-2" class="h-4 w-4" />
            </Button>
          </div>
        </li>
      </ul>
    </div>

    <VisibilityImportDialog v-model:open="importOpen" :api="api" :max-active="maxActive" @imported="setPrompts" />
    <VisibilityTagsDialog v-model:open="tagsOpen" :api="api" :tags="tagCounts" @changed="reload" />
  </SettingsSection>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'
import { toast } from 'vue-sonner'
import inlineFormMixin from '~/lib/inline-form-mixin'
import { countTags, hasTag, localeLabel, PROMPT_LOCALES, tagColor, tagKey } from '~/lib/visibility-prompts'

export default {
  name: 'VisibilityPrompts',

  mixins: [inlineFormMixin],

  props: {
    projectId: { type: String, required: true },
  },

  emits: ['changed'],

  data() {
    return {
      prompts: [],
      /** [{ query, impressions }]: latest Search Console figures of the prompts' queries */
      searchStats: [],
      searchOpen: false,
      maxActive: 25,
      isLoading: true,
      error: null,
      saving: false,
      newText: '',
      formError: null,
      editingId: null,
      editText: '',
      editLocale: 'en',
      selectedIds: [],
      listTag: '',
      importOpen: false,
      tagsOpen: false,
      suggestions: [],
      suggesting: false,
      suggestError: null,
    }
  },

  computed: {
    api() {
      return `/api/marketing/projects/${this.projectId}/visibility`
    },
    base() {
      return `${this.api}/prompts`
    },
    tagCounts() {
      return countTags(this.prompts)
    },
    tagNames() {
      return this.tagCounts.map((tag) => tag.name)
    },
    visiblePrompts() {
      return this.listTag ? this.prompts.filter((prompt) => hasTag(prompt.tags, this.listTag)) : this.prompts
    },
    allSelected() {
      return this.visiblePrompts.length > 0 && this.selectedIds.length === this.visiblePrompts.length
    },
    selectedTags() {
      return countTags(this.prompts.filter((prompt) => this.selectedIds.includes(prompt.id))).map((tag) => tag.name)
    },
    localeOptions() {
      return [...new Set([...PROMPT_LOCALES, this.editLocale])]
        .map((code) => ({ code, label: localeLabel(code) }))
        .sort((a, b) => a.label.localeCompare(b.label))
    },
    activeCount() {
      return this.prompts.filter((p) => p.active).length
    },
  },

  watch: {
    editingId(id) {
      if (id) this.inlineOpen(`edit-${id}`, () => (this.editingId = null))
      else this.inlineClose()
    },
    projectId: {
      immediate: true,
      handler() {
        this.suggestions = []
        this.searchOpen = false
        this.selectedIds = []
        this.listTag = ''
        this.load()
      },
    },
  },

  methods: {
    errorMessage(err, fallback) {
      return apiErrorMessage(err, fallback)
    },

    localeLabel,

    chip(tag) {
      return { name: tag, color: tagColor(tag) }
    },

    /** The server's whole list after a change to several prompts. */
    setPrompts(prompts) {
      this.prompts = prompts
      this.dropStale()
      this.$emit('changed')
    },

    /** A tag nobody has any more cannot filter the list; only prompts in the list stay selected. */
    dropStale() {
      if (this.listTag && !hasTag(this.tagNames, this.listTag)) this.listTag = ''
      const shown = new Set(this.visiblePrompts.map((prompt) => prompt.id))
      this.selectedIds = this.selectedIds.filter((id) => shown.has(id))
    },

    setListTag(value) {
      this.listTag = value === 'all' ? '' : value
      this.dropStale()
    },

    toggleSelected(id) {
      this.selectedIds = this.selectedIds.includes(id)
        ? this.selectedIds.filter((item) => item !== id)
        : [...this.selectedIds, id]
    },

    toggleAll() {
      this.selectedIds = this.allSelected ? [] : this.visiblePrompts.map((prompt) => prompt.id)
    },

    async bulk(action, tags) {
      this.saving = true
      try {
        const response = await $fetch(`${this.base}/bulk`, {
          method: 'POST',
          body: { promptIds: this.selectedIds, action, ...(tags ? { tags } : {}) },
        })
        this.setPrompts(response.data.prompts)
      } catch (err) {
        toast.error(this.errorMessage(err, 'Failed to update the prompts'))
      } finally {
        this.saving = false
      }
    },

    async bulkDelete() {
      const count = this.selectedIds.length
      const what = count === 1 ? 'this prompt' : `these ${count} prompts`
      if (!window.confirm(`Delete ${what} and the answers collected for ${count === 1 ? 'it' : 'them'}?`)) return
      await this.bulk('delete')
    },

    async toggleTag(prompt, tag) {
      const tags = hasTag(prompt.tags, tag)
        ? prompt.tags.filter((item) => tagKey(item) !== tagKey(tag))
        : [...prompt.tags, tag]
      if (await this.update(prompt, { tags })) this.dropStale()
    },

    async reload() {
      try {
        this.setPrompts((await $fetch(this.base)).data.prompts)
      } catch (err) {
        toast.error(this.errorMessage(err, 'Failed to load prompts'))
      }
    },

    async load() {
      this.isLoading = true
      this.error = null
      try {
        const response = await $fetch(this.base)
        this.prompts = response.data.prompts
        this.maxActive = response.data.maxActive
        this.searchStats = response.data.searchStats
      } catch (err) {
        this.error = this.errorMessage(err, 'Failed to load prompts')
      } finally {
        this.isLoading = false
      }
    },

    async create(text, source, extra = {}) {
      this.saving = true
      this.formError = null
      try {
        const response = await $fetch(this.base, {
          method: 'POST',
          body: { text, source, ...extra, active: this.activeCount < this.maxActive },
        })
        this.prompts.push(response.data.prompt)
        this.$emit('changed')
        return true
      } catch (err) {
        this.formError = this.errorMessage(err, 'Failed to add prompt')
        return false
      } finally {
        this.saving = false
      }
    },

    async add() {
      if (await this.create(this.newText.trim(), 'user')) this.newText = ''
    },

    async accept(item) {
      if (await this.create(item.text, 'suggested', { tags: item.tags })) this.dismiss(item.text)
    },

    async acceptSearch(item) {
      const added = await this.create(item.text, 'gsc', { locale: item.locale, sourceQuery: item.query })
      if (added) this.searchStats.push({ query: item.query, impressions: item.impressions })
      else toast.error(this.formError)
    },

    searchText(prompt) {
      const stats = this.searchStats.find((item) => item.query === prompt.sourceQuery)
      const count = stats ? `${new Intl.NumberFormat().format(stats.impressions)} impressions` : 'No recent impressions'
      return `${count} on Google for “${prompt.sourceQuery}”`
    },

    dismiss(text) {
      this.suggestions = this.suggestions.filter((s) => s.text !== text)
    },

    async suggest() {
      this.suggesting = true
      this.suggestError = null
      try {
        const response = await $fetch(`${this.base}/suggest`, { method: 'POST' })
        this.suggestions = response.data.suggestions
        if (this.suggestions.length === 0) this.suggestError = 'No new suggestions this time'
      } catch (err) {
        this.suggestError = this.errorMessage(err, 'Failed to get suggestions')
      } finally {
        this.suggesting = false
      }
    },

    async toggle(prompt, active) {
      await this.update(prompt, { active })
    },

    startEdit(prompt) {
      this.editingId = prompt.id
      this.editText = prompt.text
      this.editLocale = prompt.locale
    },

    async saveEdit(prompt) {
      if (await this.update(prompt, { text: this.editText.trim(), locale: this.editLocale })) this.editingId = null
    },

    async update(prompt, body) {
      this.saving = true
      try {
        const response = await $fetch(`${this.base}/${prompt.id}`, { method: 'PUT', body })
        Object.assign(prompt, response.data.prompt)
        this.$emit('changed')
        return true
      } catch (err) {
        toast.error(this.errorMessage(err, 'Failed to update prompt'))
        return false
      } finally {
        this.saving = false
      }
    },

    async remove(prompt) {
      this.saving = true
      try {
        await $fetch(`${this.base}/${prompt.id}`, { method: 'DELETE' })
        this.prompts = this.prompts.filter((p) => p.id !== prompt.id)
        this.dropStale()
        this.$emit('changed')
      } catch (err) {
        toast.error(this.errorMessage(err, 'Failed to delete prompt'))
      } finally {
        this.saving = false
      }
    },
  },
}
</script>
