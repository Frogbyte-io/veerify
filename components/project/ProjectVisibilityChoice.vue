<template>
  <div class="space-y-2" data-testid="project-visibility-choice">
    <p class="text-sm font-medium">Who can see {{ subject }}?</p>
    <div class="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Public site visibility">
      <button
        v-for="option in options"
        :key="option.value ? 'public' : 'private'"
        type="button"
        role="radio"
        :aria-checked="modelValue === option.value ? 'true' : 'false'"
        :disabled="disabled"
        :data-testid="`project-visibility-${option.value ? 'public' : 'private'}`"
        :class="
          cn(
            'flex items-start gap-3 rounded-md border px-3 py-2.5 text-left transition-colors outline-none',
            'focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50',
            modelValue === option.value ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
          )
        "
        @click="$emit('update:modelValue', option.value)"
      >
        <Icon
          :name="option.icon"
          :class="cn('mt-0.5 size-4 shrink-0', modelValue === option.value ? 'text-primary' : 'text-muted-foreground')"
        />
        <span class="min-w-0 flex-1">
          <span class="block text-sm font-medium">{{ option.label }}</span>
          <span class="block text-xs text-muted-foreground">{{ option.description }}</span>
        </span>
      </button>
    </div>
    <p v-if="modelValue && publicUrl" class="break-all text-xs text-muted-foreground">Public site: {{ publicUrl }}</p>
  </div>
</template>

<script>
import { MODULES } from '~/lib/modules'
import { cn } from '~/lib/utils'

const SUBJECT_NAMES = {
  feedbackEnabled: 'your feedback board',
  roadmapEnabled: 'your roadmap',
  changelogEnabled: 'your changelog',
}

export default {
  name: 'ProjectVisibilityChoice',

  props: {
    modelValue: { type: Boolean, default: true },
    // Module keys of the tools that are (or will be) on; only public-site tools are named
    tools: { type: Array, default: () => [] },
    publicUrl: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
  },

  emits: ['update:modelValue'],

  computed: {
    subject() {
      const names = MODULES.filter((m) => m.publicSite && this.tools.includes(m.key)).map((m) => SUBJECT_NAMES[m.key])
      if (names.length === 0) return 'the public site'
      if (names.length === 1) return names[0]
      return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
    },
    options() {
      return [
        {
          value: true,
          icon: 'lucide:globe',
          label: 'Anyone',
          description: 'A public site anyone can visit without signing in.',
        },
        {
          value: false,
          icon: 'lucide:lock',
          label: 'Only your team',
          description: 'People in your workspace who can open this project.',
        },
      ]
    },
  },

  methods: { cn },
}
</script>
