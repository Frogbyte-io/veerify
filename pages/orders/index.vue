<template>
  <PageContainer width="full" data-testid="orders-page">
    <PageHeader title="Orders" :description="subtitle">
      <template v-if="!isAll" #actions>
        <Button variant="outline" size="icon" as-child>
          <NuxtLink to="/orders/settings" title="Orders settings" data-testid="orders-settings-link">
            <Icon name="lucide:settings" class="h-4 w-4" />
            <span class="sr-only">Orders settings</span>
          </NuxtLink>
        </Button>
      </template>
    </PageHeader>

    <div v-if="isLoading" class="space-y-3">
      <Skeleton class="h-[76px] w-full" />
      <Skeleton class="h-9 w-full" />
      <Skeleton v-for="n in 6" :key="n" class="h-10 w-full" />
    </div>

    <div v-else-if="noProject" class="rounded-lg border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
      Orders works in a project. Create one under Workspace settings first.
    </div>

    <ToolSwitchedOff v-else-if="disabled" tool="Orders" icon="lucide:shopping-cart" :is-admin="isAdmin" />

    <div v-else-if="error" class="rounded-lg border bg-card px-4 py-10 text-center text-sm" data-testid="orders-error">
      <p class="text-destructive">{{ error }}</p>
      <Button variant="outline" size="sm" class="mt-3" @click="load()">Try again</Button>
    </div>

    <div v-else class="flex min-w-0 flex-col gap-3">
      <OrderCapture
        ref="capture"
        :projects="captureProjects"
        :default-project-id="defaultProjectId"
        :people="people"
        :addresses="addresses"
        :payers="payers"
        :defaults="defaults"
        :items="items"
        :me-id="meId"
        :on-add="addItem"
      />

      <!-- Tabs, search, filters, sort, columns -->
      <div class="flex flex-wrap items-end gap-x-4 gap-y-2">
        <div class="-mb-px flex gap-0.5 overflow-x-auto" role="tablist" aria-label="Status">
          <button
            v-for="tab in tabs"
            :key="tab.key"
            type="button"
            role="tab"
            :aria-selected="filter.tab === tab.key"
            :class="[
              'inline-flex h-8 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-[13px]',
              filter.tab === tab.key
                ? 'border-foreground font-medium text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            ]"
            :data-testid="`orders-tab-${tab.key}`"
            @click="filter.tab = tab.key"
          >
            {{ tab.label }}<span class="text-xs text-muted-foreground">{{ tab.count }}</span>
          </button>
        </div>
        <div class="ml-auto flex flex-wrap items-center gap-1.5 pb-1">
          <div class="relative">
            <Icon
              name="lucide:search"
              class="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              v-model="filter.query"
              placeholder="Search"
              class="h-7 w-36 pl-7 text-[13px] sm:w-44"
              aria-label="Search items"
              data-testid="orders-search"
            />
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button
                variant="outline"
                size="sm"
                :class="['h-7 text-[13px]', filter.flag === 'all' ? 'border-dashed font-normal' : '']"
                data-testid="orders-filter-flag"
              >
                {{ flagLabel }}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup v-model="filter.flag">
                <DropdownMenuRadioItem value="all">Any flag</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="needed">Needed</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="nice">Nice to have</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu v-if="storeOptions.length > 1">
            <DropdownMenuTrigger as-child>
              <Button
                variant="outline"
                size="sm"
                :class="['h-7 text-[13px]', filter.stores.length ? '' : 'border-dashed font-normal']"
                data-testid="orders-filter-store"
              >
                {{ storeFilterLabel }}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Stores</DropdownMenuLabel>
              <DropdownMenuCheckboxItem
                v-for="store in storeOptions"
                :key="store.key"
                :model-value="filter.stores.includes(store.key)"
                @select.prevent
                @update:model-value="toggleIn(filter.stores, store.key)"
              >
                {{ store.label }}
                <span class="ml-auto pl-4 text-xs text-muted-foreground">{{ store.count }}</span>
              </DropdownMenuCheckboxItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu v-if="projects.length > 1">
            <DropdownMenuTrigger as-child>
              <Button
                variant="outline"
                size="sm"
                :class="['h-7 text-[13px]', filter.projectIds.length ? '' : 'border-dashed font-normal']"
                data-testid="orders-filter-project"
              >
                {{ projectFilterLabel }}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Projects</DropdownMenuLabel>
              <DropdownMenuCheckboxItem
                v-for="item in projects"
                :key="item.id"
                :model-value="filter.projectIds.includes(item.id)"
                @select.prevent
                @update:model-value="toggleIn(filter.projectIds, item.id)"
              >
                {{ item.name }}
              </DropdownMenuCheckboxItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <span class="mx-1 hidden h-4 w-px bg-border sm:block" />
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button variant="outline" size="sm" class="h-7 text-[13px]" data-testid="orders-sort">
                <Icon name="lucide:arrow-down-wide-narrow" class="mr-1 h-3.5 w-3.5" />
                {{ sortLabel }}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" class="w-60">
              <DropdownMenuLabel>Sort by</DropdownMenuLabel>
              <DropdownMenuRadioGroup :model-value="prefs.sort" @update:model-value="setPref('sort', $event)">
                <DropdownMenuRadioItem
                  v-for="sort in sorts"
                  :key="sort.key"
                  :value="sort.key"
                  :data-testid="`orders-sort-${sort.key}`"
                >
                  {{ sort.label }}
                  <span v-if="sort.hint" class="ml-auto pl-3 text-xs text-muted-foreground">{{ sort.hint }}</span>
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button
                variant="outline"
                size="sm"
                class="hidden h-7 text-[13px] lg:inline-flex"
                data-testid="orders-show"
              >
                <Icon name="lucide:eye" class="mr-1 h-3.5 w-3.5" />
                Show
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" class="w-60">
              <DropdownMenuLabel>Columns</DropdownMenuLabel>
              <DropdownMenuCheckboxItem
                v-for="column in columnOptions"
                :key="column.key"
                :model-value="column.on"
                :disabled="column.locked"
                :data-testid="`orders-column-${column.key}`"
                @select.prevent
                @update:model-value="toggleColumn(column.key)"
              >
                {{ column.label }}
                <span v-if="column.hint" class="ml-auto pl-3 text-xs text-muted-foreground">{{ column.hint }}</span>
              </DropdownMenuCheckboxItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Rows</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                :model-value="prefs.compact ? 'compact' : 'comfortable'"
                @update:model-value="setPref('compact', $event === 'compact')"
              >
                <DropdownMenuRadioItem value="comfortable" @select.prevent>Comfortable</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="compact" @select.prevent>Compact</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem
                :model-value="prefs.pane"
                data-testid="orders-pref-pane"
                @select.prevent
                @update:model-value="setPref('pane', $event)"
              >
                Open items in a side pane
              </DropdownMenuCheckboxItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div
        class="-mx-4 flex min-w-0 items-start gap-0 border-y bg-card sm:-mx-6 lg:mx-0 lg:min-h-[420px] lg:rounded-lg lg:border"
      >
        <!-- The list -->
        <div class="min-w-0 flex-1">
          <div
            v-if="checkedItems.length"
            class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-primary/5 px-3 py-2 text-[13px] max-lg:fixed max-lg:inset-x-0 max-lg:bottom-(--mobile-tab-bar-offset,0px) max-lg:z-30 max-lg:border-t max-lg:bg-card max-lg:shadow-lg"
            data-testid="orders-selection-bar"
          >
            <span class="font-semibold">{{ checkedItems.length }} selected</span>
            <span class="font-mono tabular-nums">{{ checkedTotal }}</span>
            <span class="hidden truncate text-muted-foreground sm:inline">{{ checkedStores }}</span>
            <div class="ml-auto flex gap-1.5">
              <Button variant="ghost" size="sm" class="h-7" data-testid="orders-clear-selection" @click="clearChecked">
                Clear
              </Button>
              <template v-if="checkedWanted.length">
                <Button
                  variant="outline"
                  size="sm"
                  class="h-7"
                  data-testid="orders-mark-ordered"
                  @click="askOrdered(checkedWanted)"
                >
                  Mark ordered…
                </Button>
                <Button size="sm" class="h-7" data-testid="orders-add-to-cart" @click="cartItems = checkedWanted">
                  <Icon name="lucide:shopping-cart" class="mr-1 h-3.5 w-3.5" />
                  Add to cart
                </Button>
              </template>
              <Button
                v-else-if="checkedItems.every((item) => item.status === 'ordered')"
                size="sm"
                class="h-7"
                @click="
                  bulk(
                    checkedItems.map((item) => item.id),
                    'received'
                  )
                "
              >
                Received
              </Button>
            </div>
          </div>

          <!-- Wide screens: a table -->
          <div v-if="!isCompact" class="overflow-x-auto">
            <div class="w-full min-w-max" role="grid" aria-label="Order items" aria-multiselectable="true">
              <div
                class="grid min-h-[34px] items-center border-b text-xs font-medium text-muted-foreground"
                :style="{ gridTemplateColumns: gridColumns }"
                role="row"
              >
                <span class="px-2.5" role="columnheader">
                  <Checkbox
                    :model-value="allChecked ? true : someChecked ? 'indeterminate' : false"
                    aria-label="Select all"
                    data-testid="orders-select-all"
                    @update:model-value="toggleAll"
                  />
                </span>
                <span
                  v-for="column in visibleColumns"
                  :key="column.key"
                  :class="['truncate px-2.5', column.align === 'right' ? 'text-right' : '']"
                  role="columnheader"
                  >{{ column.label }}</span
                >
              </div>
              <div
                v-for="(row, index) in rows"
                :key="row.item.id"
                :class="[
                  'group grid cursor-default items-center border-b text-[13px] outline-none select-none last:border-b-0',
                  prefs.compact ? 'min-h-8' : 'min-h-10',
                  row.runStart && index > 0 ? 'border-t border-t-input' : '',
                  row.item.id === selectedId && paneOpen
                    ? 'bg-primary/7'
                    : row.checked
                      ? 'bg-primary/4'
                      : 'hover:bg-muted/45',
                  row.item.id === lastAddedId ? 'shadow-[inset_3px_0_0_var(--primary)]' : '',
                  row.item.id === focusId ? 'ring-1 ring-ring/50 ring-inset' : '',
                ]"
                :style="{ gridTemplateColumns: gridColumns }"
                role="row"
                :aria-selected="row.checked"
                :tabindex="row.item.id === focusId ? 0 : -1"
                :data-testid="`orders-row-${row.item.id}`"
                @click="onRowClick($event, row.item, index)"
                @dblclick="openItem(row.item)"
              >
                <span class="px-2.5" @click.stop="onCheckClick($event, row.item, index)">
                  <Checkbox
                    :model-value="row.checked"
                    :aria-label="`Select ${row.item.name}`"
                    class="pointer-events-none"
                    tabindex="-1"
                  />
                </span>
                <template v-for="column in visibleColumns" :key="column.key">
                  <span v-if="column.key === 'store'" class="flex min-w-0 items-center gap-1.5 px-2.5">
                    <OrderStoreBadge :store-key="row.item.storeKey" :dim="row.inRun" />
                    <span :class="['truncate', row.inRun ? 'text-muted-foreground/70' : '']">{{ row.store }}</span>
                  </span>
                  <span v-else-if="column.key === 'item'" class="flex min-w-0 items-center gap-1.5 px-2.5">
                    <span class="truncate font-medium">{{ row.item.name }}</span>
                    <Badge v-if="row.item.id === lastAddedId" variant="info">Just added</Badge>
                    <Badge v-if="row.item.unitPriceMinor == null" variant="warning">No price</Badge>
                  </span>
                  <span
                    v-else-if="column.key === 'quantity'"
                    class="px-2.5 text-right font-mono text-muted-foreground tabular-nums"
                  >
                    ×{{ row.item.quantity }}
                  </span>
                  <span v-else-if="column.key === 'price'" class="px-2.5 text-right font-mono tabular-nums">{{
                    row.price
                  }}</span>
                  <span v-else-if="column.key === 'flag'" class="px-2.5">
                    <button
                      type="button"
                      class="rounded-md"
                      title="Click to switch"
                      :data-testid="`orders-flag-${row.item.id}`"
                      @click.stop="saveItem(row.item, { needed: !row.item.needed })"
                    >
                      <Badge :variant="row.item.needed ? 'warning' : 'muted'">{{
                        row.item.needed ? 'Needed' : 'Nice to have'
                      }}</Badge>
                    </button>
                  </span>
                  <span v-else-if="column.key === 'project'" class="truncate px-2.5 text-muted-foreground">{{
                    row.project
                  }}</span>
                  <span v-else-if="column.key === 'for'" class="truncate px-2.5">
                    <span v-if="row.item.forLabel" class="rounded border px-1.5 py-0.5 font-mono text-xs">{{
                      row.item.forLabel
                    }}</span>
                    <span v-else class="text-muted-foreground">—</span>
                  </span>
                  <span v-else-if="column.key === 'address'" class="truncate px-2.5">{{ row.address }}</span>
                  <span v-else-if="column.key === 'payer'" class="truncate px-2.5">{{ row.payer }}</span>
                  <span v-else-if="column.key === 'requestedBy'" class="truncate px-2.5 text-muted-foreground">{{
                    row.requestedBy
                  }}</span>
                  <span
                    v-else-if="column.key === 'waiting'"
                    :class="[
                      'px-2.5 text-right font-mono tabular-nums',
                      row.waitingLong ? 'font-medium text-warning' : 'text-muted-foreground',
                    ]"
                    >{{ row.waiting }}</span
                  >
                  <span v-else-if="column.key === 'status'" class="truncate px-2.5">
                    <Badge v-if="row.status.variant" :variant="row.status.variant">{{ row.status.label }}</Badge>
                    <span v-else class="text-muted-foreground">{{ row.status.label }}</span>
                  </span>
                </template>
              </div>
            </div>
          </div>

          <!-- Phones and tablets: rows with a large checkbox -->
          <ul v-else class="divide-y" aria-label="Order items" data-testid="orders-mobile-list">
            <li
              v-for="(row, index) in rows"
              :key="row.item.id"
              :class="[
                'flex min-h-[60px] items-center gap-1 pr-4 sm:pl-2 sm:pr-6',
                row.checked ? 'bg-primary/5' : '',
                row.runStart && index > 0 ? 'border-t-input' : '',
              ]"
              :data-testid="`orders-row-${row.item.id}`"
            >
              <button
                type="button"
                class="grid h-11 w-11 shrink-0 place-items-center"
                :aria-label="`Select ${row.item.name}`"
                @click="toggleChecked(row.item.id, index)"
              >
                <Checkbox :model-value="row.checked" class="pointer-events-none h-[18px] w-[18px]" tabindex="-1" />
              </button>
              <button
                type="button"
                class="flex min-w-0 flex-1 items-center gap-3 py-2 text-left"
                @click="openItem(row.item)"
              >
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-sm font-medium">{{ row.item.name }}</span>
                  <span class="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                    <OrderStoreBadge :store-key="row.item.storeKey" small />
                    <span class="truncate">{{ row.store }}</span>
                    <Badge v-if="row.item.needed" variant="warning" class="h-[18px] px-1 text-[11px]">Needed</Badge>
                    <Badge v-if="row.status.variant" :variant="row.status.variant" class="h-[18px] px-1 text-[11px]">{{
                      row.status.label
                    }}</Badge>
                    <span class="shrink-0">×{{ row.item.quantity }}</span>
                  </span>
                </span>
                <span class="shrink-0 font-mono text-[13px] tabular-nums">{{ row.price }}</span>
              </button>
            </li>
          </ul>

          <div
            v-if="rows.length === 0"
            class="px-4 py-12 text-center text-sm text-muted-foreground"
            data-testid="orders-empty"
          >
            <template v-if="items.length === 0">
              Nothing on the list yet. Paste a product link above to add the first item.
            </template>
            <template v-else>
              Nothing matches these filters.
              <Button variant="outline" size="sm" class="ml-2 h-7" @click="resetFilters">Clear filters</Button>
            </template>
          </div>

          <div
            v-if="rows.length"
            class="flex flex-wrap gap-x-4 gap-y-1 border-t px-3 py-2 text-xs text-muted-foreground"
            :class="checkedItems.length ? 'max-lg:mb-14' : ''"
          >
            <span
              >{{ rows.length }} {{ rows.length === 1 ? 'item' : 'items'
              }}<template v-if="prefs.sort === 'store'"> · sorted by store, Needed first in each</template></span
            >
            <span class="ml-auto hidden lg:inline"
              >Click opens · Ctrl/⌘-click or Space selects · Shift-click selects a range · ↑ ↓ move</span
            >
          </div>
        </div>

        <!-- Docked pane (wide screens) -->
        <aside
          v-if="paneOpen"
          class="sticky top-4 h-[calc(100dvh-7rem)] max-h-[860px] w-[380px] shrink-0 overflow-hidden rounded-r-lg border-l"
          aria-label="Item"
        >
          <OrderItemPane
            :item="selectedItem"
            :position="panePosition"
            :projects="projects"
            :people="people"
            :addresses="addresses"
            :payers="payers"
            :defaults="defaults"
            :me-id="meId"
            :order="selectedOrder"
            :siblings="selectedSiblings"
            :live-tracking="liveTracking"
            :on-save="saveItem"
            @close="selectedId = null"
            @step="stepSelection"
            @action="paneAction"
            @refreshed="replaceItem"
            @changed="refresh"
          />
        </aside>
      </div>
    </div>

    <!-- Phones: the item in a sheet -->
    <Sheet :open="sheetOpen" @update:open="(value) => !value && (selectedId = null)">
      <SheetContent
        :side="isCompact ? 'bottom' : 'right'"
        :class="isCompact ? 'h-[92dvh] gap-0 p-0' : 'w-[420px] gap-0 p-0 sm:max-w-[420px]'"
        :show-close-button="false"
      >
        <SheetTitle class="sr-only">{{ selectedItem?.name || 'Item' }}</SheetTitle>
        <OrderItemPane
          v-if="selectedItem"
          :item="selectedItem"
          :position="panePosition"
          :projects="projects"
          :people="people"
          :addresses="addresses"
          :payers="payers"
          :defaults="defaults"
          :me-id="meId"
          :order="selectedOrder"
          :siblings="selectedSiblings"
          :live-tracking="liveTracking"
          :on-save="saveItem"
          @close="selectedId = null"
          @step="stepSelection"
          @action="paneAction"
          @refreshed="replaceItem"
          @changed="refresh"
        />
      </SheetContent>
    </Sheet>

    <OrdersCartDialog
      :items="cartItems"
      :addresses="addresses"
      :payers="payers"
      @close="cartItems = []"
      @claim="(ids) => bulk(ids, 'claim')"
      @ordered="cartToOrdered"
    />
    <OrdersMarkOrderedDialog
      :items="orderingItems"
      :saving="markingOrdered"
      @close="orderingItems = []"
      @confirm="confirmOrdered"
    />
  </PageContainer>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { loadActiveProject } from '~/lib/active-project'
