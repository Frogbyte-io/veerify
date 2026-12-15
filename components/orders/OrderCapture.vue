<template>
  <!-- Quick add: a link is enough; tags like Tasks quick add (#300). Chips show what will be saved. -->
  <!-- Phones and tablets: edge to edge, no card. From lg: a card. -->
  <div
    class="-mx-4 border-y bg-card px-3 py-2 sm:-mx-6 sm:px-5 lg:mx-0 lg:rounded-lg lg:border lg:p-2"
    data-testid="order-capture"
  >
    <form class="flex items-center gap-2" @submit.prevent="submit">
      <Icon
        name="lucide:link"
        class="ml-1.5 hidden h-4 w-4 shrink-0 text-muted-foreground sm:block"
        aria-hidden="true"
      />
      <TaskCaptureInput
        ref="input"
        v-model="text"
        :people="people"
        :projects="captureProjects"
        :placeholder="placeholder"
        :disabled="disabled"
        testid="order-capture-input"
      />
      <Button type="submit" size="sm" :disabled="!canAdd || adding" data-testid="order-capture-add">
        <Spinner v-if="adding" class="h-3.5 w-3.5" />
        Add
      </Button>
    </form>

    <div v-if="hasLine" class="mt-2 flex flex-col gap-1.5 px-1 pb-0.5" data-testid="order-capture-preview">
      <div class="flex flex-wrap items-center gap-1.5 text-xs">
        <span v-if="capture.url" :class="chip">
          <span
            class="grid h-3.5 w-3.5 shrink-0 place-items-center rounded-[3px] text-[8px] font-semibold text-white"
            :style="{ background: storeColor(capture.storeKey) }"
            >{{ storeInitial(capture.storeKey) }}</span
          >
          {{ storeName(capture.storeKey) }}
        </span>
        <span v-if="loadingPreview" :class="[chip, 'text-muted-foreground']" data-testid="order-capture-reading">
          <Spinner class="h-3 w-3" /> Reading the page…
        </span>
        <span v-else-if="itemName" :class="[chip, 'max-w-[22rem] font-medium']" data-testid="order-capture-name">
          {{ itemName }}
        </span>
        <span v-if="!loadingPreview && priceText" :class="[chip, 'font-mono tabular-nums']">{{ priceText }}</span>
        <span
          v-else-if="!loadingPreview"
          :class="[chip, 'border-warning/40 text-warning']"
          data-testid="order-capture-no-price"
        >
          {{ capture.url ? 'No price found, add it after' : 'No price yet' }}
        </span>
        <span v-if="capture.quantity > 1 && !priceText" :class="chip"
          ><span class="text-muted-foreground">Qty</span> ×{{ capture.quantity }}</span
        >
        <button
          type="button"
          :class="[chip, needed ? 'border-warning/40 text-warning' : '', 'cursor-pointer hover:bg-muted']"
          title="Click to switch"
          data-testid="order-capture-flag"
          @click="flagOverride = !needed"
        >
          {{ needed ? 'Needed' : 'Nice to have' }}
        </button>
        <DropdownMenu v-if="projects.length > 1">
          <DropdownMenuTrigger as-child>
            <button type="button" :class="[chip, 'cursor-pointer hover:bg-muted']" data-testid="order-capture-project">
              <span class="text-muted-foreground">Project</span> {{ targetProject?.name || 'Pick one' }}
              <Icon name="lucide:chevron-down" class="h-3 w-3 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem v-for="item in projects" :key="item.id" @click="projectOverride = item.id">
              {{ item.name }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <span v-if="capture.requestedBy && capture.requestedBy.userId !== meId" :class="chip">
          <span class="text-muted-foreground">By</span> {{ capture.requestedBy.name }}
        </span>
        <span v-if="capture.forLabel" :class="[chip, 'font-mono']">
          <span class="font-sans text-muted-foreground">For</span> {{ capture.forLabel }}
        </span>
        <span v-if="addressLabel" :class="[chip, capture.address ? '' : 'border-dashed text-muted-foreground']">
          → {{ addressLabel }}{{ capture.address ? '' : ' (default)' }}
        </span>
        <span v-if="payerLabel" :class="[chip, 'border-dashed text-muted-foreground']">{{ payerLabel }} pays</span>
        <span v-if="capture.unresolved.length" class="text-muted-foreground">
          {{ capture.unresolved.join(', ') }} matched nobody
        </span>
      </div>
      <p v-if="joinsNote" class="text-xs text-muted-foreground" data-testid="order-capture-joins">{{ joinsNote }}</p>
    </div>
    <p v-else class="mt-1.5 hidden px-1 text-xs text-muted-foreground sm:block">
      A link is enough: name, price, picture and store are read from the page. Also:
      <code class="font-mono">x2</code> · <code class="font-mono">!needed</code> ·
      <code class="font-mono">#project</code> · <code class="font-mono">@who</code> ·
      <code class="font-mono">for DECK-42</code> · <code class="font-mono">to office</code>
    </p>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { captureCanAdd, parseOrderCapture } from '~/lib/order-capture'
import { formatMoney, sameCheckout, storeColor, storeInitial, storeName } from '~/lib/orders'

/**
 * Orders quick add. Parses the line (`lib/order-capture.ts`), reads a link's page while typing
 * (`POST /api/orders/link-preview`, after a short pause) and emits `add` with the project and the create body.
 */
export default {
  name: 'OrderCapture',
  props: {
    projects: { type: Array, default: () => [] },
    defaultProjectId: { type: String, default: null },
    people: { type: Array, default: () => [] },
    addresses: { type: Array, default: () => [] },
    payers: { type: Array, default: () => [] },
    defaults: { type: Object, default: () => ({}) },
    items: { type: Array, default: () => [] },
    meId: { type: String, default: null },
    disabled: { type: Boolean, default: false },
    /** Called with `(projectId, body)`; resolves when the item is saved. */
    onAdd: { type: Function, required: true },
  },
  data() {
    return {
      text: '',
      flagOverride: null,
      projectOverride: null,
      preview: null,
      previewUrl: null,
      loadingPreview: false,
      previewTimer: null,
      adding: false,
      chip: 'inline-flex h-6 max-w-[16rem] items-center gap-1 truncate rounded-full border bg-background px-2',
    }
  },
  computed: {
    placeholder() {
      return 'Paste a link or type what you need'
    },
    captureProjects() {
      return this.projects.map((p) => ({ id: p.id, name: p.name, key: p.key || null }))
    },
    capture() {
      return parseOrderCapture(this.text, {
        people: this.people,
        projects: this.captureProjects,
        addresses: this.addresses,
        meId: this.meId,
      })
    },
    hasLine() {
      return Boolean(this.text.trim())
    },
    canAdd() {
      return captureCanAdd(this.capture) && Boolean(this.targetProject)
    },
    needed() {
      if (this.flagOverride !== null) return this.flagOverride
      return this.capture.needed ?? false
    },
    targetProject() {
      const id = this.capture.project?.id || this.projectOverride || this.defaultProjectId || this.projects[0]?.id
      return this.projects.find((p) => p.id === id) || null
    },
    projectDefaults() {
      return (this.targetProject && this.defaults[this.targetProject.id]) || {}
    },
    addressId() {
      return this.capture.address?.id || this.projectDefaults.addressId || null
    },
    payerId() {
      return this.projectDefaults.payerId || null
    },
    addressLabel() {
      return this.addresses.find((a) => a.id === this.addressId)?.label || ''
    },
    payerLabel() {
      return this.payers.find((p) => p.id === this.payerId)?.name || ''
    },
    previewReady() {
      return this.preview && this.previewUrl === this.capture.url
    },
    itemName() {
      if (this.capture.url) return this.previewReady ? this.preview.name : null
      return this.capture.name
    },
    unitPriceMinor() {
      if (this.capture.unitPriceMinor != null) return this.capture.unitPriceMinor
      return this.previewReady ? this.preview.unitPriceMinor : null
    },
    currency() {
      return this.capture.currency || (this.previewReady && this.preview.currency) || 'NOK'
    },
    priceText() {
      if (this.unitPriceMinor == null) return ''
      const total = formatMoney(this.unitPriceMinor * this.capture.quantity, this.currency)
      return this.capture.quantity > 1
        ? `${total} (${this.capture.quantity} × ${formatMoney(this.unitPriceMinor, this.currency)})`
        : total
    },
    joinsNote() {
      if (!this.capture.storeKey) return ''
      const draft = { storeKey: this.capture.storeKey, addressId: this.addressId, payerId: this.payerId }
      const same = this.items.filter((item) => sameCheckout(item, draft))
      const name = storeName(this.capture.storeKey)
      if (!same.length) return `Starts a new ${name} order.`
      const claimed = same.find((item) => item.claimedByUserId && item.claimedByUserId !== this.meId)
      const who = claimed ? this.people.find((p) => p.userId === claimed.claimedByUserId)?.name || 'Someone' : ''
      return `Joins the next ${name} order (${same.length} ${same.length === 1 ? 'item' : 'items'} already).${
        who ? ` ${who} is ordering it right now.` : ''
      }`
    },
  },
  watch: {
    'capture.url'(url) {
      clearTimeout(this.previewTimer)
      if (!url) {
        this.loadingPreview = false
        return
      }
      if (url === this.previewUrl) return
      this.loadingPreview = true
      this.previewTimer = setTimeout(() => this.loadPreview(url), 350)
    },
    text(value) {
      if (!value.trim()) {
        this.flagOverride = null
        this.projectOverride = null
      }
    },
  },
  beforeUnmount() {
    clearTimeout(this.previewTimer)
  },
  methods: {
    formatMoney,
    storeColor,
    storeInitial,
    storeName,
    focus() {
      this.$refs.input?.focus()
    },
    async loadPreview(url) {
      try {
        const response = await $fetch('/api/orders/link-preview', { method: 'POST', body: { url } })
        if (this.capture.url !== url) return
        this.preview = response.data
        this.previewUrl = url
      } catch {
        if (this.capture.url !== url) return
        this.preview = { name: null, unitPriceMinor: null, currency: null, imageUrl: null, fetched: false }
        this.previewUrl = url
      } finally {
        if (this.capture.url === url) this.loadingPreview = false
      }
    },
    async submit() {
      if (!this.canAdd || this.adding) return
      const c = this.capture
      const body = {
        quantity: c.quantity,
        needed: this.needed,
        ...(c.url ? { url: c.url } : { name: c.name }),
        ...(c.note ? { note: c.note } : {}),
        ...(c.forLabel ? { forLabel: c.forLabel } : {}),
        ...(c.address ? { addressId: c.address.id } : {}),
        ...(c.requestedBy ? { requestedByUserId: c.requestedBy.userId } : {}),
        ...(c.unitPriceMinor != null ? { unitPriceMinor: c.unitPriceMinor, currency: c.currency || 'NOK' } : {}),
      }
      // The page was already read for the preview: send what it said instead of reading it again.
      if (c.url && this.previewReady && this.preview.fetched) {
        if (this.preview.name) body.name = this.preview.name
        if (this.preview.imageUrl) body.imageUrl = this.preview.imageUrl
        if (body.unitPriceMinor == null && this.preview.unitPriceMinor != null) {
          body.unitPriceMinor = this.preview.unitPriceMinor
          body.currency = this.preview.currency || 'NOK'
        }
        body.fetchDetails = false
      }
      this.adding = true
      try {
        await this.onAdd(this.targetProject.id, body)
        this.text = ''
        this.preview = null
        this.previewUrl = null
        this.$nextTick(() => this.focus())
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not add the item'))
      } finally {
        this.adding = false
      }
    },
  },
}
</script>
