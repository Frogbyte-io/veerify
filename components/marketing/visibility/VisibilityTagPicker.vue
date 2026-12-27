<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <Button
        :variant="iconOnly ? 'ghost' : 'outline'"
        size="sm"
        class="gap-1.5"
        :disabled="disabled"
        :aria-label="iconOnly ? label : undefined"
        :title="iconOnly ? label : undefined"
        :data-testid="testid"
      >
        <Icon name="lucide:tag" class="h-4 w-4" />
        <template v-if="!iconOnly">{{ label }}</template>
      </Button>
    </PopoverTrigger>
    <PopoverContent
      class="w-64 p-0"
      align="end"
      :data-testid="`${testid}-popover`"
      @open-auto-focus="keepKeyboardClosed"
    >
      <Command>
        <div class="flex h-9 items-center gap-2 border-b px-3">
          <Icon name="lucide:search" class="h-4 w-4 shrink-0 opacity-50" />
          <ListboxFilter
            v-model="search"
            :auto-focus="!touch"
            :maxlength="maxLength"
            :placeholder="canCreate ? 'Search or create…' : 'Search…'"
            :aria-label="canCreate ? 'Search or create a tag' : 'Search tags'"
            class="flex h-9 w-full bg-transparent py-2 text-sm outline-none placeholder:text-muted-foreground"
            :data-testid="`${testid}-search`"
          />
        </div>
        <CommandList>
          <p v-if="!visible.length && !createName" class="px-3 py-6 text-center text-sm text-muted-foreground">
            {{ tags.length ? 'No matching tags.' : 'No tags yet. Type a name to create one.' }}
          </p>
          <CommandGroup v-else>
            <CommandItem
              v-for="tag in visible"
              :key="tag"
              :value="tag"
              :data-testid="`${testid}-option-${tag}`"
              @select.prevent="$emit('toggle', tag)"
            >
              <Checkbox
                v-if="selected"
                :model-value="isSelected(tag)"
                class="pointer-events-none"
                tabindex="-1"
                aria-hidden="true"
              />
              <span class="h-2 w-2 shrink-0 rounded-full" :style="{ backgroundColor: tagColor(tag) }" />
              <span class="truncate">{{ tag }}</span>
            </CommandItem>
            <CommandItem
              v-if="createName"
              value="__create__"
              :data-testid="`${testid}-create`"
              @select.prevent="create"
            >
              <Icon name="lucide:plus" class="h-4 w-4" />
              <span class="truncate">Create tag "{{ createName }}"</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </PopoverContent>
  </Popover>
</template>

<script>
import { ListboxFilter } from 'reka-ui'
import { isTouchScreen, keepKeyboardClosed } from '~/lib/touch-focus'
import { hasTag, normalizeTag, TAG_MAX_LENGTH, tagColor, tagKey } from '~/lib/visibility-prompts'

/** Picks one of the tags in use, or names a new one. Emits `toggle` with the tag; the caller saves. */
export default {
  name: 'VisibilityTagPicker',
  components: { ListboxFilter },
  props: {
    /** Names of the tags to choose from. */
    tags: { type: Array, required: true },
    /** Tags already set, shown with checkboxes; null when picking for several prompts. */
    selected: { type: Array, default: null },
    label: { type: String, default: 'Tags' },
    iconOnly: { type: Boolean, default: false },
    canCreate: { type: Boolean, default: true },
    disabled: { type: Boolean, default: false },
    testid: { type: String, default: 'visibility-tag-picker' },
  },
  emits: ['toggle'],
  data() {
    return { open: false, search: '', touch: false, maxLength: TAG_MAX_LENGTH }
  },
  computed: {
    visible() {
      const key = tagKey(this.search)
      return key ? this.tags.filter((tag) => tagKey(tag).includes(key)) : this.tags
    },
    createName() {
      const name = normalizeTag(this.search)
      return this.canCreate && name && !hasTag(this.tags, name) ? name : ''
    },
  },
  watch: {
    open(value) {
      if (value) this.touch = isTouchScreen()
      else this.search = ''
    },
  },
  methods: {
    keepKeyboardClosed,
    tagColor,
    isSelected(tag) {
      return hasTag(this.selected, tag)
    },
    create() {
      this.$emit('toggle', this.createName)
      this.search = ''
    },
  },
}
</script>
