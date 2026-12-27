<template>
  <Dialog :open="open" @update:open="$emit('update:open', $event)">
    <DialogContent class="max-h-[85vh] overflow-y-auto sm:max-w-md" data-testid="visibility-tags-dialog">
      <DialogHeader>
        <DialogTitle>Manage tags</DialogTitle>
        <DialogDescription>Renaming a tag to one that already exists merges the two.</DialogDescription>
      </DialogHeader>
      <p v-if="!tags.length" class="text-sm text-muted-foreground">No tags yet.</p>
      <ul v-else class="divide-y">
        <li v-for="tag in tags" :key="tag.name" class="flex items-center gap-2 py-2" data-testid="visibility-tag-row">
          <form v-if="editing === tag.name" class="flex min-w-0 flex-1 gap-2" @submit.prevent="rename(tag)">
            <Input v-model="name" :maxlength="maxLength" :aria-label="`New name for ${tag.name}`" />
            <Button type="submit" size="sm" :disabled="saving || !name.trim()">Save</Button>
            <Button type="button" size="sm" variant="ghost" @click="editing = null">Cancel</Button>
          </form>
          <template v-else>
            <span class="h-2 w-2 shrink-0 rounded-full" :style="{ backgroundColor: tagColor(tag.name) }" />
            <span class="min-w-0 flex-1 truncate text-sm">{{ tag.name }}</span>
            <span class="text-xs text-muted-foreground">
              {{ tag.prompts }} {{ tag.prompts === 1 ? 'prompt' : 'prompts' }}
            </span>
            <Button size="sm" variant="ghost" :aria-label="`Rename ${tag.name}`" @click="startEdit(tag)">
              <Icon name="lucide:pencil" class="h-4 w-4" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              :aria-label="`Delete ${tag.name}`"
              :disabled="saving"
              @click="remove(tag)"
            >
              <Icon name="lucide:trash-2" class="h-4 w-4" />
            </Button>
          </template>
        </li>
      </ul>
    </DialogContent>
  </Dialog>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { TAG_MAX_LENGTH, tagColor } from '~/lib/visibility-prompts'

export default {
  name: 'VisibilityTagsDialog',
  props: {
    open: { type: Boolean, default: false },
    /** `/api/marketing/projects/<id>/visibility` */
    api: { type: String, required: true },
    /** [{ name, prompts }] */
    tags: { type: Array, required: true },
  },
  emits: ['update:open', 'changed'],
  data() {
    return { editing: null, name: '', saving: false, maxLength: TAG_MAX_LENGTH }
  },
  watch: {
    open() {
      this.editing = null
    },
  },
  methods: {
    tagColor,
    startEdit(tag) {
      this.editing = tag.name
      this.name = tag.name
    },
    async rename(tag) {
      const saved = await this.save(tag, { method: 'PUT', body: { name: this.name } }, 'Could not rename the tag')
      if (saved) this.editing = null
    },
    async remove(tag) {
      const count = `${tag.prompts} ${tag.prompts === 1 ? 'prompt' : 'prompts'}`
      if (!window.confirm(`Remove the tag "${tag.name}" from ${count}? The prompts stay.`)) return
      await this.save(tag, { method: 'DELETE' }, 'Could not delete the tag')
    },
    async save(tag, options, failure) {
      this.saving = true
      try {
        await $fetch(`${this.api}/tags/${encodeURIComponent(tag.name)}`, options)
        this.$emit('changed')
        return true
      } catch (err) {
        toast.error(apiErrorMessage(err, failure))
        return false
      } finally {
        this.saving = false
      }
    },
  },
}
</script>
