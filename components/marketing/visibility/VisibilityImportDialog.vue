<template>
  <Dialog :open="open" @update:open="$emit('update:open', $event)">
    <DialogContent class="max-h-[85vh] overflow-y-auto sm:max-w-xl" data-testid="visibility-import-dialog">
      <DialogHeader>
        <DialogTitle>Import prompts</DialogTitle>
        <DialogDescription>
          Paste one prompt per line, or a CSV file with the columns prompt, tags, locale and active. Separate several
          tags with a semicolon.
        </DialogDescription>
      </DialogHeader>

      <div v-if="result" class="space-y-3 text-sm" data-testid="visibility-import-result">
        <p>
          {{ result.added }} {{ result.added === 1 ? 'prompt' : 'prompts' }} added<span v-if="result.paused"
            >, {{ result.paused }} of them paused because {{ maxActive }} prompts are already active</span
          >.
        </p>
        <template v-if="result.skipped.length">
          <p class="font-medium">Skipped rows</p>
          <ul class="max-h-60 divide-y overflow-y-auto">
            <li v-for="row in result.skipped" :key="row.row" class="py-2">
              <span class="text-muted-foreground">Row {{ row.row }}:</span> {{ row.reason }}
              <span v-if="row.text" class="block truncate text-xs text-muted-foreground">{{ row.text }}</span>
            </li>
          </ul>
        </template>
      </div>

      <div v-else class="space-y-3">
        <Textarea
          v-model="csv"
          rows="8"
          class="max-h-72 font-mono text-xs"
          aria-label="Prompts to import"
          :placeholder="example"
          data-testid="visibility-import-text"
        />
        <input
          ref="file"
          type="file"
          accept=".csv,.txt,text/csv,text/plain"
          class="hidden"
          data-testid="visibility-import-file"
          @change="readFile"
        />
        <Button type="button" variant="outline" size="sm" class="gap-2" @click="$refs.file.click()">
          <Icon name="lucide:file-up" class="h-4 w-4" />
          Choose a file
        </Button>
        <p v-if="error" class="text-sm text-destructive" role="alert">{{ error }}</p>
      </div>

      <DialogFooter>
        <Button v-if="result" @click="$emit('update:open', false)">Done</Button>
        <Button v-else :disabled="saving || !csv.trim()" data-testid="visibility-import-submit" @click="submit">
          {{ saving ? 'Importing…' : 'Import' }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script>
import { apiErrorMessage } from '~/lib/api-error'

const MAX_FILE_BYTES = 500_000

export default {
  name: 'VisibilityImportDialog',
  props: {
    open: { type: Boolean, default: false },
    /** `/api/marketing/projects/<id>/visibility` */
    api: { type: String, required: true },
    maxActive: { type: Number, required: true },
  },
  emits: ['update:open', 'imported'],
  data() {
    return {
      csv: '',
      error: null,
      saving: false,
      result: null,
      example: 'prompt,tags\nWhat is the best tool for collecting feedback?,feedback;awareness',
    }
  },
  watch: {
    open(value) {
      if (value) Object.assign(this, { csv: '', error: null, result: null })
    },
  },
  methods: {
    async readFile(event) {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (!file) return
      if (file.size > MAX_FILE_BYTES) {
        this.error = 'This file is too large. The limit is 500 KB.'
        return
      }
      this.error = null
      const bytes = await file.arrayBuffer()
      // Excel on Windows still saves plain "CSV" in windows-1252.
      try {
        this.csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        this.csv = new TextDecoder('windows-1252').decode(bytes)
      }
    },
    async submit() {
      this.saving = true
      this.error = null
      try {
        const response = await $fetch(`${this.api}/prompts/import`, { method: 'POST', body: { csv: this.csv } })
        this.result = response.data
        this.$emit('imported', response.data.prompts)
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not import the prompts')
      } finally {
        this.saving = false
      }
    },
  },
}
</script>
