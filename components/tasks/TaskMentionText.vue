<template>
  <p class="whitespace-pre-wrap break-words text-sm">
    <template v-for="(segment, index) in segments" :key="index">
      <span v-if="segment.type === 'text'">{{ segment.text }}</span>
      <span
        v-else
        class="rounded bg-primary/10 px-1 font-medium text-primary"
        :title="segment.mention.name"
        data-testid="mention-chip"
        >@{{ nameOf(segment.mention) }}</span
      >
    </template>
  </p>
</template>

<script>
import { mentionSegments } from '~/lib/task-mentions'

/** Task text with `@[Name](user:<id>)` mentions shown as chips (the current member name when known). */
export default {
  name: 'TaskMentionText',
  props: {
    text: { type: String, default: '' },
    members: { type: Array, default: () => [] },
  },
  computed: {
    segments() {
      return mentionSegments(this.text)
    },
  },
  methods: {
    nameOf(mention) {
      return this.members.find((person) => person.userId === mention.id)?.name || mention.name
    },
  },
}
</script>
