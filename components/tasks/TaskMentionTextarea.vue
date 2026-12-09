<template>
  <div class="relative">
    <Textarea
      :id="id"
      ref="input"
      :model-value="modelValue"
      :class="textareaClass"
      :placeholder="placeholder"
      :aria-label="ariaLabel"
      :disabled="disabled"
      :data-testid="testid"
      @update:model-value="onInput"
      @keydown="onKeydown"
      @keyup="onKeyup"
      @click="updatePicker"
      @blur="onBlur"
      @paste="onPaste"
      @dragover="onDragOver"
      @drop="onDrop"
    />
    <p
      v-if="picker && mentionNote"
      :class="[
        'absolute left-0 z-20 w-72 rounded-md border bg-popover px-3 py-2 text-xs text-muted-foreground shadow-md',
        pickerPlace,
      ]"
      role="status"
      data-testid="mention-note"
    >
      {{ mentionNote }}
    </p>
    <div
      v-else-if="picker && matches.length"
      :class="['absolute left-0 z-20 w-64 overflow-hidden rounded-md border bg-popover shadow-md', pickerPlace]"
      role="listbox"
      data-testid="mention-picker"
    >
      <button
        v-for="(person, index) in matches"
        :key="person.userId"
        type="button"
        role="option"
        :aria-selected="index === active"
        :class="['block w-full px-3 py-1.5 text-left text-sm', index === active ? 'bg-muted' : 'hover:bg-muted/60']"
        :data-testid="`mention-option-${person.userId}`"
        @mousedown.prevent="choose(person)"
      >
        {{ person.name }}
        <span v-if="person.email" class="ml-1 text-xs text-muted-foreground">{{ person.email }}</span>
      </button>
    </div>
  </div>
</template>

<script>
import { insertMention, mentionQueryAt } from '~/lib/task-mentions'

/**
 * A textarea where typing `@` opens a picker of `members` (people who can open the project); picking one
 * inserts `@[Name](user:<id>)`. Arrow keys move, Enter or Tab picks, Escape closes.
 */
export default {
  name: 'TaskMentionTextarea',
  props: {
    modelValue: { type: String, default: '' },
    members: { type: Array, default: () => [] },
    id: { type: String, default: undefined },
    placeholder: { type: String, default: '' },
    ariaLabel: { type: String, default: undefined },
    disabled: { type: Boolean, default: false },
    testid: { type: String, default: undefined },
    textareaClass: { type: String, default: '' },
    /** Shown instead of the picker when typing `@` cannot mention anyone (personal tasks). */
    mentionNote: { type: String, default: '' },
    /** Opens the picker above the field (a composer pinned to the bottom of the screen). */
    pickerAbove: { type: Boolean, default: false },
    /** Pasted or dropped image files are handed to the parent (`images`) instead of being ignored. */
    acceptImages: { type: Boolean, default: false },
  },
  emits: ['update:modelValue', 'blur', 'images'],
  data() {
    return { picker: null, active: 0 }
  },
  computed: {
    pickerPlace() {
      return this.pickerAbove ? 'bottom-full mb-1' : 'top-full mt-1'
    },
    matches() {
      if (!this.picker) return []
      const query = this.picker.query.toLowerCase()
      return this.members
        .filter((person) => `${person.name} ${person.email || ''}`.toLowerCase().includes(query))
        .slice(0, 8)
    },
  },
  methods: {
    element() {
      return this.$refs.input?.$el
    },
    onInput(value) {
      this.$emit('update:modelValue', String(value))
      this.$nextTick(this.updatePicker)
    },
    updatePicker() {
      const el = this.element()
      const found = el ? mentionQueryAt(el.value, el.selectionStart ?? el.value.length) : null
      if (found?.start !== this.picker?.start || found?.query !== this.picker?.query) this.active = 0
      this.picker = found
    },
    onKeydown(event) {
      if (event.isComposing || !this.picker) return
      // The note stands in for the picker, so Escape closes it the same way.
      if (this.mentionNote) {
        if (event.key === 'Escape') {
          event.preventDefault()
          this.picker = null
        }
        return
      }
      if (!this.matches.length) return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        this.active = (this.active + step + this.matches.length) % this.matches.length
      } else if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        this.choose(this.matches[this.active])
      } else if (event.key === 'Escape') {
        event.preventDefault()
        this.picker = null
      }
    },
    /** Caret moves (arrows, Home, End) close or move the picker; Up/Down are its own keys while open. */
    onKeyup(event) {
      if (this.matches.length && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) return
      // Escape closed the picker on keydown; its keyup must not open it again.
      if (event.key === 'Escape') return
      this.updatePicker()
    },
    choose(person) {
      const el = this.element()
      if (!el || !this.picker) return
      const caret = el.selectionStart ?? el.value.length
      // Only replace the @query still right before the caret.
      const current = mentionQueryAt(el.value, caret)
      if (!current || current.start !== this.picker.start) {
        this.picker = current
        return
      }
      const result = insertMention(el.value, this.picker.start, caret, {
        kind: 'user',
        id: person.userId,
        name: person.name,
      })
      this.picker = null
      this.$emit('update:modelValue', result.text)
      this.$nextTick(() => {
        el.focus()
        el.setSelectionRange(result.caret, result.caret)
      })
    },
    /** The image files of a paste or drop, with where the caret was (the parent inserts them there). */
    emitImages(event, files) {
      const images = [...(files || [])].filter((file) => file.type.startsWith('image/'))
      if (!this.acceptImages || !images.length) return false
      event.preventDefault()
      const el = this.element()
      const end = el ? (el.selectionEnd ?? el.value.length) : this.modelValue.length
      const start = el ? (el.selectionStart ?? end) : end
      this.$emit('images', { files: images, start, end })
      return true
    },
    onPaste(event) {
      this.emitImages(event, event.clipboardData?.files)
    },
    onDragOver(event) {
      if (this.acceptImages && [...(event.dataTransfer?.types || [])].includes('Files')) event.preventDefault()
    },
    onDrop(event) {
      this.emitImages(event, event.dataTransfer?.files)
    },
    /** Where the caret is now (for a picked file). */
    selection() {
      const el = this.element()
      const end = el ? (el.selectionEnd ?? el.value.length) : this.modelValue.length
      return { start: el ? (el.selectionStart ?? end) : end, end }
    },
    onBlur(event) {
      this.picker = null
      this.$emit('blur', event)
    },
  },
}
</script>
