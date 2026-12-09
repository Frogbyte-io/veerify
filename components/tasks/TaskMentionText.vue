<template>
  <p class="whitespace-pre-wrap break-words text-sm">
    <template v-for="(segment, index) in segments" :key="index">
      <span v-if="segment.type === 'text'">{{ segment.text }}</span>
      <a
        v-else-if="segment.type === 'image'"
        :href="segment.url"
        target="_blank"
        rel="noopener"
        class="my-1 block w-fit max-w-full"
        :data-testid="`task-image-${segment.id}`"
      >
        <img
          :src="segment.url"
          :alt="segment.alt"
          loading="lazy"
          class="max-h-96 max-w-full rounded-md border object-contain"
        />
      </a>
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
import { splitTaskImages } from '~/lib/task-images'
import { mentionSegments } from '~/lib/task-mentions'

/**
 * Task text with `@[Name](user:<id>)` mentions shown as chips (the current member name when known) and its own
 * description images (`![name](/api/tasks/images/<id>)`, `lib/task-images.ts`) shown inline. Nothing else renders.
 */
export default {
  name: 'TaskMentionText',
  props: {
    text: { type: String, default: '' },
    members: { type: Array, default: () => [] },
  },
  computed: {
    segments() {
      return splitTaskImages(this.text).flatMap((part) => (part.type === 'image' ? [part] : mentionSegments(part.text)))
    },
  },
  methods: {
    nameOf(mention) {
      return this.members.find((person) => person.userId === mention.id)?.name || mention.name
    },
  },
}
</script>
