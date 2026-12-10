<template>
  <!-- Safe: renderTaskMarkdown escapes raw HTML and keeps only safe links and the task's own images. -->
  <!-- eslint-disable-next-line vue/no-v-html -->
  <div class="task-markdown break-words text-sm" v-html="html" />
</template>

<script>
import { renderTaskMarkdown } from '~/lib/task-markdown'

/**
 * Task text (descriptions, comments) rendered as markdown (`lib/task-markdown.ts`): `@[Name](user:<id>)` mentions
 * show as chips with the current member name, and the task's own images (`![name](/api/tasks/images/<id>)`) inline.
 */
export default {
  name: 'TaskMentionText',
  props: {
    text: { type: String, default: '' },
    members: { type: Array, default: () => [] },
  },
  computed: {
    html() {
      return renderTaskMarkdown(this.text, this.members)
    },
  },
}
</script>

<style scoped>
.task-markdown {
  line-height: 1.6;
}
.task-markdown :deep(> :first-child) {
  margin-top: 0;
}
.task-markdown :deep(> :last-child) {
  margin-bottom: 0;
}
.task-markdown :deep(p),
.task-markdown :deep(ul),
.task-markdown :deep(ol),
.task-markdown :deep(pre),
.task-markdown :deep(blockquote),
.task-markdown :deep(table) {
  margin: 0.5rem 0;
}
.task-markdown :deep(h1),
.task-markdown :deep(h2),
.task-markdown :deep(h3),
.task-markdown :deep(h4),
.task-markdown :deep(h5),
.task-markdown :deep(h6) {
  margin: 1rem 0 0.375rem;
  font-weight: 600;
  line-height: 1.3;
}
.task-markdown :deep(h1) {
  font-size: 1.25rem;
}
.task-markdown :deep(h2) {
  font-size: 1.125rem;
}
.task-markdown :deep(h3) {
  font-size: 1rem;
}
.task-markdown :deep(h4),
.task-markdown :deep(h5),
.task-markdown :deep(h6) {
  font-size: 0.875rem;
}
.task-markdown :deep(ul) {
  list-style: disc;
  padding-left: 1.25rem;
}
.task-markdown :deep(ol) {
  list-style: decimal;
  padding-left: 1.25rem;
}
.task-markdown :deep(li) {
  margin: 0.125rem 0;
}
.task-markdown :deep(li > ul),
.task-markdown :deep(li > ol) {
  margin: 0.125rem 0;
}
.task-markdown :deep(li input[type='checkbox']) {
  margin-right: 0.375rem;
  vertical-align: middle;
}
.task-markdown :deep(a) {
  color: var(--primary);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.task-markdown :deep(strong) {
  font-weight: 600;
}
.task-markdown :deep(code) {
  border-radius: 0.25rem;
  background: var(--muted);
  padding: 0.0625rem 0.3rem;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 0.85em;
}
.task-markdown :deep(pre) {
  overflow-x: auto;
  border-radius: 0.375rem;
  background: var(--muted);
  padding: 0.5rem 0.75rem;
}
.task-markdown :deep(pre code) {
  background: none;
  padding: 0;
}
.task-markdown :deep(blockquote) {
  border-left: 2px solid var(--border);
  padding-left: 0.75rem;
  color: var(--muted-foreground);
}
.task-markdown :deep(hr) {
  margin: 0.75rem 0;
  border-color: var(--border);
}
.task-markdown :deep(table) {
  display: block;
  overflow-x: auto;
  border-collapse: collapse;
}
.task-markdown :deep(th),
.task-markdown :deep(td) {
  border: 1px solid var(--border);
  padding: 0.25rem 0.5rem;
  text-align: left;
}
.task-markdown :deep(.task-image) {
  display: block;
  width: fit-content;
  max-width: 100%;
  margin: 0.25rem 0;
}
.task-markdown :deep(.task-image img) {
  max-height: 24rem;
  max-width: 100%;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  object-fit: contain;
}
.task-markdown :deep(.task-mention) {
  border-radius: 0.25rem;
  background: color-mix(in oklab, var(--primary) 10%, transparent);
  padding: 0 0.25rem;
  font-weight: 500;
  color: var(--primary);
}
</style>
