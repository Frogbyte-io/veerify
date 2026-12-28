<template>
  <Button
    v-if="items.length === 1"
    variant="outline"
    :size="size"
    :disabled="busy"
    data-testid="marketing-export"
    @click="download(items[0].name)"
  >
    <Icon :name="icon" class="mr-2 h-4 w-4" :class="busy && 'animate-spin'" />
    Export CSV
  </Button>
  <DropdownMenu v-else>
    <DropdownMenuTrigger as-child>
      <Button variant="outline" :size="size" :disabled="busy" data-testid="marketing-export">
        <Icon :name="icon" class="mr-2 h-4 w-4" :class="busy && 'animate-spin'" />
        Export CSV
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuItem
        v-for="item in items"
        :key="item.name"
        :data-testid="`marketing-export-${item.name}`"
        @select="download(item.name)"
      >
        {{ item.label }}
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'

/** Downloads Marketing data as CSV, with the filters of the page around it (#64). */
export default {
  name: 'MarketingExportButton',

  props: {
    projectId: { type: String, required: true },
    /** [{ name, label }]: the files (`EXPORTS` in server/services/marketing/exports); one is a plain button */
    items: { type: Array, required: true },
    query: { type: Object, default: () => ({}) },
    size: { type: String, default: 'default' },
  },

  data() {
    return { busy: false }
  },

  computed: {
    icon() {
      return this.busy ? 'lucide:loader-circle' : 'lucide:download'
    },
  },

  methods: {
    async download(name) {
      this.busy = true
      try {
        const response = await $fetch.raw(`/api/marketing/projects/${this.projectId}/exports/${name}`, {
          query: this.query,
          responseType: 'blob',
        })
        const url = URL.createObjectURL(response._data)
        const link = document.createElement('a')
        link.href = url
        link.download = /filename="([^"]+)"/.exec(response.headers.get('content-disposition'))?.[1] ?? `${name}.csv`
        link.click()
        URL.revokeObjectURL(url)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'The export failed. Try again.'))
      } finally {
        this.busy = false
      }
    },
  },
}
</script>
