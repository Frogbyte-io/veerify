<template>
  <PageContainer>
    <PageHeader title="Feedback" :description="headerDescription" data-testid="feedback-page-title">
      <template #actions>
        <!-- Feedback settings are per project, so All projects has no Settings link -->
        <Button v-if="!isAll" variant="outline" size="icon" as-child>
          <NuxtLink to="/feedback/settings" data-testid="feedback-settings-link" title="Feedback settings">
            <Icon name="lucide:settings" class="h-4 w-4" />
            <span class="sr-only">Feedback settings</span>
          </NuxtLink>
        </Button>
        <Button
          variant="outline"
          data-testid="feedback-export-button"
          :disabled="!project || isExporting"
          @click="exportCsv"
        >
          <Icon v-if="isExporting" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
          <Icon v-else name="lucide:download" class="w-4 h-4 mr-2" />
          Export
        </Button>
        <Button data-testid="feedback-add-button" :disabled="!canCreateFeedback" @click="openCreateDialog()">
          <Icon name="lucide:plus" class="w-4 h-4 mr-2" />
          Add Feedback
        </Button>
      </template>
    </PageHeader>

    <!-- Product chips, rendered from the active-project cache so they never push the board down -->
    <div v-if="!isAll && hasMultipleProducts" class="flex flex-wrap items-center gap-x-4">
      <div class="flex flex-wrap items-center gap-2" data-testid="feedback-product-chips">
        <button
          type="button"
          :class="chipClass(!productFilterSlug)"
          data-testid="feedback-product-chip-all"
          @click="setProductFilter('')"
        >
          All products
        </button>
        <button
          v-for="p in products"
          :key="p.id"
          type="button"
          :class="chipClass(productFilterSlug === p.slug)"
          :data-testid="`feedback-product-chip-${p.slug}`"
          @click="setProductFilter(p.slug)"
        >
          {{ p.name }}
        </button>
      </div>
    </div>

    <!-- All projects: narrow to some projects. Mounted as soon as the context is known so the
         restored selection is in place before the first load. -->
    <ProjectScopeChips
      v-if="isAll && scopeProjectList.length > 0"
      :model-value="selectedProjectIds"
      :projects="chipProjects"
      page="feedback"
      module="feedbackEnabled"
      :counts="scopeLoaded ? countsById : null"
      data-testid="feedback-project-chips"
      @update:model-value="onProjectsChange"
    />

    <!-- Loading State -->
    <div v-if="isLoading" data-testid="feedback-loading" class="space-y-5">
      <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div v-for="n in 4" :key="n" class="rounded-lg border bg-card px-3 py-2.5 sm:p-4">
          <div class="flex items-center justify-between">
            <Skeleton class="h-4 w-24" />
            <Skeleton class="h-4 w-4 rounded-full" />
          </div>
          <Skeleton class="mt-2 h-7 w-12" />
        </div>
      </div>
      <Skeleton class="h-8 w-full rounded-md" />
      <div class="divide-y rounded-lg border bg-card">
        <div v-for="n in 3" :key="n" class="px-4 py-3">
          <Skeleton class="mb-2 h-4 w-1/3" />
          <Skeleton class="h-3 w-2/3" />
        </div>
      </div>
    </div>

    <!-- Error State -->
    <div
      v-else-if="error"
      data-testid="feedback-error"
      class="flex flex-col items-center justify-center rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-10 text-center"
    >
      <Icon name="lucide:alert-circle" class="mb-3 h-8 w-8 text-destructive" />
      <h3 class="text-[15px] font-semibold">Failed to load feedback</h3>
      <p class="mt-1 mb-4 max-w-md text-[13px] text-muted-foreground">{{ error }}</p>
      <Button variant="outline" @click="initProjectContext">
        <Icon name="lucide:refresh-cw" class="w-4 h-4 mr-2" />
        Try Again
      </Button>
    </div>

    <!-- Main Content -->
    <div v-else-if="project" class="space-y-5">
      <!-- Stat tiles (single project only: they count the current page's built-in statuses) -->
      <div v-if="!isAll" class="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div class="rounded-lg border bg-card px-3 py-2.5 sm:p-4">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[13px] text-muted-foreground">Total Feedback</span>
            <Icon name="lucide:message-square" class="w-4 h-4 text-muted-foreground" />
          </div>
          <div data-testid="feedback-stat-total" class="mt-0.5 text-xl font-semibold tabular-nums sm:mt-1 sm:text-2xl">
            {{ pagination.total }}
          </div>
        </div>
        <div class="rounded-lg border bg-card px-3 py-2.5 sm:p-4">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[13px] text-muted-foreground">Open</span>
            <Icon name="lucide:clock" class="w-4 h-4 text-warning" />
          </div>
          <div class="mt-0.5 text-xl font-semibold tabular-nums sm:mt-1 sm:text-2xl">{{ statusCounts.open }}</div>
        </div>
        <div class="rounded-lg border bg-card px-3 py-2.5 sm:p-4">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[13px] text-muted-foreground">In Progress</span>
            <Icon name="lucide:play-circle" class="w-4 h-4 text-info" />
          </div>
          <div class="mt-0.5 text-xl font-semibold tabular-nums sm:mt-1 sm:text-2xl">
            {{ statusCounts.in_progress }}
          </div>
        </div>
        <div class="rounded-lg border bg-card px-3 py-2.5 sm:p-4">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[13px] text-muted-foreground">Completed</span>
            <Icon name="lucide:check-circle-2" class="w-4 h-4 text-success" />
          </div>
          <div class="mt-0.5 text-xl font-semibold tabular-nums sm:mt-1 sm:text-2xl">{{ statusCounts.completed }}</div>
        </div>
      </div>

      <!-- Filters Toolbar: sits on the page, no panel of its own -->
      <div class="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
        <div class="flex shrink-0 items-center gap-0.5 rounded-md border bg-muted/50 p-0.5">
          <Button
            data-testid="feedback-view-kanban"
            size="sm"
            :variant="viewMode === 'kanban' ? 'secondary' : 'ghost'"
            class="px-2.5"
            :class="viewMode === 'kanban' ? 'bg-background hover:bg-background' : ''"
            @click="onViewModeChange('kanban')"
          >
            <Icon name="lucide:kanban" class="w-4 h-4 mr-1.5" />
            Board
          </Button>
          <Button
            data-testid="feedback-view-table"
            size="sm"
            :variant="viewMode === 'table' ? 'secondary' : 'ghost'"
            class="px-2.5"
            :class="viewMode === 'table' ? 'bg-background hover:bg-background' : ''"
            @click="onViewModeChange('table')"
          >
            <Icon name="lucide:list" class="w-4 h-4 mr-1.5" />
            List
          </Button>
        </div>

        <!-- Fields shrink rather than push the page sideways (tablets, unfolded foldables) -->
        <div class="grid min-w-0 grid-cols-2 items-center gap-2 w-full sm:flex sm:w-auto sm:flex-1 sm:justify-end">
          <!-- Search and category are always visible in both views -->
          <div class="relative min-w-0 flex-1 sm:max-w-[200px]" :class="{ 'max-sm:col-span-2': !showCategoryFilter }">
            <Icon
              name="lucide:search"
              class="absolute left-2.5 top-2 w-4 h-4 text-muted-foreground pointer-events-none"
            />
            <Input
              v-model="searchQuery"
              data-testid="feedback-search"
              placeholder="Search feedback…"
              class="pl-8 text-sm"
              @input="onSearchInput"
            />
          </div>
          <div v-if="showCategoryFilter" class="relative min-w-0 flex-1 sm:max-w-[180px]">
            <label for="feedback-category-filter" class="sr-only">Filter feedback by category</label>
            <select
              id="feedback-category-filter"
              v-model="categoryFilter"
              data-testid="feedback-category-filter"
              class="w-full h-8 pl-2.5 pr-8 text-sm bg-background border border-input rounded-md appearance-none focus:outline-none focus:ring-2 focus:ring-ring"
              @change="reloadFiltered"
            >
              <option value="">All categories</option>
              <option v-for="category in categories" :key="category.id" :value="category.id">
                {{ category.name }}
              </option>
            </select>
            <Icon
              name="lucide:chevron-down"
              class="absolute right-2.5 top-2 w-4 h-4 text-muted-foreground pointer-events-none"
            />
          </div>
          <!-- Status + Sort — always rendered to preserve toolbar height (not on phones); hidden in kanban view -->
          <div
            class="relative min-w-0 flex-1 sm:max-w-[180px]"
            :class="{ 'invisible pointer-events-none max-sm:hidden': viewMode === 'kanban' }"
          >
            <label for="feedback-status-filter" class="sr-only">Filter feedback by status</label>
            <select
              id="feedback-status-filter"
              v-model="statusFilter"
              data-testid="feedback-status-filter"
              class="w-full h-8 pl-2.5 pr-8 text-sm bg-background border border-input rounded-md appearance-none focus:outline-none focus:ring-2 focus:ring-ring"
              @change="onFilterChange()"
            >
              <option value="">All Statuses</option>
              <template v-if="isAll">
                <option v-for="status in allStatuses" :key="status.value" :value="status.value">
                  {{ status.name }}
                </option>
              </template>
              <template v-else>
                <option value="open">Open</option>
                <option value="in_progress">In Progress</option>
                <option value="planned">Planned</option>
                <option value="completed">Completed</option>
                <option value="closed">Closed</option>
                <option value="declined">Declined</option>
              </template>
            </select>
            <Icon
              name="lucide:chevron-down"
              class="absolute right-2.5 top-2 w-4 h-4 text-muted-foreground pointer-events-none"
            />
          </div>
          <div
            class="relative min-w-0 flex-1 sm:max-w-[180px]"
            :class="{ 'invisible pointer-events-none max-sm:hidden': viewMode === 'kanban' }"
          >
            <label for="feedback-sort-filter" class="sr-only">Sort feedback</label>
            <select
              id="feedback-sort-filter"
              v-model="sortBy"
              data-testid="feedback-sort-filter"
              class="w-full h-8 pl-2.5 pr-8 text-sm bg-background border border-input rounded-md appearance-none focus:outline-none focus:ring-2 focus:ring-ring"
              aria-label="Sort feedback"
              @change="onSortFilterChange"
            >
              <option value="createdAt">Newest</option>
              <option value="voteCount">Most votes</option>
              <option value="updatedAt">Recently updated</option>
              <option value="title">Title</option>
            </select>
            <Icon
              name="lucide:chevron-down"
              class="absolute right-2.5 top-2 w-4 h-4 text-muted-foreground pointer-events-none"
            />
          </div>
        </div>
      </div>

      <!-- Feedback Loading -->
      <div v-if="isFeedbackLoading" class="divide-y rounded-lg border bg-card">
        <div v-for="n in 3" :key="n" class="px-4 py-3">
          <Skeleton class="mb-2 h-4 w-1/3" />
          <Skeleton class="h-3 w-2/3" />
        </div>
      </div>

      <!-- Feedback Error -->
      <div
        v-else-if="feedbackError"
        class="flex flex-col items-center justify-center rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-8 text-center"
      >
        <Icon name="lucide:alert-circle" class="w-6 h-6 text-destructive mb-2" />
        <p class="text-[13px] text-muted-foreground mb-3">{{ feedbackError }}</p>
        <Button variant="outline" size="sm" @click="loadFeedback">
          <Icon name="lucide:refresh-cw" class="w-4 h-4 mr-2" />
          Retry
        </Button>
      </div>

      <!-- Nothing matches the filters -->
      <Empty
        v-else-if="feedbackItems.length === 0 && hasActiveFilters"
        data-testid="feedback-no-matches"
        class="border border-dashed"
      >
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Icon name="lucide:filter-x" class="w-5 h-5" />
          </EmptyMedia>
          <EmptyTitle>
            <h2>No matching feedback</h2>
          </EmptyTitle>
          <EmptyDescription>No feedback matches these filters.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" data-testid="feedback-clear-filters" @click="clearFilters">Clear filters</Button>
        </EmptyContent>
      </Empty>

      <!-- Empty Feedback State -->
      <Empty v-else-if="feedbackItems.length === 0" data-testid="feedback-empty" class="border border-dashed">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Icon name="lucide:message-square-plus" class="w-5 h-5" />
          </EmptyMedia>
          <EmptyTitle>
            <h2>No feedback yet</h2>
          </EmptyTitle>
          <EmptyDescription>Get started by adding your first piece of feedback or feature request.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button @click="openCreateDialog()">
            <Icon name="lucide:plus" class="w-4 h-4 mr-2" />
            Add Feedback
          </Button>
        </EmptyContent>
      </Empty>

      <!-- Feedback Content -->
      <div v-else data-testid="feedback-list" class="space-y-3">
        <template v-if="viewMode === 'kanban'">
          <p
            v-if="kanbanNotice"
            role="status"
            class="rounded-md bg-warning/10 px-3 py-2 text-[13px] text-foreground"
            data-testid="feedback-kanban-notice"
          >
            {{ kanbanNotice }}
          </p>
          <div data-testid="feedback-kanban" class="overflow-x-auto pb-2">
            <div class="flex gap-3 min-w-max">
              <div
                v-for="column in kanbanColumns"
                :key="column.value"
                :data-testid="`feedback-kanban-column-${column.value}`"
                class="w-[300px] shrink-0 flex flex-col rounded-lg bg-muted/40"
              >
                <div class="flex items-center justify-between px-3 pt-2.5 pb-1">
                  <div class="flex min-w-0 items-center gap-2">
                    <Icon :name="column.icon" :class="['w-4 h-4 shrink-0', column.colorClass]" :style="column.style" />
                    <h3 class="truncate text-sm font-semibold">{{ column.label }}</h3>
                    <span v-if="column.only" class="truncate text-xs text-muted-foreground"
                      >· {{ column.only }} only</span
                    >
                  </div>
                  <Badge variant="muted" class="font-mono tabular-nums">{{
                    kanbanData[column.value]?.length ?? 0
                  }}</Badge>
                </div>
                <div class="relative flex-1 min-h-[500px]">
                  <VueDraggable
                    v-model="kanbanData[column.value]"
                    :group="{ name: 'kanban', pull: true, put: true }"
                    :animation="150"
                    ghost-class="opacity-40"
                    chosen-class="shadow-lg"
                    class="p-2 space-y-2 min-h-[500px]"
                    :data-status="column.value"
                    @end="onKanbanDragEnd"
                  >
                    <div
                      v-for="item in kanbanData[column.value]"
                      :key="item.id"
                      class="group cursor-grab rounded-md border bg-card p-3 text-card-foreground transition-colors select-none hover:border-primary/50 active:cursor-grabbing"
                      :style="projectEdgeStyle(item)"
                      @click="$router.push(`/feedback/${item.id}`)"
                      @pointerenter="prewarmFeedbackRoute(item.id)"
                    >
                      <div class="flex items-start justify-between gap-2 mb-1.5">
                        <h4 class="text-sm font-medium leading-tight line-clamp-2">{{ item.title }}</h4>
                        <DropdownMenu>
                          <DropdownMenuTrigger as-child @click.stop>
                            <Button
                              variant="ghost"
                              size="icon"
                              class="h-6 w-6 -mr-1.5 -mt-1 opacity-0 group-hover:opacity-100 transition-opacity"
                            >
                              <Icon name="lucide:more-vertical" class="w-4 h-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <template v-if="productsOf(item).length > 1">
                              <DropdownMenuLabel>Move to product</DropdownMenuLabel>
                              <DropdownMenuItem
                                v-for="p in productsOf(item).filter((prod) => prod.id !== item.productId)"
                                :key="p.id"
                                :data-testid="`feedback-move-${item.id}-${p.slug}`"
                                @click.stop="moveToProduct(item, p.id)"
                              >
                                <Icon name="lucide:arrow-right-left" class="w-4 h-4 mr-2" />
                                {{ p.name }}
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                            </template>
                            <DropdownMenuItem class="text-destructive" @click.stop="confirmDelete(item)">
                              <Icon name="lucide:trash-2" class="w-4 h-4 mr-2" />
                              Delete
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                      <p v-if="item.body" class="text-xs text-muted-foreground mb-3 line-clamp-2">
                        {{ item.body }}
                      </p>
                      <Badge
                        v-if="item.sourceLabel"
                        variant="muted"
                        class="mb-2 gap-1 text-[10px] px-1.5 py-0 font-normal"
                      >
                        <Icon name="lucide:app-window" class="w-3 h-3" />
                        Added from {{ item.sourceLabel }}
                      </Badge>
                      <div class="flex items-center justify-between mt-auto">
                        <div class="flex items-center gap-3 text-xs text-muted-foreground">
                          <div class="flex items-center gap-1 bg-muted px-1.5 py-0.5 rounded-md">
                            <Icon name="lucide:chevron-up" class="w-3 h-3" />
                            <span class="font-medium">{{ item.voteCount }}</span>
                          </div>
                          <div class="flex items-center gap-1">
                            <Icon name="lucide:message-circle" class="w-3 h-3" />
                            <span>{{ item.commentCount }}</span>
                          </div>
                        </div>
                        <div class="flex min-w-0 items-center gap-1">
                          <ProjectTag
                            v-if="isAll && itemProject(item)"
                            :project="itemProject(item)"
                            :suffix="productSuffix(item)"
                            class="max-w-[190px]"
                          />
                          <Badge
                            v-else-if="hasMultipleProducts"
                            variant="muted"
                            class="text-[10px] px-1.5 py-0 font-normal"
                            data-testid="feedback-item-product"
                          >
                            {{ productLabel(item) }}
                          </Badge>
                          <Badge v-if="item.category" variant="outline" class="text-[10px] px-1.5 py-0 font-normal">
                            {{ item.category.name }}
                          </Badge>
                        </div>
                      </div>
                    </div>
                  </VueDraggable>
                  <div
                    v-if="!kanbanData[column.value]?.length"
                    class="absolute inset-0 pointer-events-none flex items-start justify-center p-2"
                  >
                    <div
                      class="h-20 w-full border border-dashed rounded-md flex items-center justify-center text-muted-foreground text-[13px]"
                    >
                      Drop here
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </template>
        <template v-else>
          <div data-testid="feedback-table-wrapper" class="overflow-hidden rounded-lg border bg-card">
            <div class="overflow-x-auto">
              <table data-testid="feedback-table" class="w-full text-sm text-left">
                <thead class="bg-muted/40 text-muted-foreground border-b text-[13px]">
                  <tr>
                    <th
                      class="font-medium h-9 px-3 w-[40%] cursor-pointer select-none hover:text-foreground"
                      @click="onSortBy('title')"
                    >
                      <span class="flex items-center gap-1">
                        Feedback
                        <Icon
                          v-if="sortBy === 'title'"
                          :name="sortOrder === 'asc' ? 'lucide:chevron-up' : 'lucide:chevron-down'"
                          class="w-3 h-3"
                        />
                        <Icon v-else name="lucide:chevrons-up-down" class="w-3 h-3 opacity-30" />
                      </span>
                    </th>
                    <th v-if="hasMultipleProducts" class="font-medium h-9 px-3">Product</th>
                    <th v-if="isAll" class="font-medium h-9 px-3">Project / product</th>
                    <th class="font-medium h-9 px-3">Status</th>
                    <th
                      class="font-medium h-9 px-3 text-right cursor-pointer select-none hover:text-foreground"
                      @click="onSortBy('voteCount')"
                    >
                      <span class="flex items-center justify-end gap-1">
                        Votes
                        <Icon
                          v-if="sortBy === 'voteCount'"
                          :name="sortOrder === 'asc' ? 'lucide:chevron-up' : 'lucide:chevron-down'"
                          class="w-3 h-3"
                        />
                        <Icon v-else name="lucide:chevrons-up-down" class="w-3 h-3 opacity-30" />
                      </span>
                    </th>
                    <th class="font-medium h-9 px-3 text-right">Comments</th>
                    <th v-if="showGithubIssueColumn" class="font-medium h-9 px-3">GitHub</th>
                    <th
                      class="font-medium h-9 px-3 cursor-pointer select-none hover:text-foreground"
                      @click="onSortBy('updatedAt')"
                    >
                      <span class="flex items-center gap-1">
                        Updated
                        <Icon
                          v-if="sortBy === 'updatedAt'"
                          :name="sortOrder === 'asc' ? 'lucide:chevron-up' : 'lucide:chevron-down'"
                          class="w-3 h-3"
                        />
                        <Icon v-else name="lucide:chevrons-up-down" class="w-3 h-3 opacity-30" />
                      </span>
                    </th>
                    <th class="font-medium h-9 px-3 text-right" />
                  </tr>
                </thead>
                <tbody class="divide-y">
                  <tr
                    v-for="item in feedbackItems"
                    :key="item.id"
                    :data-testid="`feedback-item-${item.id}`"
                    class="hover:bg-muted/50 transition-colors group cursor-pointer"
                    @click="$router.push(`/feedback/${item.id}`)"
                  >
                    <td class="px-3 py-2.5 align-top">
                      <NuxtLink
                        :to="`/feedback/${item.id}`"
                        prefetch-on="interaction"
                        class="font-medium text-foreground hover:text-primary transition-colors block"
                      >
                        {{ item.title }}
                      </NuxtLink>
                      <p v-if="item.body" class="text-xs text-muted-foreground mt-1 line-clamp-1">{{ item.body }}</p>
                      <Badge v-if="item.sourceLabel" variant="muted" class="mt-1.5 gap-1 font-normal">
                        <Icon name="lucide:app-window" class="h-3 w-3" />
                        Added from {{ item.sourceLabel }}
                      </Badge>
                    </td>
                    <td v-if="hasMultipleProducts" class="px-3 py-2.5 align-top">
                      <span class="text-muted-foreground" data-testid="feedback-item-product">{{
                        productLabel(item)
                      }}</span>
                    </td>
                    <td v-if="isAll" class="px-3 py-2.5 align-top">
                      <ProjectTag v-if="itemProject(item)" :project="itemProject(item)" :suffix="productSuffix(item)" />
                    </td>
                    <td class="px-3 py-2.5 align-top">
                      <span
                        v-if="isAll"
                        class="inline-flex items-center gap-1.5 text-sm"
                        data-testid="feedback-item-status"
                      >
                        <i class="size-2 shrink-0 rounded-full bg-muted-foreground" :style="statusDotStyle(item)" />
                        {{ itemStatusName(item) }}
                      </span>
                      <Badge v-else :variant="statusBadgeVariant(item.status)" class="font-normal">{{
                        formatStatus(item.status)
                      }}</Badge>
                    </td>
                    <td class="px-3 py-2.5 align-top text-right">
                      <div
                        class="inline-flex items-center justify-end gap-1 bg-muted/50 px-2 py-0.5 rounded-md text-xs font-medium"
                      >
                        <Icon name="lucide:chevron-up" class="w-3 h-3 text-muted-foreground" />
                        {{ item.voteCount }}
                      </div>
                    </td>
                    <td class="px-3 py-2.5 align-top text-right text-muted-foreground tabular-nums">
                      {{ item.commentCount }}
                    </td>
                    <td v-if="showGithubIssueColumn" class="px-3 py-2.5 align-top">
                      <a
                        v-if="item.githubIssue?.issueUrl"
                        :href="item.githubIssue.issueUrl"
                        class="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline bg-primary/10 px-2 py-0.5 rounded-md"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <Icon name="lucide:github" class="w-3 h-3" />
                        #{{ item.githubIssue.issueNumber }}
                      </a>
                      <Button
                        v-else-if="canCreateGithubIssue(item)"
                        size="sm"
                        variant="outline"
                        class="h-7 text-xs px-2"
                        :disabled="isCreatingGithubIssue(item.id)"
                        :title="item.githubPending?.error || undefined"
                        :data-testid="`feedback-table-create-issue-${item.id}`"
                        @click.stop="createGithubIssue(item)"
                      >
                        <Icon
                          v-if="isCreatingGithubIssue(item.id)"
                          name="lucide:loader-2"
                          class="w-3 h-3 mr-1.5 animate-spin"
                        />
                        <Icon v-else name="lucide:plus" class="w-3 h-3 mr-1.5" />
                        {{ githubActionLabel(item) }}
                      </Button>
                      <span
                        v-else-if="item.githubPending"
                        :class="['text-xs', item.githubPending.error ? 'text-destructive' : 'text-muted-foreground']"
                        :title="item.githubPending.error || undefined"
                        :data-testid="`feedback-table-issue-pending-${item.id}`"
                        >{{ item.githubPending.error ? 'GitHub issue failed' : 'Creating on GitHub…' }}</span
                      >
                      <span v-else class="text-muted-foreground text-xs">-</span>
                    </td>
                    <td class="px-3 py-2.5 align-top text-muted-foreground text-xs whitespace-nowrap">
                      {{ formatDate(item.updatedAt) }}
                    </td>
                    <td class="px-3 py-2.5 align-top text-right">
                      <Button
                        variant="ghost"
                        size="icon"
                        class="h-7 w-7 opacity-0 group-hover:opacity-100 transition-opacity text-muted-foreground hover:text-destructive"
                        :data-testid="`feedback-item-delete-${item.id}`"
                        title="Delete feedback"
                        @click.stop="confirmDelete(item)"
                      >
                        <Icon name="lucide:trash-2" class="w-4 h-4" />
                      </Button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </template>

        <!-- Pagination -->
        <div v-if="pagination.totalPages > 1" class="flex items-center justify-between pt-1">
          <div class="text-sm text-muted-foreground">
            Showing page <span class="font-medium text-foreground">{{ pagination.page }}</span> of
            <span class="font-medium text-foreground">{{ pagination.totalPages }}</span>
          </div>
          <div class="flex items-center space-x-2">
            <Button variant="outline" size="sm" :disabled="pagination.page <= 1" @click="goToPage(pagination.page - 1)">
              <Icon name="lucide:chevron-left" class="w-4 h-4 mr-1" />
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              :disabled="pagination.page >= pagination.totalPages"
              @click="goToPage(pagination.page + 1)"
            >
              Next
              <Icon name="lucide:chevron-right" class="w-4 h-4 ml-1" />
            </Button>
          </div>
        </div>
      </div>
    </div>

    <!-- Create Feedback Dialog -->
    <Dialog
      :open="showCreateDialog"
      @update:open="
        (v) => {
          if (!v) closeCreateDialog()
        }
      "
    >
      <DialogContent class="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>
            {{ createDialogStep === 'select-type' ? 'Select Feedback Type' : 'Add Feedback' }}
          </DialogTitle>
          <DialogDescription>
            {{
              createDialogStep === 'select-type'
                ? 'Choose the feedback type first, then add details.'
                : `Create a new feedback item for ${createTarget?.name || 'this project'}.`
            }}
          </DialogDescription>
        </DialogHeader>

        <!-- Step 2: Feedback type picker -->
        <div v-if="createDialogStep === 'select-type'" class="space-y-4 py-2">
          <!-- All projects: say where it goes (project, then product when it has several) -->
          <div v-if="isAll" class="space-y-3" data-testid="feedback-create-destination">
            <div class="space-y-1.5">
              <Label>Project</Label>
              <div class="flex flex-wrap gap-1.5">
                <button
                  v-for="p in scopeProjectList"
                  :key="p.id"
                  type="button"
                  :data-testid="`feedback-create-project-${p.id}`"
                  :aria-pressed="createForm.projectId === p.id"
                  :class="chipClass(createForm.projectId === p.id, 'inline-flex items-center gap-1.5')"
                  @click="selectCreateProject(p.id)"
                >
                  <ProjectBadge :project="p" size="xs" />
                  {{ p.name }}
                </button>
              </div>
              <p class="flex items-center gap-1 text-xs text-muted-foreground">
                <Icon name="lucide:history" class="h-3 w-3" />
                Defaults to the last project you used
              </p>
            </div>
            <div v-if="createProducts.length > 1" class="space-y-1.5">
              <Label>Product</Label>
              <div class="flex flex-wrap gap-1.5">
                <button
                  v-for="prod in createProducts"
                  :key="prod.id"
                  type="button"
                  :data-testid="`feedback-create-product-${prod.slug}`"
                  :aria-pressed="createForm.productId === prod.id"
                  :class="chipClass(createForm.productId === prod.id)"
                  @click="createForm.productId = prod.id"
                >
                  {{ prod.name }}
                </button>
              </div>
            </div>
          </div>
          <div class="divide-y overflow-hidden rounded-lg border">
            <button
              v-for="type in feedbackTypeOptions"
              :key="type.value"
              :data-testid="`feedback-create-type-${type.value}`"
              type="button"
              class="w-full text-left px-3 py-2.5 hover:bg-muted/50 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              @click="selectFeedbackType(type.value)"
            >
              <div class="flex items-start gap-3">
                <Icon :name="type.icon" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <div class="min-w-0">
                  <p class="text-sm font-medium leading-none">{{ type.label }}</p>
                  <p class="mt-1 text-xs text-muted-foreground">{{ type.description }}</p>
                </div>
                <Icon name="lucide:chevron-right" class="ml-auto h-4 w-4 shrink-0 text-muted-foreground" />
              </div>
            </button>
          </div>
        </div>

        <!-- Step 3: Feedback form -->
        <div v-else class="space-y-4 py-4">
          <div
            v-if="selectedFeedbackType"
            class="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-3 py-1.5"
          >
            <div class="flex items-center gap-2 text-sm">
              <Icon :name="selectedFeedbackType.icon" class="w-4 h-4 text-muted-foreground" />
              <span class="font-medium">{{ selectedFeedbackType.label }}</span>
            </div>
            <Button variant="ghost" size="sm" class="h-7 px-2" @click="createDialogStep = 'select-type'">
              Change
            </Button>
          </div>
          <div
            v-if="isAll && createTarget"
            class="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-3 py-1.5"
            data-testid="feedback-create-destination-summary"
          >
            <ProjectTag :project="createTarget" :suffix="createProductSuffix" />
            <Button variant="ghost" size="sm" class="h-7 px-2" @click="createDialogStep = 'select-type'">
              Change
            </Button>
          </div>
          <div v-if="hasMultipleProducts" class="space-y-2">
            <Label for="feedback-product">Product</Label>
            <select
              id="feedback-product"
              v-model="createForm.productId"
              data-testid="feedback-create-product"
              class="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              <option v-for="p in products" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
          </div>
          <div class="space-y-2">
            <Label for="feedback-title">Title</Label>
            <Input
              id="feedback-title"
              v-model="createForm.title"
              data-testid="feedback-create-title"
              placeholder="Brief summary of the feedback"
            />
          </div>
          <div class="space-y-2">
            <Label for="feedback-body">Description</Label>
            <textarea
              id="feedback-body"
              v-model="createForm.body"
              data-testid="feedback-create-body"
              placeholder="Provide details about the feedback"
              rows="4"
              class="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            />
          </div>
          <div v-if="isLoadingDialogCategories" class="space-y-2">
            <Skeleton class="h-4 w-20" />
            <Skeleton class="h-8 w-full" />
          </div>
          <div v-else-if="dialogCategories.length > 0" class="space-y-2">
            <Label for="feedback-category">Category</Label>
            <select
              id="feedback-category"
              v-model="createForm.categoryId"
              data-testid="feedback-create-category"
              class="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              <option :value="null">No category</option>
              <option v-for="cat in dialogCategories" :key="cat.id" :value="cat.id">{{ cat.name }}</option>
            </select>
          </div>
        </div>

        <DialogFooter>
          <Button v-if="createDialogStep === 'fill-form'" variant="ghost" class="mr-auto" @click="createDialogBack">
            <Icon name="lucide:arrow-left" class="w-4 h-4 mr-2" />
            Back
          </Button>
          <Button variant="outline" @click="closeCreateDialog">Cancel</Button>
          <Button
            v-if="createDialogStep === 'fill-form'"
            data-testid="feedback-create-submit"
            :disabled="isCreating || !createForm.title || !createForm.body"
            @click="createFeedback"
          >
            <Icon v-if="isCreating" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
            {{ isAll && createTarget ? `Create in ${createTarget.name}` : 'Add Feedback' }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- Delete Confirmation Dialog -->
    <Dialog :open="showDeleteDialog" @update:open="showDeleteDialog = $event">
      <DialogContent class="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>Delete Feedback</DialogTitle>
          <DialogDescription>
            Are you sure you want to delete "{{ feedbackToDelete?.title }}"? This action cannot be undone.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="showDeleteDialog = false">Cancel</Button>
          <Button
            data-testid="feedback-delete-confirm"
            variant="destructive"
            :disabled="isDeleting"
            @click="deleteFeedback"
          >
            <Icon v-if="isDeleting" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </PageContainer>
</template>

<script>
import { VueDraggable } from 'vue-draggable-plus'
import { toast } from 'vue-sonner'
import { cn } from '~/lib/utils'
import { cachedActiveProject, loadActiveProject } from '~/lib/active-project'
import { clearPageCommands, setPageCommands } from '~/lib/command-palette'
import {
  defaultCreateProjectId,
  mergeScopeStatuses,
  projectStatus,
  readLastFeedbackProject,
  rememberLastFeedbackProject,
} from '~/lib/feedback-scope'
import {
  DEFAULT_FEEDBACK_FILTERS,
  feedbackFiltersKey,
  feedbackFiltersQuery,
  readFeedbackFilters,
} from '~/lib/feedback-filters'
import { findScopeProject, isAllProjects, scopeProjects, scopeProjectsWithModule } from '~/lib/project-scope'

const ACTIVE_PROJECT_CHANGED_EVENT = 'veerify:active-project-changed'

const COLUMN_STYLES = {
  open: { label: 'Open', icon: 'lucide:clock-3', colorClass: 'text-warning' },
  in_progress: { label: 'In Progress', icon: 'lucide:play-circle', colorClass: 'text-info' },
  planned: { label: 'Planned', icon: 'lucide:calendar-range', colorClass: 'text-primary' },
  completed: { label: 'Completed', icon: 'lucide:check-circle-2', colorClass: 'text-success' },
  closed: { label: 'Closed', icon: 'lucide:archive', colorClass: 'text-muted-foreground' },
  declined: { label: 'Declined', icon: 'lucide:x-circle', colorClass: 'text-destructive' },
}
const SINGLE_PROJECT_COLUMNS = ['open', 'in_progress', 'planned', 'completed', 'closed', 'declined']

export default {
  name: 'FeedbackPage',

  components: { VueDraggable },

  beforeRouteLeave() {
    // A search still waiting to be applied must not touch the address of the next page
    if (this.searchTimer) clearTimeout(this.searchTimer)
  },

  data() {
    // Warm navigation: start from the shared active-project cache so the chips and header render at once
    const cached = import.meta.client ? cachedActiveProject() : undefined
    return {
      // Active project (GET /api/projects/active); `context` also carries the scope and its projects
      context: cached || null,
      project: cached?.project || null,
      products: cached?.products || [],

      // All projects: per-project counts, products and statuses (GET /api/feedback/scope)
      scopeData: [],
      scopeLoaded: false,
      scopeReady: false,
      selectedProjectIds: [],
      // Feedback on the GitHub App per project (07C2): `{ mode, connection, appConfigured }`.
      githubApps: {},
      githubApp: null,
      githubAppRequestId: 0,
      githubPendingTimer: null,
      githubPendingChecks: 0,
      feedbackRequestId: 0,
      kanbanNotice: '',

      feedbackItems: [],
      categories: [],
      dialogCategories: [],
      creatingGithubIssueFeedbackIds: [],
      statusCounts: { open: 0, in_progress: 0, completed: 0 },

      isLoading: !(import.meta.client && cachedActiveProject()?.project),
      isFeedbackLoading: false,
      /** Background refreshes (they never change `feedbackRequestId`, which belongs to foreground loads). */
      silentFeedbackRequestId: 0,
      error: null,
      feedbackError: null,

      showCreateDialog: false,
      isCreating: false,
      createDialogStep: 'select-type',
      isLoadingDialogCategories: false,
      feedbackTypeOptions: [
        {
          value: 'feature_request',
          label: 'Feature request',
          icon: 'lucide:lightbulb',
          description: 'Suggest a new feature or enhancement.',
        },
        {
          value: 'bug_report',
          label: 'Bug report',
          icon: 'lucide:bug',
          description: 'Report something that is broken or not working as expected.',
        },
        {
          value: 'improvement',
          label: 'Improvement',
          icon: 'lucide:wrench',
          description: 'Propose improvements to an existing workflow.',
        },
        {
          value: 'question',
          label: 'Question',
          icon: 'lucide:circle-help',
          description: 'Ask for clarification or request additional guidance.',
        },
        {
          value: 'other',
          label: 'Other',
          icon: 'lucide:message-square',
          description: 'Share feedback that does not fit a specific type.',
        },
      ],
      createForm: { title: '', body: '', categoryId: null, productId: '', projectId: '', feedbackType: '' },

      isExporting: false,

      showDeleteDialog: false,
      isDeleting: false,
      feedbackToDelete: null,

      viewMode: (import.meta.client && localStorage.getItem('feedback:viewMode')) || 'kanban',
      // Kept in the address (lib/feedback-filters.ts); `filtersInUrl` is the key of what the page last read or wrote
      statusFilter: '',
      categoryFilter: '',
      sortBy: DEFAULT_FEEDBACK_FILTERS.sortBy,
      sortOrder: DEFAULT_FEEDBACK_FILTERS.sortOrder,
      searchQuery: '',
      filtersInUrl: '',
      searchTimer: null,
      pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },

      kanbanData: {
        open: [],
        in_progress: [],
        planned: [],
        completed: [],
        closed: [],
        declined: [],
      },
      prewarmedFeedbackRoutes: {},
    }
  },

  computed: {
    isAll() {
      return isAllProjects(this.context)
    },
    // Projects with the Feedback tool on (All projects: every one the user can open)
    scopeProjectList() {
      return scopeProjectsWithModule(this.context, 'feedbackEnabled')
    },
    // Every scope project: the chips hint at the ones with Feedback off
    chipProjects() {
      return scopeProjects(this.context)
    },
    // Projects the list shows: the chip selection, else every project with feedback
    viewProjectIds() {
      const selected = this.selectedProjectIds.filter((id) => this.scopeProjectList.some((p) => p.id === id))
      return selected.length > 0 ? selected : this.scopeProjectList.map((p) => p.id)
    },
    viewScopeData() {
      return this.scopeData.filter((p) => this.viewProjectIds.includes(p.id))
    },
    countsById() {
      return Object.fromEntries(this.scopeData.map((p) => [p.id, p.feedbackCount]))
    },
    allStatuses() {
      return mergeScopeStatuses(this.viewScopeData)
    },
    headerDescription() {
      if (!this.isAll) return 'Manage and respond to user feedback and feature requests'
      const n = this.viewProjectIds.length
      return `Feedback from ${n} ${n === 1 ? 'project' : 'projects'}`
    },
    // Product filtering and the product column do not apply in All projects (the project column replaces them)
    hasMultipleProducts() {
      return !this.isAll && this.products.length > 1
    },
    createTarget() {
      if (!this.isAll) return this.project
      return findScopeProject(this.context, this.createForm.projectId)
    },
    createProducts() {
      return this.productsForProject(this.createTarget?.id)
    },
    createProductSuffix() {
      return this.createProducts.length > 1
        ? this.createProducts.find((p) => p.id === this.createForm.productId)?.name || ''
        : ''
    },
    // Current `?product=<slug>` filter; ignored with a single product
    productFilterSlug() {
      const slug = String(this.$route.query.product || '')
      return this.hasMultipleProducts && this.products.some((p) => p.slug === slug) ? slug : ''
    },
    productFilterId() {
      return this.products.find((p) => p.slug === this.productFilterSlug)?.id || ''
    },
    // Categories belong to one project, so All projects has no category filter
    showCategoryFilter() {
      return !this.isAll && this.categories.length > 0
    },
    hasActiveFilters() {
      return Boolean(this.statusFilter || (!this.isAll && this.categoryFilter) || this.searchQuery.trim())
    },
    // The filters the address carries: the board has no status filter or sort of its own
    urlFilters() {
      const table = this.viewMode === 'table'
      return {
        status: table ? this.statusFilter : '',
        categoryId: this.isAll ? '' : this.categoryFilter,
        search: this.searchQuery,
        sortBy: table ? this.sortBy : DEFAULT_FEEDBACK_FILTERS.sortBy,
        sortOrder: table ? this.sortOrder : DEFAULT_FEEDBACK_FILTERS.sortOrder,
      }
    },
    canCreateFeedback() {
      if (this.isAll) return this.scopeProjectList.length > 0 && this.scopeData.length > 0
      return Boolean(this.project) && this.products.length > 0
    },
    showGithubIssueColumn() {
      // Projects whose posts already have (or are getting) an issue keep the column on every page, even while they no
      // longer file new ones; the current page's posts cover an issue filed since the settings loaded.
      if (this.feedbackItems.some((item) => item.githubIssue || item.githubPending)) return true
      const app = (id) => (this.isAll ? this.githubApps[id] : this.githubApp)
      const has = (id) => Boolean(this.githubAppFor({ project: { id } }) || app(id)?.hasIssues)
      if (this.isAll) return this.viewProjectIds.some(has)
      return has(this.project?.id)
    },
    selectedFeedbackType() {
      return this.feedbackTypeOptions.find((type) => type.value === this.createForm.feedbackType) || null
    },
    kanbanColumns() {
      if (!this.isAll) return SINGLE_PROJECT_COLUMNS.map((value) => ({ value, ...COLUMN_STYLES[value] }))
      // All projects: one column per status value; a status only one project has says so
      const several = this.viewScopeData.length > 1
      return this.allStatuses.map((status) => {
        const known = COLUMN_STYLES[status.value]
        const only = several && status.projectIds.length === 1 ? this.projectName(status.projectIds[0]) : ''
        return {
          value: status.value,
          label: status.name,
          icon: known?.icon || 'lucide:circle-dot',
          colorClass: known?.colorClass || 'text-muted-foreground',
          style: !known && status.color ? { color: status.color } : undefined,
          only,
        }
      })
    },
    /** The dialog the "Add feedback" button opens can open now. */
    createReady() {
      return !this.isLoading && !this.error && this.isFeedbackView && this.canCreateFeedback
    },
    /** The palette's New feedback opens this page's dialog instead of reloading the page. */
    paletteCommands() {
      if (!this.createReady) return {}
      return { handlers: { 'feedback.new': { run: () => this.openCreateDialog() } } }
    },
  },

  watch: {
    paletteCommands: {
      handler(commands) {
        setPageCommands(this, commands)
      },
      immediate: true,
    },
    // `?new=1` (the palette's New feedback from another page) opens the dialog once the page can.
    // Immediate: with a warm project cache the page can be ready from its first render.
    createReady: { handler: 'openCreateFromQuery', immediate: true },
    '$route.query.new': 'openCreateFromQuery',
    // The sidebar links to /feedback?product=<slug>: react to query changes while mounted
    productFilterId() {
      if (this.project) this.onFilterScopeChange()
    },
    // Another link to the list (sidebar, Back) while it is open: show what its address says
    '$route.query': 'onRouteQueryChange',
  },

  created() {
    useHead({ title: 'Feedback' })
  },
  async mounted() {
    this.applyRouteFilters()
    if (import.meta.client) {
      window.addEventListener(ACTIVE_PROJECT_CHANGED_EVENT, this.initProjectContext)
    }
    await this.initProjectContext()
  },

  beforeUnmount() {
    clearPageCommands(this)
    if (import.meta.client) {
      window.removeEventListener(ACTIVE_PROJECT_CHANGED_EVENT, this.initProjectContext)
    }
    if (this.searchTimer) clearTimeout(this.searchTimer)
    if (this.githubPendingTimer) clearTimeout(this.githubPendingTimer)
  },

  methods: {
    chipClass(active, extra = '') {
      return cn(
        'inline-flex h-7 items-center rounded-full border px-2.5 text-xs transition-colors',
        active ? 'bg-primary text-primary-foreground border-primary' : 'text-muted-foreground hover:bg-accent',
        extra
      )
    },

    // --- All projects helpers ---

    itemProject(item) {
      return findScopeProject(this.context, item.project?.id)
    },

    projectName(projectId) {
      return findScopeProject(this.context, projectId)?.name || ''
    },

    // The product after the project name, only when that project has several
    productSuffix(item) {
      return (this.itemProject(item)?.productCount ?? 0) > 1 ? item.product?.name || '' : ''
    },

    productsForProject(projectId) {
      if (!this.isAll) return this.products
      return this.scopeData.find((p) => p.id === projectId)?.products || []
    },

    // The products of the item's own project (All projects) or of the active project
    productsOf(item) {
      return this.productsForProject(item.project?.id)
    },

    projectEdgeStyle(item) {
      const color = this.isAll ? this.itemProject(item)?.identity?.color : null
      return color ? { borderLeft: `3px solid ${color}` } : undefined
    },

    // The status as the item's own project names it
    itemStatus(item) {
      return projectStatus(this.scopeData, item.project?.id, item.status)
    },

    itemStatusName(item) {
      return this.itemStatus(item)?.name || this.formatStatus(item.status)
    },

    statusDotStyle(item) {
      const color = this.itemStatus(item)?.color
      return color ? { backgroundColor: color } : undefined
    },

    onProjectsChange(ids) {
      this.selectedProjectIds = ids
      // The chips restore their selection on mount, before the first load
      if (!this.scopeReady) return
      if (this.statusFilter && !this.allStatuses.some((s) => s.value === this.statusFilter)) this.statusFilter = ''
      this.reloadFiltered()
    },

    async loadScopeData() {
      const response = await $fetch('/api/feedback/scope')
      this.scopeData = response?.data?.projects || []
      this.scopeLoaded = true
    },

    productLabel(item) {
      return item.product?.name || this.products.find((p) => p.id === item.productId)?.name || ''
    },

    setProductFilter(slug) {
      const query = { ...this.$route.query }
      if (slug) query.product = slug
      else delete query.product
      this.$router.replace({ query }).catch(() => {})
    },

    openCreateFromQuery() {
      if (!this.createReady || this.$route.query.new !== '1') return
      const query = { ...this.$route.query }
      delete query.new
      this.$router.replace({ query }).catch(() => {})
      this.openCreateDialog()
    },

    /** Takes the filters from the address. A status or a sort only exists in the list, so it opens that. */
    applyRouteFilters() {
      const filters = readFeedbackFilters(this.$route.query)
      this.filtersInUrl = feedbackFiltersKey(filters)
      this.statusFilter = filters.status
      this.categoryFilter = filters.categoryId
      this.searchQuery = filters.search
      this.sortBy = filters.sortBy
      this.sortOrder = filters.sortOrder
      const { sortBy, sortOrder } = DEFAULT_FEEDBACK_FILTERS
      if (filters.status || filters.sortBy !== sortBy || filters.sortOrder !== sortOrder) this.viewMode = 'table'
    },

    onRouteQueryChange() {
      if (this.$route.path !== '/feedback') return
      if (feedbackFiltersKey(readFeedbackFilters(this.$route.query)) === this.filtersInUrl) return
      if (this.searchTimer) clearTimeout(this.searchTimer)
      this.applyRouteFilters()
      this.pagination.page = 1
      // Before the first load there is nothing to reload: it reads these filters itself
      if (this.scopeReady) this.loadFeedback()
    },

    writeRouteFilters() {
      const key = feedbackFiltersKey(this.urlFilters)
      if (key === this.filtersInUrl) return
      this.filtersInUrl = key
      this.$router.replace({ query: feedbackFiltersQuery(this.$route.query, this.urlFilters) }).catch(() => {})
    },

    /** After any filter or sort change: first page, address, list. */
    async reloadFiltered() {
      this.pagination.page = 1
      this.writeRouteFilters()
      await this.loadFeedback()
    },

    async clearFilters() {
      this.statusFilter = ''
      this.categoryFilter = ''
      this.searchQuery = ''
      await this.reloadFiltered()
    },

    async initProjectContext() {
      if (!this.project) this.isLoading = true
      this.error = null

      try {
        const context = await loadActiveProject()
        if (!context?.project?.id) {
          this.error = 'No active project found'
          return
        }
        // A category belongs to the project shown before
        if (this.project && this.project.id !== context.project.id) this.categoryFilter = ''
        this.context = context
        this.project = context.project
        this.products = context.products || []
        this.scopeReady = false
        if (isAllProjects(context)) {
          await this.loadScopeData()
          // Let the chips mount and restore their selection before the first load
          await this.$nextTick()
        } else {
          this.scopeData = []
          this.scopeLoaded = false
          this.selectedProjectIds = []
        }
        this.scopeReady = true
        this.writeRouteFilters()
        await this.onFilterScopeChange()
      } catch (err) {
        console.error('Error loading the active project:', err)
        this.project = null
        this.error = err?.data?.error?.message || err?.data?.message || 'Failed to load the active project'
      } finally {
        this.isLoading = false
      }
    },

    async onFilterScopeChange() {
      this.pagination.page = 1
      await Promise.all([this.loadFeedback(), this.loadCategories(), this.loadGithubApp()])
    },

    /** `silent` (background refresh): no skeleton and no error state; the list stays as it is until the answer. */
    async loadFeedback(options = {}) {
      const silent = options?.silent === true
      if (!this.project || (this.isAll && this.viewProjectIds.length === 0)) {
        this.feedbackItems = []
        this.pagination = { ...this.pagination, page: 1, total: 0, totalPages: 0 }
        this.buildKanbanData()
        this.updateStatusCounts()
        return
      }

      // A silent refresh never takes over from a foreground load: it is skipped while one runs, and its answer is
      // dropped when one started since (or a newer refresh did).
      if (silent && this.isFeedbackLoading) return
      if (!silent) {
        this.isFeedbackLoading = true
        this.feedbackError = null
        this.kanbanNotice = ''
      }
      const requestId = silent ? this.feedbackRequestId : ++this.feedbackRequestId
      const silentId = silent ? ++this.silentFeedbackRequestId : null
      const current = () =>
        requestId === this.feedbackRequestId && (!silent || silentId === this.silentFeedbackRequestId)

      try {
        const params = new URLSearchParams({
          projectIds: this.isAll ? this.viewProjectIds.join(',') : this.project.id,
          page: String(this.pagination.page),
          limit: String(this.pagination.limit),
        })
        if (this.productFilterId) params.set('productId', this.productFilterId)
        if (this.searchQuery.trim()) params.set('search', this.searchQuery.trim())
        if (!this.isAll && this.categoryFilter) params.set('categoryId', this.categoryFilter)
        if (this.viewMode === 'table') {
          params.set('sortBy', this.sortBy)
          params.set('sortOrder', this.sortOrder)
          if (this.statusFilter) params.set('status', this.statusFilter)
        } else {
          params.set('sortBy', 'updatedAt')
          params.set('sortOrder', 'desc')
        }

        const response = await $fetch(`/api/feedback?${params}`)
        if (!current()) return
        this.feedbackItems = (response?.data?.items || []).map((item) => ({
          ...item,
          githubIssue: item.githubIssue || null,
          githubPending: item.githubPending || null,
        }))
        this.pagination = response?.data?.pagination || this.pagination
        this.buildKanbanData()
        this.updateStatusCounts()
      } catch (err) {
        if (!current() || silent) return
        console.error('Error loading feedback:', err)
        this.feedbackError = 'Failed to load feedback. Please try again.'
      } finally {
        if (!silent && requestId === this.feedbackRequestId) this.isFeedbackLoading = false
      }
    },

    async loadCategories() {
      // All projects: categories are per project and only the create dialog needs them
      if (!this.project?.slug || this.isAll) {
        this.categories = []
        return
      }

      const { slug } = this.project
      try {
        const response = await $fetch(`/api/projects/${slug}/categories`)
        // Another project was opened meanwhile: these are not its categories
        if (this.isAll || this.project?.slug !== slug) return
        this.categories = response?.data || []
        // An address with a category this project does not have (deleted, or another project's link)
        if (this.categoryFilter && !this.categories.some((category) => category.id === this.categoryFilter)) {
          this.categoryFilter = ''
          await this.reloadFiltered()
        }
      } catch (err) {
        console.error('Error loading categories:', err)
      }
    },

    /** Only the latest request, for the project still shown, sets the column: a late answer is another project's (#240). */
    async loadGithubApp() {
      const requestId = ++this.githubAppRequestId
      const { project, isAll } = this
      const current = () =>
        requestId === this.githubAppRequestId && project?.id === this.project?.id && isAll === this.isAll
      const load = async (slug) => {
        try {
          const response = await $fetch(`/api/projects/${slug}/feedback-github`)
          return response?.data || null
        } catch {
          return null
        }
      }
      if (this.isAll) {
        this.githubApp = null
        const entries = await Promise.all(this.scopeProjectList.map(async (p) => [p.id, await load(p.slug)]))
        if (current()) this.githubApps = Object.fromEntries(entries)
        return
      }
      const app = project?.slug ? await load(project.slug) : null
      if (current()) this.githubApp = app
    },

    async moveToProduct(item, productId) {
      if (!productId || productId === item.productId) return
      try {
        await $fetch(`/api/feedback/${item.id}`, { method: 'PATCH', body: { productId } })
        await this.loadFeedback()
      } catch (err) {
        console.error('Error moving feedback:', err)
        alert(err?.data?.error?.message || 'Failed to move the feedback item')
      }
    },

    openCreateDialog() {
      if (!this.canCreateFeedback) return
      // Default product: the current filter, else the project's default (first) product.
      // All projects: the last project used, else the active (last single) project.
      const projectId = this.isAll
        ? defaultCreateProjectId(
            this.scopeProjectList.map((p) => p.id),
            readLastFeedbackProject(this.context?.organization?.id),
            this.project?.id
          )
        : this.project.id
      const productId = (this.isAll ? '' : this.productFilterId) || this.productsForProject(projectId)[0]?.id || ''
      this.createForm = { title: '', body: '', categoryId: null, productId, projectId, feedbackType: '' }
      this.createDialogStep = 'select-type'
      this.showCreateDialog = true
    },

    selectCreateProject(projectId) {
      this.createForm.projectId = projectId
      this.createForm.productId = this.productsForProject(projectId)[0]?.id || ''
      this.createForm.categoryId = null
    },

    async selectFeedbackType(type) {
      this.createForm.feedbackType = type
      this.createDialogStep = 'fill-form'
      await this.loadDialogCategories()
    },

    createDialogBack() {
      if (this.createDialogStep === 'fill-form') {
        this.createDialogStep = 'select-type'
      }
    },

    syncCategoryWithFeedbackType() {
      if (!this.createForm.feedbackType || this.dialogCategories.length === 0 || this.createForm.categoryId) return

      const keywordMap = {
        bug_report: ['bug'],
        feature_request: ['feature', 'request'],
        improvement: ['improvement', 'enhancement'],
        question: ['question', 'support'],
      }

      const keywords = keywordMap[this.createForm.feedbackType] || []
      const matchedCategory = this.dialogCategories.find((category) => {
        const categoryName = String(category.name || '').toLowerCase()
        return keywords.some((keyword) => categoryName.includes(keyword))
      })

      if (matchedCategory) {
        this.createForm.categoryId = matchedCategory.id
      }
    },

    async loadDialogCategories() {
      const slug = this.createTarget?.slug
      if (!slug) {
        this.dialogCategories = []
        return
      }
      this.isLoadingDialogCategories = true
      try {
        const response = await $fetch(`/api/projects/${slug}/categories`)
        this.dialogCategories = response?.data || []
        this.syncCategoryWithFeedbackType()
      } catch (err) {
        console.error('Error loading categories for dialog:', err)
        this.dialogCategories = []
      } finally {
        this.isLoadingDialogCategories = false
      }
    },

    closeCreateDialog() {
      this.showCreateDialog = false
      this.createDialogStep = 'select-type'
      this.isLoadingDialogCategories = false
      this.dialogCategories = []
      this.createForm = { title: '', body: '', categoryId: null, productId: '', projectId: '', feedbackType: '' }
    },

    /** The project's feedback → GitHub on the App when it files posts (07C2), for the item's project (All projects). */
    githubAppFor(item) {
      const app = this.isAll ? this.githubApps[item?.project?.id] : this.githubApp
      // A repository that cannot take issues now (the server would refuse with 409) does not count.
      return app && app.appConfigured && app.mode !== 'off' && app.connection && !app.connection.problem ? app : null
    },

    githubActionLabel(item) {
      const app = this.githubAppFor(item)
      if (item.githubPending?.error) return 'Retry GitHub issue'
      return app?.mode === 'task_and_issue' ? 'Create task + issue' : 'Create GitHub issue'
    },

    /** Only through the GitHub App (07C2). */
    canCreateGithubIssue(item) {
      // On its way: nothing to do. Stopped with a reason: filing again resumes it.
      if (item.githubIssue || (item.githubPending && !item.githubPending.error)) return false
      return Boolean(this.githubAppFor(item))
    },

    isCreatingGithubIssue(feedbackId) {
      return this.creatingGithubIssueFeedbackIds.includes(feedbackId)
    },

    async createGithubIssue(item) {
      if (!this.canCreateGithubIssue(item) || this.isCreatingGithubIssue(item.id)) return
      return this.fileOnGithubApp(item)
    },

    /** Files the post on the App (07C2): the issue is created in the background; the list shows it once it exists. */
    async fileOnGithubApp(item) {
      this.creatingGithubIssueFeedbackIds = [...this.creatingGithubIssueFeedbackIds, item.id]
      try {
        const response = await $fetch(`/api/feedback/${item.id}/github-issue`, {
          method: 'POST',
          body: {},
        })
        item.githubPending = { error: null }
        // The issue shows once the worker created it.
        this.watchGithubPending()
        toast.success(
          response?.data?.kind === 'task'
            ? `Created ${response.data.key}; its GitHub issue follows`
            : 'Creating the GitHub issue'
        )
      } catch (err) {
        toast.error(err?.data?.error?.message || 'Could not send the post to GitHub')
      } finally {
        this.creatingGithubIssueFeedbackIds = this.creatingGithubIssueFeedbackIds.filter((id) => id !== item.id)
      }
    },

    /** Reloads the list every 5 s, for up to a minute, while a post's GitHub issue is still on its way. */
    watchGithubPending() {
      if (this.githubPendingTimer) clearTimeout(this.githubPendingTimer)
      this.githubPendingChecks = 0
      this.checkGithubPendingLater()
    },

    checkGithubPendingLater() {
      if (this.githubPendingChecks >= 12) return
      this.githubPendingTimer = setTimeout(async () => {
        this.githubPendingTimer = null
        this.githubPendingChecks++
        await this.loadFeedback({ silent: true }).catch(() => {})
        if (this.feedbackItems.some((item) => item.githubPending && !item.githubPending.error)) {
          this.checkGithubPendingLater()
        }
      }, 5_000)
    },

    updateStatusCounts() {
      const counts = { open: 0, in_progress: 0, completed: 0 }
      for (const item of this.feedbackItems) {
        if (item.status in counts) {
          counts[item.status]++
        }
      }
      this.statusCounts = counts
    },

    onSearchInput() {
      if (this.searchTimer) clearTimeout(this.searchTimer)
      this.searchTimer = setTimeout(() => this.reloadFiltered(), 300)
    },

    async onFilterChange() {
      if (this.viewMode !== 'table') return
      await this.reloadFiltered()
    },

    async onSortFilterChange() {
      this.sortOrder = 'desc'
      await this.onFilterChange()
    },

    async onSortBy(field) {
      if (this.sortBy === field) {
        this.sortOrder = this.sortOrder === 'asc' ? 'desc' : 'asc'
      } else {
        this.sortBy = field
        this.sortOrder = 'desc'
      }
      await this.reloadFiltered()
    },

    async onViewModeChange(mode) {
      if (this.viewMode === mode) return

      this.viewMode = mode
      if (import.meta.client) localStorage.setItem('feedback:viewMode', mode)
      if (mode === 'kanban') {
        this.statusFilter = ''
      }
      await this.reloadFiltered()
    },

    async goToPage(page) {
      this.pagination.page = page
      await this.loadFeedback()
    },

    async createFeedback() {
      if (!this.createTarget || !this.createForm.title || !this.createForm.body) return
      if (!this.createForm.feedbackType) return

      this.isCreating = true

      try {
        await $fetch('/api/feedback', {
          method: 'POST',
          body: {
            projectId: this.createTarget.id,
            ...(this.createForm.productId ? { productId: this.createForm.productId } : {}),
            title: this.createForm.title,
            body: this.createForm.body,
            categoryId: this.createForm.categoryId || null,
            feedbackType: this.createForm.feedbackType,
          },
        })

        if (this.isAll) rememberLastFeedbackProject(this.context?.organization?.id, this.createTarget.id)
        this.showCreateDialog = false
        this.createForm = { title: '', body: '', categoryId: null, productId: '', projectId: '', feedbackType: '' }
        if (this.isAll) await this.loadScopeData()
        await this.loadFeedback()
      } catch (err) {
        console.error('Error creating feedback:', err)
        alert(err?.data?.error?.message || 'Failed to create feedback')
      } finally {
        this.isCreating = false
      }
    },

    confirmDelete(item) {
      this.feedbackToDelete = item
      this.showDeleteDialog = true
    },

    async deleteFeedback() {
      if (!this.feedbackToDelete) return

      this.isDeleting = true

      try {
        await $fetch(`/api/feedback/${this.feedbackToDelete.id}`, { method: 'DELETE' })
        this.showDeleteDialog = false
        this.feedbackToDelete = null
        // The GitHub settings too: `hasIssues` may have changed with this post (the column hides when no issue is left).
        await Promise.all([this.loadFeedback(), this.loadGithubApp()])
      } catch (err) {
        console.error('Error deleting feedback:', err)
        alert(err?.data?.error?.message || 'Failed to delete feedback')
      } finally {
        this.isDeleting = false
      }
    },

    async exportCsv() {
      if (!this.project) return

      this.isExporting = true
      try {
        const params = new URLSearchParams({
          projectIds: this.isAll ? this.viewProjectIds.join(',') : this.project.id,
        })
        if (this.productFilterId) params.set('productId', this.productFilterId)
        if (this.searchQuery.trim()) params.set('search', this.searchQuery.trim())
        if (this.statusFilter) params.set('status', this.statusFilter)
        if (!this.isAll && this.categoryFilter) params.set('categoryId', this.categoryFilter)
        params.set('sortBy', this.sortBy)
        params.set('sortOrder', this.sortOrder)

        const csv = await $fetch(`/api/feedback/export?${params}`, { responseType: 'text' })
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = `feedback-export-${new Date().toISOString().slice(0, 10)}.csv`
        link.click()
        URL.revokeObjectURL(url)
      } catch (err) {
        console.error('Error exporting feedback:', err)
        alert('Failed to export feedback. Please try again.')
      } finally {
        this.isExporting = false
      }
    },

    prewarmFeedbackRoute(feedbackId) {
      if (!import.meta.client || !feedbackId) return

      const route = `/feedback/${feedbackId}`
      if (this.prewarmedFeedbackRoutes[route]) return

      this.prewarmedFeedbackRoutes = {
        ...this.prewarmedFeedbackRoutes,
        [route]: true,
      }
      preloadRouteComponents(route).catch(() => {})
    },

    buildKanbanData() {
      const grouped = Object.fromEntries(this.kanbanColumns.map((column) => [column.value, []]))
      // A status without a column (e.g. deleted since) lands in Open, else the first column
      const fallback = grouped.open ? 'open' : this.kanbanColumns[0]?.value
      for (const item of this.feedbackItems) {
        if (grouped[item.status]) {
          grouped[item.status].push(item)
        } else if (fallback) {
          grouped[fallback].push(item)
        }
      }
      this.kanbanData = grouped
    },

    async onKanbanDragEnd(evt) {
      const fromStatus = evt.from?.dataset?.status
      const toStatus = evt.to?.dataset?.status

      if (!fromStatus || !toStatus || fromStatus === toStatus) return

      const movedItem = this.kanbanData[toStatus]?.[evt.newIndex]
      if (!movedItem) return

      const feedbackItem = this.feedbackItems.find((i) => i.id === movedItem.id)
      if (!feedbackItem) return

      // All projects: a column is the status of every project that has it, so a project without it
      // cannot take the item
      if (this.isAll && !projectStatus(this.scopeData, feedbackItem.project?.id, toStatus)) {
        const column = this.kanbanColumns.find((c) => c.value === toStatus)
        this.kanbanNotice = `${this.projectName(feedbackItem.project?.id)} has no “${column?.label || toStatus}” status, so “${feedbackItem.title}” stayed where it was.`
        this.buildKanbanData()
        return
      }
      this.kanbanNotice = ''

      const oldStatus = feedbackItem.status
      feedbackItem.status = toStatus
      this.updateStatusCounts()

      try {
        await $fetch(`/api/feedback/${movedItem.id}/status`, {
          method: 'PATCH',
          body: { status: toStatus },
        })
      } catch (err) {
        feedbackItem.status = oldStatus
        this.buildKanbanData()
        this.updateStatusCounts()
        console.error('Failed to update feedback status:', err)
      }
    },

    formatDate(dateStr) {
      const date = new Date(dateStr)
      const now = new Date()
      const diff = now.getTime() - date.getTime()
      const days = Math.floor(diff / 86400000)
      if (days <= 0) return 'Today'
      if (days === 1) return 'Yesterday'
      if (days < 7) return `${days} days ago`
      if (days < 30) return `${Math.floor(days / 7)} weeks ago`
      return date.toLocaleDateString()
    },

    formatStatus(status) {
      const labels = {
        open: 'Open',
        in_progress: 'In Progress',
        planned: 'Planned',
        completed: 'Completed',
        closed: 'Closed',
        declined: 'Declined',
      }
      return labels[status] || status
    },

    statusBadgeVariant(status) {
      const variants = {
        open: 'warning',
        in_progress: 'info',
        planned: 'outline',
        completed: 'success',
        closed: 'muted',
        declined: 'danger',
      }
      return variants[status] || 'outline'
    },
  },
}
</script>