import { COMPACT_MEDIA_QUERY } from '~/lib/mobile-shell'
import { isAllProjects, scopeProjectsWithModule } from '~/lib/project-scope'
import { isTypingTarget } from '~/lib/task-pane'
import { itemShipmentStatus, SHIPMENT_STATUS_LABELS, SHIPMENT_STATUS_VARIANTS } from '~/lib/order-tracking'
import {
  ORDER_COLUMNS,
  ORDER_SORTS,
  ORDER_WAITING_LONG_DAYS,
  displayStatus,
  filterOrderItems,
  formatMoney,
  formatTotals,
  ORDER_BULK_MAX,
  lineTotalMinor,
  parseOrderListPrefs,
  sortOrderItems,
  storeName,
  waitingDays,
} from '~/lib/orders'

const PREFS_KEY = 'veerify:orders:list'
const REFRESH_MS = 30_000

export default {
  name: 'OrdersPage',
  data() {
    return {
      isLoading: true,
      loadSeq: 0,
      noProject: false,
      disabled: false,
      error: null,
      isAll: false,
      context: null,
      meId: null,
      items: [],
      orders: [],
      liveTracking: false,
      projects: [],
      addresses: [],
      payers: [],
      people: [],
      defaults: {},
      filter: { tab: 'wanted', flag: 'all', projectIds: [], stores: [], query: '' },
      prefs: parseOrderListPrefs(null),
      checked: {},
      anchorIndex: null,
      selectedId: null,
      focusId: null,
      lastAddedId: null,
      cartItems: [],
      orderingItems: [],
      markingOrdered: false,
      isCompact: false,
      media: null,
      timer: null,
      now: Date.now(),
    }
  },
  computed: {
    isAdmin() {
      return this.context?.project?.role === 'admin'
    },
    sorts() {
      return ORDER_SORTS
    },
    sortLabel() {
      return `Sort: ${ORDER_SORTS.find((sort) => sort.key === this.prefs.sort)?.label}`
    },
    projectById() {
      return Object.fromEntries(this.projects.map((p) => [p.id, p]))
    },
    personById() {
      return Object.fromEntries(this.people.map((p) => [p.userId, p]))
    },
    captureProjects() {
      return this.projects.map((p) => ({ id: p.id, name: p.name, key: p.key || null }))
    },
    defaultProjectId() {
      if (this.filter.projectIds.length === 1) return this.filter.projectIds[0]
      const active = this.context?.project?.id
      return this.projects.some((p) => p.id === active) ? active : this.projects[0]?.id || null
    },
    sortContext() {
      return {
        projectName: (id) => this.projectById[id]?.name || '',
        personName: (id) => (id ? this.personById[id]?.name || '' : ''),
      }
    },
    visibleItems() {
      return sortOrderItems(
        filterOrderItems(this.items, this.filter, this.sortContext),
        this.prefs.sort,
        this.sortContext
      )
    },
    rows() {
      const list = this.visibleItems
      return list.map((item, index) => {
        const previous = list[index - 1]
        const byStore = this.prefs.sort === 'store'
        const runStart = byStore && (!previous || previous.storeKey !== item.storeKey)
        const status = displayStatus(item)
        const days = waitingDays(item, this.now)
        return {
          item,
          checked: Boolean(this.checked[item.id]),
          runStart,
          inRun: byStore && !runStart,
          store: storeName(item.storeKey),
          price: formatMoney(lineTotalMinor(item), item.currency),
          project: this.projectById[item.projectId]?.name || '',
          address: this.addresses.find((a) => a.id === item.addressId)?.label || '—',
          payer: this.payers.find((p) => p.id === item.payerId)?.name || '—',
          requestedBy: this.personLabel(item.requestedByUserId),
          waiting: item.status === 'wanted' ? (days ? `${days} d` : 'today') : '—',
          waitingLong: item.status === 'wanted' && !item.needed && days >= ORDER_WAITING_LONG_DAYS,
          status: this.statusLabel(item, status),
        }
      })
    },
    tabs() {
      const count = (status) => this.items.filter((item) => item.status === status).length
      return [
        { key: 'wanted', label: 'Wanted', count: count('wanted') },
        { key: 'ordered', label: 'Ordered', count: count('ordered') },
        { key: 'received', label: 'Received', count: count('received') },
        { key: 'all', label: 'All', count: this.items.length },
      ]
    },
    subtitle() {
      const wanted = this.items.filter((item) => item.status === 'wanted')
      if (!wanted.length) return 'Things to buy, sorted by store'
      const stores = new Set(wanted.map((item) => item.storeKey || ''))
      const summary = `${wanted.length} wanted from ${stores.size} ${stores.size === 1 ? 'store' : 'stores'}`
      return wanted.some((item) => item.unitPriceMinor != null) ? `${summary} · about ${formatTotals(wanted)}` : summary
    },
    flagLabel() {
      return { all: '+ Flag', needed: 'Flag: Needed', nice: 'Flag: Nice to have' }[this.filter.flag]
    },
    storeOptions() {
      const counts = new Map()
      for (const item of this.items) counts.set(item.storeKey || '', (counts.get(item.storeKey || '') || 0) + 1)
      return [...counts.entries()]
        .map(([key, count]) => ({ key, label: storeName(key || null), count }))
        .sort((a, b) => a.label.localeCompare(b.label))
    },
    storeFilterLabel() {
      const picked = this.filter.stores
      if (!picked.length) return '+ Store'
      return picked.length === 1 ? `Store: ${storeName(picked[0] || null)}` : `Stores: ${picked.length}`
    },
    projectFilterLabel() {
      const picked = this.filter.projectIds
      if (!picked.length) return '+ Project'
      return picked.length === 1 ? `Project: ${this.projectById[picked[0]]?.name || ''}` : `Projects: ${picked.length}`
    },
    visibleColumns() {
      // With the pane open the list is narrower: the pane shows these, so the list leaves them out.
      const paneShows = this.paneOpen ? ['requestedBy', 'address', 'payer', 'for'] : []
      return ORDER_COLUMNS.filter(
        (column) =>
          column.key === 'item' || (this.prefs.columns.includes(column.key) && !paneShows.includes(column.key))
      )
    },
    columnOptions() {
      return ORDER_COLUMNS.map((column) => ({
        ...column,
        on: column.key === 'item' || this.prefs.columns.includes(column.key),
      }))
    },
    gridColumns() {
      return ['2.5rem', ...this.visibleColumns.map((column) => column.width)].join(' ')
    },
    checkedItems() {
      return this.items.filter((item) => this.checked[item.id])
    },
    checkedWanted() {
      return this.checkedItems.filter((item) => item.status === 'wanted')
    },
    checkedTotal() {
      return formatTotals(this.checkedItems)
    },
    checkedStores() {
      return [...new Set(this.checkedItems.map((item) => storeName(item.storeKey)))].join(', ')
    },
    allChecked() {
      return this.rows.length > 0 && this.rows.every((row) => row.checked)
    },
    someChecked() {
      return this.rows.some((row) => row.checked)
    },
    selectedItem() {
      return this.items.find((item) => item.id === this.selectedId) || null
    },
    orderById() {
      return Object.fromEntries(this.orders.map((order) => [order.id, order]))
    },
    selectedOrder() {
      return this.orderById[this.selectedItem?.orderId] || null
    },
    selectedSiblings() {
      return this.selectedOrder ? this.items.filter((item) => item.orderId === this.selectedOrder.id) : []
    },
    paneOpen() {
      return Boolean(this.selectedItem && this.prefs.pane && !this.isCompact)
    },
    /** Phones, or wide screens with the side pane switched off: the item opens in a sheet. */
    sheetOpen() {
      return Boolean(this.selectedItem && (this.isCompact || !this.prefs.pane))
    },
    panePosition() {
      const index = this.visibleItems.findIndex((item) => item.id === this.selectedId)
      return index >= 0 ? `${index + 1} of ${this.visibleItems.length}` : 'Not in this view'
    },
  },
  watch: {
    '$route.query.item'() {
      this.openLinkedItem()
    },
    filter: {
      deep: true,
      handler() {
        this.anchorIndex = null
      },
    },
  },
  created() {
    useHead({ title: 'Orders' })
  },
  async mounted() {
    this.prefs = this.readPrefs()
    this.media = window.matchMedia(COMPACT_MEDIA_QUERY)
    this.isCompact = this.media.matches
    this.media.addEventListener('change', this.onMedia)
    window.addEventListener('veerify:active-project-changed', this.bootstrap)
    window.addEventListener('keydown', this.onWindowKey)
    document.addEventListener('visibilitychange', this.onVisibility)
    this.timer = setInterval(() => this.refresh(), REFRESH_MS)
    await this.bootstrap()
  },
  beforeUnmount() {
    this.media?.removeEventListener('change', this.onMedia)
    window.removeEventListener('veerify:active-project-changed', this.bootstrap)
    window.removeEventListener('keydown', this.onWindowKey)
    document.removeEventListener('visibilitychange', this.onVisibility)
    if (this.timer) clearInterval(this.timer)
  },
  methods: {
    onMedia(event) {
      this.isCompact = event.matches
    },
    onVisibility() {
      if (document.visibilityState === 'visible') this.refresh()
    },
    readPrefs() {
      try {
        return parseOrderListPrefs(JSON.parse(localStorage.getItem(PREFS_KEY) || 'null'))
      } catch {
        return parseOrderListPrefs(null)
      }
    },
    setPref(key, value) {
      this.prefs = { ...this.prefs, [key]: value }
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs))
      } catch {
        // Storage unavailable: the choice lasts for this visit.
      }
    },
    toggleColumn(key) {
      if (key === 'item') return
      const columns = this.prefs.columns.includes(key)
        ? this.prefs.columns.filter((column) => column !== key)
        : [...this.prefs.columns, key]
      this.setPref('columns', columns)
    },
    toggleIn(list, value) {
      const at = list.indexOf(value)
      if (at >= 0) list.splice(at, 1)
      else list.push(value)
    },
    resetFilters() {
      this.filter = { tab: 'wanted', flag: 'all', projectIds: [], stores: [], query: '' }
    },
    personLabel(userId) {
      if (!userId) return '—'
      const name = this.personById[userId]?.name || '—'
      return name.split(' ')[0]
    },
    statusLabel(item, status) {
      if (status === 'ordering') {
        const who =
          item.claimedByUserId === this.meId
            ? "You're ordering"
            : `${this.personLabel(item.claimedByUserId)} is ordering`
        return { label: who, variant: 'info' }
      }
      if (status === 'ordered') {
        const parcel = itemShipmentStatus(this.orderById[item.orderId]?.shipments || [], item.id)
        if (parcel && parcel !== 'pending')
          return { label: SHIPMENT_STATUS_LABELS[parcel], variant: SHIPMENT_STATUS_VARIANTS[parcel] }
        return { label: item.orderNumber ? `Ordered ${item.orderNumber}` : 'Ordered', variant: 'success' }
      }
      if (status === 'received') return { label: 'Received', variant: 'muted' }
      return { label: 'Wanted', variant: null }
    },

    // Loading
    async bootstrap() {
      const seq = ++this.loadSeq
      this.isLoading = true
      this.error = null
      this.noProject = false
      this.disabled = false
      try {
        const [context, session] = await Promise.all([
          loadActiveProject(),
          $fetch('/api/auth/session').catch(() => null),
        ])
        // A newer project switch took over
        if (seq !== this.loadSeq) return
        this.meId = session?.data?.user?.id || session?.user?.id || null
        if (!context) {
          this.noProject = true
          return
        }
        this.context = context
        this.isAll = isAllProjects(context)
        if (scopeProjectsWithModule(context, 'ordersEnabled').length === 0) {
          this.disabled = true
          return
        }
        await this.load({ initial: true })
        this.openLinkedItem()
      } catch (err) {
        if (seq === this.loadSeq) this.error = apiErrorMessage(err, 'Could not load Orders')
      } finally {
        if (seq === this.loadSeq) this.isLoading = false
      }
    },
    /** Notifications link to `?item=<id>`. */
    openLinkedItem() {
      const item = this.items.find((row) => row.id === this.$route.query.item)
      if (!item) return
      this.filter = { tab: item.status, flag: 'all', projectIds: [], stores: [], query: '' }
      this.openItem(item)
    },
    async load({ initial = false } = {}) {
      if (!initial) this.error = null
      const seq = this.loadSeq
      try {
        const response = await $fetch('/api/orders/items')
        if (seq === this.loadSeq) this.apply(response.data)
      } catch (err) {
        if (seq === this.loadSeq) this.error = apiErrorMessage(err, 'Could not load the order list')
      }
    },
    async refresh() {
      if (this.isLoading || this.error || this.disabled || this.noProject || document.visibilityState !== 'visible')
        return
      const seq = this.loadSeq
      try {
        const response = await $fetch('/api/orders/items')
        // A project switch while this was in flight: its list belongs to the old scope
        if (seq === this.loadSeq) this.apply(response.data)
      } catch {
        // Quiet: the next tick tries again.
      }
    },
    apply(data) {
      this.items = data.items || []
      this.orders = data.orders || []
      this.liveTracking = Boolean(data.liveTracking)
      this.projects = data.projects || []
      // A project filter from another scope would hide everything, with no control to clear it
      const loaded = new Set(this.projects.map((p) => p.id))
      if (this.filter.projectIds.some((id) => !loaded.has(id)))
        this.filter = { ...this.filter, projectIds: this.filter.projectIds.filter((id) => loaded.has(id)) }
      this.addresses = data.addresses || []
      this.payers = data.payers || []
      this.people = (data.people || []).map((p) => ({ userId: p.id, name: p.name, image: p.image }))
      this.defaults = data.defaults || {}
      this.now = Date.now()
      const ids = new Set(this.items.map((item) => item.id))
      this.checked = Object.fromEntries(
        Object.keys(this.checked)
          .filter((id) => ids.has(id))
          .map((id) => [id, true])
      )
      if (this.selectedId && !ids.has(this.selectedId)) this.selectedId = null
    },
    replaceItem(item) {
      const at = this.items.findIndex((row) => row.id === item.id)
      if (at >= 0) this.items.splice(at, 1, item)
      else this.items.push(item)
    },

    // Writes
    async addItem(projectId, body) {
      const response = await $fetch(`/api/orders/projects/${encodeURIComponent(projectId)}/items`, {
        method: 'POST',
        body,
      })
      const item = response.data.item
      this.replaceItem(item)
      this.lastAddedId = item.id
      if (this.filter.tab !== 'wanted' && this.filter.tab !== 'all') this.filter.tab = 'wanted'
      if (!this.isCompact) this.selectedId = item.id
      toast.success(`Added "${item.name.length > 40 ? `${item.name.slice(0, 39)}…` : item.name}"`, {
        action: { label: 'Undo', onClick: () => this.bulk([item.id], 'delete', { quiet: true }) },
      })
    },
    async saveItem(item, patch) {
      const before = { ...item }
      this.replaceItem({ ...item, ...patch })
      try {
        const response = await $fetch(
          `/api/orders/projects/${encodeURIComponent(item.projectId)}/items/${encodeURIComponent(item.id)}`,
          { method: 'PATCH', body: patch }
        )
        this.replaceItem(response.data.item)
        return response.data.item
      } catch (err) {
        this.replaceItem(before)
        throw err
      }
    },
    async bulk(ids, action, { orderNumber = null, quiet = false } = {}) {
      if (!ids.length) return
      try {
        const results = []
        for (let start = 0; start < ids.length; start += ORDER_BULK_MAX) {
          const response = await $fetch('/api/orders/items/bulk', {
            method: 'POST',
            body: { ids: ids.slice(start, start + ORDER_BULK_MAX), action, orderNumber },
          })
          results.push(...(response.data.results || []))
        }
        for (const result of results) {
          if (!result.ok) continue
          if (action === 'delete') {
            this.items = this.items.filter((item) => item.id !== result.id)
          } else if (result.item) {
            this.replaceItem(result.item)
          }
        }
        if (action === 'delete' || action === 'ordered' || action === 'received') {
          const done = new Set(results.filter((r) => r.ok).map((r) => r.id))
          this.checked = Object.fromEntries(
            Object.keys(this.checked)
              .filter((id) => !done.has(id))
              .map((id) => [id, true])
          )
        }
        const failed = results.filter((r) => !r.ok).length
        if (failed) toast.error(`${failed} ${failed === 1 ? 'item was' : 'items were'} not changed`)
        else if (!quiet && action === 'ordered') toast.success(`Marked ${ids.length} ordered`)
        else if (!quiet && action === 'received') toast.success(`Marked ${ids.length} received`)
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not change the items'))
      }
    },
    askOrdered(items) {
      this.orderingItems = items
    },
    cartToOrdered(ids) {
      this.cartItems = []
      this.orderingItems = this.items.filter((item) => ids.includes(item.id))
    },
    async confirmOrdered({ orderNumber, tracking }) {
      this.markingOrdered = true
      try {
        await this.bulk(
          this.orderingItems.map((item) => item.id),
          'ordered',
          { orderNumber }
        )
        const first = tracking && this.items.find((item) => item.orderId && item.id === this.orderingItems[0].id)
        this.orderingItems = []
        if (first) await this.addTracking(first, tracking)
        await this.refresh()
      } finally {
        this.markingOrdered = false
      }
    },
    async addTracking(item, tracking) {
      try {
        await $fetch(`/api/orders/items/${encodeURIComponent(item.id)}/shipments`, {
          method: 'POST',
          body: { tracking },
        })
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Marked ordered, but could not add the tracking number'))
      }
    },
    async paneAction(action) {
      const item = this.selectedItem
      if (!item) return
      if (action === 'cart') this.cartItems = [item]
      else if (action === 'ordered') this.askOrdered([item])
      else if (action === 'delete') {
        this.selectedId = null
        await this.bulk([item.id], 'delete', { quiet: true })
        toast.success('Item deleted')
      } else await this.bulk([item.id], action)
    },

    // Selection: click opens, Ctrl/⌘-click toggles, Shift-click selects a range
    openItem(item) {
      this.selectedId = item.id
      this.focusId = item.id
    },
    toggleChecked(id, index) {
      this.checked = this.checked[id] ? this.without([id]) : { ...this.checked, [id]: true }
      this.anchorIndex = index
    },
    checkRange(index) {
      const from = this.anchorIndex ?? index
      const [start, end] = from < index ? [from, index] : [index, from]
      const next = { ...this.checked }
      for (const row of this.rows.slice(start, end + 1)) next[row.item.id] = true
      this.checked = next
    },
    onRowClick(event, item, index) {
      this.focusId = item.id
      if (event.shiftKey) {
        window.getSelection()?.removeAllRanges()
        this.checkRange(index)
        return
      }
      if (event.ctrlKey || event.metaKey) {
        this.toggleChecked(item.id, index)
        return
      }
      this.selectedId = item.id
    },
    onCheckClick(event, item, index) {
      this.focusId = item.id
      if (event.shiftKey) this.checkRange(index)
      else this.toggleChecked(item.id, index)
    },
    toggleAll(value) {
      const ids = this.rows.map((row) => row.item.id)
      this.checked =
        value === true ? { ...this.checked, ...Object.fromEntries(ids.map((id) => [id, true])) } : this.without(ids)
    },
    /** The checked set without these ids. */
    without(ids) {
      const drop = new Set(ids)
      return Object.fromEntries(
        Object.keys(this.checked)
          .filter((id) => !drop.has(id))
          .map((id) => [id, true])
      )
    },
    clearChecked() {
      this.checked = {}
      this.anchorIndex = null
    },
    stepSelection(step) {
      const list = this.visibleItems
      if (!list.length) return
      const at = list.findIndex((item) => item.id === this.selectedId)
      const next = list[Math.min(list.length - 1, Math.max(0, at < 0 ? 0 : at + step))]
      if (next) {
        this.selectedId = next.id
        this.focusId = next.id
      }
    },
    onWindowKey(event) {
      if (this.isCompact || isTypingTarget(event.target) || event.altKey) return
      if (document.querySelector('[role="dialog"], [role="menu"]')) return
      const list = this.visibleItems
      const at = list.findIndex((item) => item.id === (this.focusId || this.selectedId))
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'j' || event.key === 'k') {
        if (event.ctrlKey || event.metaKey) return
        event.preventDefault()
        const step = event.key === 'ArrowDown' || event.key === 'j' ? 1 : -1
        const next = list[Math.min(list.length - 1, Math.max(0, at < 0 ? 0 : at + step))]
        if (!next) return
        this.focusId = next.id
        if (event.shiftKey) {
          this.checked = { ...this.checked, [next.id]: true }
        } else if (this.paneOpen) this.selectedId = next.id
      } else if (
        (event.key === ' ' || event.key === 'Enter') &&
        event.target?.closest?.('button, a, [role="button"]') &&
        !event.target.closest('[role="grid"]')
      ) {
        // A focused button or link (pane actions) keeps its own Enter and Space
      } else if (event.key === ' ' && at >= 0) {
        event.preventDefault()
        this.toggleChecked(list[at].id, at)
      } else if (event.key === 'Enter' && at >= 0) {
        event.preventDefault()
        this.openItem(list[at])
      } else if (event.key === 'Escape') {
        if (this.selectedId) this.selectedId = null
        else this.clearChecked()
      } else if ((event.key === 'a' || event.key === 'A') && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        this.toggleAll(true)
      } else if (event.key === 'n' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        this.$refs.capture?.focus()
      }
    },
  },
}
</script>
