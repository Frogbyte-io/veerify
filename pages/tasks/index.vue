<template>
  <!-- data-hydrated: end-to-end tests wait for it before clicking server-rendered controls. -->
  <!-- max-sm:pb-16: room under the last row for the phone's floating New task button, so nothing sits under it. -->
  <PageContainer
    width="full"
    class="max-sm:pb-16"
    data-testid="tasks-page"
    :data-hydrated="hydrated ? 'true' : 'false'"
  >
    <div ref="columns" class="flex min-w-0 gap-6">
      <!-- Desktop: views and projects as one-click shortcuts. -->
      <aside ref="viewsSidebar" class="hidden w-56 shrink-0 border-r pr-4 md:block" data-testid="tasks-sidebar">
        <div class="sticky top-0 space-y-3">
          <TaskProjectNav
            v-if="taskEntry === 'project'"
            :project-id="singleProjectId || entryProjectId"
            :project-name="entryProjectName"
            :preset="projectPreset"
            :views="taskViews"
            :counts="counts"
            :epics="epics"
            :epics-loading="epicsLoading"
            :epics-error="epicsError"
            testid="tasks-project-nav"
            @preset="selectProjectPreset"
            @select-view="selectTaskView"
            @new-view="showSave = true"
            @retry-epics="loadEpics"
          >
            <template v-if="singleProjectId && meetingEnabled" #meeting>
              <TaskMeetingCard
                :project-id="singleProjectId"
                :can-manage="Boolean(settingsLink)"
                :reload-token="meetingReload"
                @start="openMeeting"
              />
            </template>
            <template #library>
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted"
                data-testid="tasks-project-nav-library"
                @click="openLibrary"
              >
                <Icon name="lucide:library" class="h-4 w-4 shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">Task library</span>
              </button>
            </template>
          </TaskProjectNav>
          <TaskViewsNav
            v-else
            heading="My tasks"
            subheading="Every project and Personal"
            project-links
            :builtin-views="builtinViews"
            :views="taskViews"
            :projects="projects"
            :counts="counts"
            :active-key="activeViewKey"
            :project-shortcut="projectShortcut"
            testid="tasks-nav"
            @select="selectTaskView"
            @select-project="selectProject"
            @new-view="showSave = true"
            @open-library="openLibrary"
          />
          <!-- In a project's Tasks the card sits in its column (above); here when a project filter is on. -->
          <TaskMeetingCard
            v-if="taskEntry !== 'project' && singleProjectId && meetingEnabled"
            :project-id="singleProjectId"
            :can-manage="Boolean(settingsLink)"
            :reload-token="meetingReload"
            @start="openMeeting"
          />
        </div>
      </aside>

      <!-- A size container (`tasks`): the toolbar drops button labels by the room it has, not the window's. -->
      <div class="@container/tasks flex min-w-0 flex-1 flex-col gap-3 max-sm:gap-2">
        <!--
          Row 1: the view (phones: tap for the views sheet), layout switch, search, New task. The title (with its
          crumb and the project menu) keeps its full text: when it and the toolbar do not fit on one line, the toolbar
          moves under it and wraps among itself, so New task and search never leave the screen. The title truncates
          only when it alone is wider than the row (the full text is its tooltip); the crumb gives way first.
          Before wrapping, buttons drop their labels by the column's width: Meeting and Sort below 52rem (they keep
          an icon, a tooltip and an aria-label), New task below 36rem.
        -->
        <header class="flex flex-wrap items-center gap-x-2 gap-y-2" data-testid="tasks-header">
          <div class="flex min-w-0 max-w-full shrink-0 items-center gap-2" data-testid="tasks-title-group">
            <button
              type="button"
              class="flex min-w-0 items-center gap-1.5 rounded-md text-left md:pointer-events-none"
              :title="headerCrumb ? `${headerCrumb} › ${headerTitle}` : headerTitle"
              data-testid="tasks-view-title"
              @click="showViews = true"
            >
              <span
                v-if="headerCrumb"
                class="hidden min-w-0 shrink-[4] truncate text-xl font-normal tracking-tight text-muted-foreground sm:inline"
                data-testid="tasks-crumb"
                >{{ headerCrumb }} ›</span
              >
              <h1 class="min-w-0 truncate text-xl font-bold tracking-tight">{{ headerTitle }}</h1>
              <span
                v-if="unsavedKeys.length"
                class="h-2 w-2 shrink-0 rounded-full bg-primary"
                title="Filters changed"
                data-testid="tasks-view-changed-dot"
              />
              <Icon name="lucide:chevron-down" class="h-5 w-5 shrink-0 md:hidden" />
            </button>
            <!-- Stage 12J: the list is one epic's tasks: the epic itself, in the pane. -->
            <Button
              v-if="filteredEpic"
              variant="outline"
              size="sm"
              class="h-8 shrink-0 px-2.5"
              title="Open the epic: description, progress and comments"
              data-testid="tasks-open-epic"
              @click="openEpicPanel(filteredEpic)"
            >
              <TaskEpicIcon :size="14" class="mr-1.5" />
              Open epic
            </Button>
            <DropdownMenu v-if="singleProjectId">
              <DropdownMenuTrigger as-child>
                <Button
                  variant="ghost"
                  size="icon"
                  class="h-8 w-8 shrink-0"
                  aria-label="Project menu"
                  data-testid="tasks-project-menu"
                >
                  <Icon name="lucide:ellipsis" class="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem as-child>
                  <NuxtLink
                    :to="{ path: '/tasks/settings', query: { project: singleProjectId } }"
                    data-testid="tasks-project-settings"
                  >
                    <Icon name="lucide:settings" class="mr-2 h-4 w-4" />
                    Tasks settings
                  </NuxtLink>
                </DropdownMenuItem>
                <DropdownMenuItem as-child>
                  <NuxtLink
                    :to="{ path: '/tasks/epics', query: { project: singleProjectId } }"
                    data-testid="tasks-project-epics"
                  >
                    <Icon name="lucide:layers" class="mr-2 h-4 w-4" />
                    Epics
                  </NuxtLink>
                </DropdownMenuItem>
                <DropdownMenuItem v-if="planAvailable" data-testid="tasks-project-plan" @select="openPlan">
                  <Icon name="lucide:sparkles" class="mr-2 h-4 w-4" />
                  Plan with AI
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div class="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1" data-testid="tasks-toolbar">
            <!-- Meeting mode (Stage 12H): the project's weekly meeting (phones: the card in the views sheet). -->
            <Button
              v-if="singleProjectId && meetingEnabled"
              variant="outline"
              size="sm"
              class="mr-1 h-8 shrink-0 px-2.5 max-sm:hidden @max-[36rem]/tasks:mr-0"
              title="Start the weekly meeting"
              aria-label="Meeting"
              data-testid="tasks-meeting"
              @click="openMeeting"
            >
              <Icon name="lucide:users" class="h-4 w-4 @min-[52rem]/tasks:mr-1.5" />
              <span class="@max-[52rem]/tasks:hidden">Meeting</span>
            </Button>
            <!-- Sort in rounds (Stage 12D): the project's new tasks without priority or owner. -->
            <Button
              v-if="sortCount"
              variant="outline"
              size="sm"
              class="mr-1 h-8 shrink-0 px-2.5 @max-[36rem]/tasks:mr-0"
              :title="`Sort ${sortCount} new tasks in rounds`"
              :aria-label="`Sort ${sortCount} new tasks in rounds`"
              data-testid="tasks-sort"
              @click="openSort"
            >
              <Icon name="lucide:arrow-down-wide-narrow" class="h-4 w-4 @min-[52rem]/tasks:mr-1.5" />
              <span class="@max-[52rem]/tasks:hidden">Sort</span>
              <Badge variant="info" class="ml-1.5 h-4 px-1.5 tabular-nums" data-testid="tasks-sort-count">{{
                sortCount
              }}</Badge>
            </Button>
            <div class="flex shrink-0 items-center gap-0.5 rounded-lg bg-muted p-0.5" role="group" aria-label="Layout">
              <button
                v-for="option in layouts"
                :key="option.value"
                type="button"
                class="flex h-7 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground"
                :class="state.layout === option.value ? 'bg-background text-foreground shadow-xs' : ''"
                :title="option.label"
                :aria-label="option.label"
                :aria-pressed="state.layout === option.value"
                :data-testid="`tasks-layout-${option.value}`"
                @click="setFilter('layout', option.value)"
              >
                <Icon :name="option.icon" class="h-4 w-4" />
              </button>
            </div>
            <!-- Tasks settings and GitHub repositories, for people who can change them (project admins). -->
            <Button v-if="settingsLink" as-child variant="ghost" size="icon" class="h-8 w-8" title="Tasks settings">
              <NuxtLink :to="settingsLink" aria-label="Tasks settings" data-testid="tasks-settings-link">
                <Icon name="lucide:settings" class="h-4 w-4" />
              </NuxtLink>
            </Button>
            <DropdownMenu v-else-if="showSettingsMenu">
              <DropdownMenuTrigger as-child>
                <Button
                  variant="ghost"
                  size="icon"
                  class="h-8 w-8"
                  title="Tasks settings"
                  aria-label="Tasks settings"
                  data-testid="tasks-settings-menu"
                >
                  <Icon name="lucide:settings" class="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" class="max-h-80 w-64 overflow-y-auto">
                <DropdownMenuLabel class="text-xs font-normal text-muted-foreground">Tasks settings</DropdownMenuLabel>
                <DropdownMenuItem v-for="project in manageableProjects" :key="project.id" as-child>
                  <NuxtLink
                    :to="{ path: '/tasks/settings', query: { project: project.id } }"
                    :data-testid="`tasks-settings-project-${project.id}`"
                  >
                    <Icon name="lucide:settings" class="mr-2 h-4 w-4" />
                    <span class="truncate">{{ project.name }}</span>
                  </NuxtLink>
                </DropdownMenuItem>
                <template v-if="githubSettingsProjects.length">
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel class="text-xs font-normal text-muted-foreground">
                    GitHub repositories
                  </DropdownMenuLabel>
                  <DropdownMenuItem v-for="project in githubSettingsProjects" :key="`gh-${project.id}`" as-child>
                    <NuxtLink
                      :to="{ path: '/tasks/settings', query: { project: project.id, tab: 'github' } }"
                      :data-testid="`tasks-settings-github-${project.id}`"
                    >
                      <Icon name="lucide:github" class="mr-2 h-4 w-4" />
                      <span class="truncate">{{ project.name }}</span>
                    </NuxtLink>
                  </DropdownMenuItem>
                </template>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              variant="ghost"
              size="icon"
              class="h-8 w-8"
              :aria-pressed="searchOpen"
              aria-label="Search tasks"
              data-testid="tasks-search-toggle"
              @click="toggleSearch"
            >
              <Icon name="lucide:search" class="h-4 w-4" />
            </Button>
            <!-- From 1024px: the task pane next to the list, shown or hidden (#230). -->
            <Button
              v-if="paneCanDock"
              variant="ghost"
              size="icon"
              class="h-8 w-8"
              :aria-pressed="!panePrefs.hidden"
              :aria-label="panePrefs.hidden ? 'Show the task pane' : 'Hide the task pane'"
              :title="panePrefs.hidden ? 'Show the task pane' : 'Hide the task pane'"
              data-testid="tasks-pane-toggle"
              @click="setPaneHidden(!panePrefs.hidden)"
            >
              <Icon :name="panePrefs.hidden ? 'lucide:panel-right-open' : 'lucide:panel-right-close'" class="h-4 w-4" />
            </Button>
            <div class="ml-1 flex shrink-0 items-center max-sm:hidden">
              <Button
                class="rounded-r-none @max-[36rem]/tasks:px-2.5"
                :disabled="!hydrated"
                title="New task"
                aria-label="New task"
                data-testid="tasks-new"
                @click="showCreate = true"
              >
                <Icon name="lucide:plus" class="h-4 w-4 @min-[36rem]/tasks:mr-2" />
                <span class="@max-[36rem]/tasks:hidden">New task</span>
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger as-child>
                  <Button
                    class="rounded-l-none border-l border-primary-foreground/25 px-2"
                    :disabled="!hydrated"
                    aria-label="More ways to add tasks"
                    data-testid="tasks-new-menu"
                  >
                    <Icon name="lucide:chevron-down" class="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem data-testid="tasks-new-from-library" @select="openLibrary">
                    <Icon name="lucide:library" class="mr-2 h-4 w-4" />
                    From library…
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </header>

        <TaskGithubConnectBanner />

        <Input
          v-if="searchOpen"
          ref="search"
          v-model="searchText"
          type="search"
          class="h-9"
          placeholder="Search titles and keys"
          data-testid="tasks-search"
          @keydown.esc="toggleSearch"
        />

        <!-- Row 2: filter chips, one sideways-scrolling row on phones. -->
        <div
          class="flex flex-wrap items-center gap-2 max-sm:-mx-4 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4 max-sm:pb-1 max-sm:[scrollbar-width:none]"
          data-testid="tasks-filters"
        >
          <TaskFilterChip
            label="Project"
            testid="project"
            searchable
            :value="state.project"
            :options="projectOptions"
            :changed="changedKeys.includes('project')"
            @update="setFilter('project', $event)"
          />
          <TaskFilterChip
            label="Assignee"
            testid="assignee"
            searchable
            :value="state.assignee"
            :options="assigneeOptions"
            :changed="changedKeys.includes('assignee')"
            :loading="peopleLoading"
            :error="peopleError"
            @load="loadPeople"
            @update="setFilter('assignee', $event)"
          />
          <TaskFilterChip
            label="Status"
            testid="status"
            empty-value="__never__"
            :value="state.status"
            :options="statusOptions"
            :changed="changedKeys.includes('status')"
            @update="setFilter('status', $event)"
          />
          <TaskFilterChip
            label="Label"
            show-label
            testid="labels"
            multiple
            searchable
            :value="state.labels"
            :options="labelOptions"
            :changed="changedKeys.includes('labels')"
            :loading="labelsLoading"
            :error="labelsError"
            @load="loadLabels"
            @update="setFilter('labels', $event)"
          />
          <TaskFilterChip
            label="Type"
            testid="type"
            :value="state.type"
            :options="typeOptions"
            :changed="changedKeys.includes('type')"
            @update="setFilter('type', $event)"
          />
          <TaskFilterChip
            label="Priority"
            testid="priority"
            :value="state.priority"
            :options="priorityOptions"
            :changed="changedKeys.includes('priority')"
            @update="setFilter('priority', $event)"
          />
          <TaskFilterChip
            label="Due"
            testid="due"
            :value="state.due"
            :options="dueOptions"
            :changed="changedKeys.includes('due')"
            @update="setFilter('due', $event)"
          />
          <TaskFilterChip
            label="Ready"
            testid="readiness"
            :value="state.readiness"
            :options="readinessOptions"
            :changed="changedKeys.includes('readiness')"
            @update="setFilter('readiness', $event)"
          />
          <TaskFilterChip
            v-if="singleProjectId"
            label="Epic"
            show-label
            testid="epic"
            searchable
            :value="state.epic"
            :options="epicOptions"
            :changed="changedKeys.includes('epic')"
            :loading="epicsLoading"
            :error="epicsError"
            @load="loadEpics"
            @update="setFilter('epic', $event)"
          />
          <TaskFilterChip
            label="Area"
            show-label
            testid="area"
            searchable
            :value="state.area"
            :options="areaOptions"
            :changed="changedKeys.includes('area')"
            :loading="areasLoading"
            :error="areasError"
            @load="loadAreas"
            @update="setFilter('area', $event)"
          />
          <TaskFilterChip
            v-if="state.layout === 'list'"
            label="Group"
            show-label
            neutral
            testid="group"
            empty-value="__never__"
            :value="state.group"
            :options="groupOptions"
            :changed="changedKeys.includes('group')"
            @update="setFilter('group', $event)"
          />
          <TaskFilterChip
            v-if="state.layout === 'list'"
            label="Sort"
            show-label
            neutral
            testid="sort"
            empty-value="__never__"
            :value="state.sort"
            :options="sortOptions"
            :changed="changedKeys.includes('sort')"
            @update="setFilter('sort', $event)"
          />
          <Button
            v-if="state.layout !== 'timeline' && state.layout !== 'map'"
            size="sm"
            class="h-8 shrink-0 rounded-full"
            :variant="selectMode ? 'secondary' : 'ghost'"
            :aria-pressed="selectMode"
            data-testid="tasks-select"
            @click="setSelectMode(!selectMode)"
          >
            <Icon name="lucide:list-checks" class="mr-1 h-4 w-4" />
            Select
          </Button>
        </div>

        <div
          v-if="unsavedKeys.length"
          class="flex items-center gap-3 text-xs text-muted-foreground"
          data-testid="tasks-changed"
        >
          <span>Filters changed</span>
          <button
            type="button"
            class="font-medium text-primary hover:underline"
            data-testid="tasks-save-view"
            @click="showSave = true"
          >
            Save as view
          </button>
          <button
            type="button"
            class="font-medium text-primary hover:underline"
            data-testid="tasks-reset-view"
            @click="resetTaskView"
          >
            Reset
          </button>
        </div>
        <p v-if="refreshError || moreError" class="text-sm text-destructive" data-testid="tasks-refresh-error">
          {{ refreshError || moreError }}
        </p>

        <!-- Stage 12G: the Map reads the whole project itself (the list's other filters, loading and errors do not apply). -->
        <div v-if="state.layout === 'map'" class="flex min-w-0 items-start gap-3">
          <TaskMap
            class="min-w-0 flex-1"
            :project-id="singleProjectId"
            :projects="realProjects"
            :epic-ref="mapEpicRef"
            :refresh-token="mapRefresh"
            :can-manage="Boolean(settingsLink)"
            :proposed-edges="planOpen || planPeek ? planEdges : noEdges"
            :plan-enabled="planAvailable"
            :plan-open="planOpen"
            @update:epic-ref="setMapEpic"
            @select-project="setFilter('project', $event)"
            @open="openTaskFromMap"
            @open-epic="openEpicPanel"
            @plan="planOpen ? closePlan() : openPlan()"
          />
          <!-- Stage 12I: Plan suggestions docked next to the map from 1024px (a sheet below). -->
          <aside
            v-if="planOpen && paneMedia"
            class="sticky top-0 h-[calc(100dvh-13.5rem)] min-h-[420px] w-[clamp(300px,36%,400px)] shrink-0 overflow-hidden rounded-lg border bg-card"
            data-testid="task-plan-docked"
          >
            <TaskPlanPanel
              :project-id="singleProjectId"
              :project-name="planProjectName"
              :auto-ask="planAsk"
              @asked="planAsk = false"
              @close="closePlan"
              @edges="planEdges = $event"
              @show="setMapEpic"
              @open-task="openTaskFromMap"
              @new-task="openPlanNewTask"
              @from-library="openPlanLibrary"
              @applied="mapRefresh++"
            />
          </aside>
        </div>
        <TaskPullRefresh v-else :refresh="pullRefresh" :disabled="loading">
          <div v-if="loading" class="space-y-2" data-testid="tasks-loading">
            <Skeleton v-for="n in 6" :key="n" class="h-12 w-full rounded-lg" />
          </div>
          <Card v-else-if="error" data-testid="tasks-error">
            <CardContent class="py-8 text-center">
              <p class="mb-3 text-sm text-destructive">{{ error }}</p>
              <Button variant="outline" size="sm" data-testid="tasks-retry" @click="load()">Retry</Button>
            </CardContent>
          </Card>
          <TaskFocusView
            v-else-if="showFocus"
            :tasks="tasks"
            :projects="realProjects"
            :project-filter="state.project"
            :user-id="userId || ''"
            :task-link="taskLink"
            :select-mode="selectMode"
            :selected-ids="selectedTaskIds"
            :current-key="openTaskKey"
            :current-space="openTaskProject"
            :row-actions="paneDocked ? 'hover' : 'always'"
            @open="openTaskFromRow"
            @open-full="openTaskFull"
            @toggle-done="toggleTaskDone"
            @select="toggleTaskSelected"
            @actions="openTaskActions"
            @assign="openTaskAssign"
            @done="markTasksDone([$event])"
            @changed="refresh"
            @order="focusOrder = $event"
          />
          <Card v-else-if="!tasks.length && state.layout === 'list'">
            <CardContent class="py-10 text-center text-sm text-muted-foreground" data-testid="tasks-empty">
              {{ emptyText }}
            </CardContent>
          </Card>
          <div v-else>
            <div
              v-if="state.layout === 'board' && sortCount"
              class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-primary/5 px-3 py-2 text-sm"
              data-testid="tasks-sort-banner"
            >
              <Icon name="lucide:arrow-down-wide-narrow" class="h-4 w-4 shrink-0 text-primary" />
              <span class="min-w-0 flex-1">
                <b>{{ sortCount === 1 ? '1 new task' : `${sortCount} new tasks` }}</b>
                {{ sortCount === 1 ? 'has' : 'have' }} no priority or owner yet.
              </span>
              <Button size="sm" data-testid="tasks-sort-banner-open" @click="openSort">Sort them in rounds</Button>
            </div>
            <p
              v-if="state.layout === 'list'"
              class="px-0.5 pb-2 text-xs tabular-nums text-muted-foreground"
              data-testid="tasks-count"
            >
              {{ countText }}
            </p>
            <TaskTimeline
              v-if="state.layout === 'timeline'"
              :tasks="tasks"
              :scale="state.scale"
              :lanes="timelineLanes"
              :lane-options="timelineLaneOptions"
              :projects="realProjects"
              :save="saveTaskDates"
              :task-link="taskLink"
              @update:scale="setFilter('scale', $event)"
              @update:lanes="setFilter('lanes', $event)"
            />
            <TaskPeopleBoard
              v-else-if="state.layout === 'people'"
              :tasks="tasks"
              :people="boardPeople"
              :me-id="userId || ''"
              :projects="realProjects"
              :task-link="taskLink"
              :select-mode="selectMode"
              :selected-ids="selectedTaskIds"
              :disabled="Boolean(actionsTask) || assigning"
              @assign="assignAcross"
              @toggle-done="toggleTaskDone"
              @select="toggleTaskSelected"
              @actions="openTaskActions"
            />
            <TaskCrossBoard
              v-else-if="state.layout === 'board'"
              :tasks="tasks"
              :projects="realProjects"
              :task-link="taskLink"
              :select-mode="selectMode"
              :selected-ids="selectedTaskIds"
              :disabled="Boolean(actionsTask)"
              @move="moveTaskAcross"
              @toggle-done="toggleTaskDone"
              @select="toggleTaskSelected"
              @actions="openTaskActions"
            />
            <TaskGroupedList
              v-else
              :task-link="taskLink"
              :groups="groups"
              :projects="realProjects"
              :show-project="state.group !== 'project'"
              :show-labels="state.group === 'label'"
              quick-done
              :select-mode="selectMode"
              :selected-ids="selectedTaskIds"
              :current-key="openTaskKey"
              :current-space="openTaskProject"
              :row-actions="paneDocked ? 'hover' : 'always'"
              @open="openTaskFromRow"
              @open-full="openTaskFull"
              @toggle-done="toggleTaskDone"
              @select="toggleTaskSelected"
              @actions="openTaskActions"
              @assign="openTaskAssign"
              @done="markTasksDone([$event])"
            />
            <div v-if="hasMore" class="mt-3 flex justify-center">
              <Button variant="outline" :disabled="loadingMore" data-testid="tasks-more" @click="loadMore">
                Load more
              </Button>
            </div>
          </div>
        </TaskPullRefresh>
      </div>

      <!--
        The task pane (#230), docked from 1024px: always there (empty until a task is picked), sticky while the list
        scrolls, resized by dragging its left edge (narrow: compact; under 240px: hidden).
      -->
      <aside
        v-if="paneDocked"
        ref="pane"
        class="sticky top-2 shrink-0 self-start"
        :style="{ width: `${paneWidth}px`, height: paneHeight ? `${paneHeight}px` : 'calc(100svh - 7rem)' }"
        data-testid="tasks-pane"
      >
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the task pane"
          :aria-valuenow="paneWidth"
          :aria-valuemin="paneMinWidth"
          :aria-valuemax="paneFittedMax"
          tabindex="0"
          title="Drag to resize · double-click to reset"
          class="group/resize absolute -left-3 top-0 bottom-0 z-10 flex w-3 cursor-col-resize touch-none justify-center focus-visible:outline-none"
          data-testid="tasks-pane-resize"
          @pointerdown="onPaneResizeStart"
          @pointermove="onPaneResizeMove"
          @pointerup="onPaneResizeEnd"
          @pointercancel="onPaneResizeEnd"
          @dblclick="resetPaneWidth"
          @keydown="onPaneResizeKey"
        >
          <span
            class="h-full w-0.5 rounded-full transition-colors group-hover/resize:bg-primary group-focus-visible/resize:bg-primary"
            :class="paneDrag ? 'bg-primary' : 'bg-transparent'"
          />
        </div>
        <div class="relative h-full overflow-hidden rounded-lg border">
          <!-- Stage 12J: an epic key (KEY-E<n>) opens the epic instead. -->
          <TaskEpicPanel
            v-if="openIsEpic"
            docked
            :open="true"
            :epic-key="openTaskKey"
            :project-id="openTaskProject"
            :projects="realProjects"
            :compact="paneCompact"
            :reload-token="paneReload"
            v-bind="epicPanelHandlers"
          />
          <TaskDetailPanel
            v-else
            docked
            :open="Boolean(openTaskKey)"
            :task-key="openTaskKey"
            :hint="openTaskHint"
            :task-project="openTaskProject"
            :projects="realProjects"
            :compact="paneCompact"
            :off="panePrefs.off"
            :reload-token="paneReload"
            @close="closeTaskPanel"
            @changed="onPanelChanged"
            @move="(task) => openMoveDialog([task])"
            @open-full="openTaskFull"
            @toggle-part="togglePanePart"
          />
          <div
            v-if="paneWillHide"
            class="absolute inset-0 flex items-center justify-center bg-background/90 p-4 text-center text-sm text-muted-foreground"
            data-testid="tasks-pane-will-hide"
          >
            Let go to hide the pane
          </div>
        </div>
      </aside>
    </div>

    <!-- Phones: New task as a floating button above the tab bar. -->
    <Button
      v-if="!selectMode"
      size="icon"
      class="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] right-4 z-30 h-13 w-13 rounded-2xl shadow-lg sm:hidden"
      :disabled="!hydrated"
      aria-label="New task"
      data-testid="tasks-new-fab"
      @click="showCreate = true"
    >
      <Icon name="lucide:plus" class="size-6 text-2xl" />
    </Button>
    <TaskBulkBar
      v-if="selectMode && state.layout !== 'timeline' && state.layout !== 'map' && !loading && !error"
      :tasks="selectedTasks"
      @update="bulkUpdateSelected"
      @delete="bulkDeleteSelected"
      @clear="clearTaskSelection"
      @move="openMoveDialog(selectedTasks)"
    />
    <TaskActionsSheet
      :task="actionsTask"
      :projects="moveChoices"
      :to="actionsTask ? taskLink(actionsTask) : ''"
      :focus="actionsFocus"
      @close="closeTaskActions"
      @update="taskActionUpdate"
      @delete="taskActionDelete"
      @transfer="onSheetTransfer"
    />

    <!-- Phones: the views and project shortcuts. -->
    <Sheet :open="showViews" @update:open="showViews = $event">
      <SheetContent
        side="bottom"
        class="max-h-[85dvh] overflow-y-auto rounded-t-xl p-4"
        data-testid="tasks-views-sheet"
      >
        <SheetHeader class="p-0 text-left">
          <SheetTitle>{{ taskEntry === 'project' ? entryProjectName || 'Tasks' : 'My tasks' }}</SheetTitle>
          <SheetDescription class="sr-only">Pick a view or a project</SheetDescription>
        </SheetHeader>
        <TaskProjectNav
          v-if="taskEntry === 'project'"
          :project-id="singleProjectId || entryProjectId"
          :project-name="entryProjectName"
          :preset="projectPreset"
          :views="taskViews"
          :counts="counts"
          :epics="epics"
          :epics-loading="epicsLoading"
          :epics-error="epicsError"
          testid="tasks-project-sheet-nav"
          @preset="pickFromSheet(selectProjectPreset, $event)"
          @select-view="pickFromSheet((key) => selectTaskView(key), $event)"
          @new-view="pickFromSheet(() => (showSave = true))"
          @retry-epics="loadEpics"
        />
        <TaskViewsNav
          v-else
          project-links
          testid="tasks-views-sheet-nav"
          :builtin-views="builtinViews"
          :views="taskViews"
          :projects="projects"
          :counts="counts"
          :active-key="activeViewKey"
          :project-shortcut="projectShortcut"
          @select="pickFromSheet((key) => selectTaskView(key), $event)"
          @select-project="pickFromSheet((id) => selectProject(id), $event)"
          @new-view="pickFromSheet(() => (showSave = true))"
          @open-library="pickFromSheet(() => openLibrary())"
        />
        <TaskMeetingCard
          v-if="singleProjectId && meetingEnabled"
          class="mt-3"
          :project-id="singleProjectId"
          :can-manage="Boolean(settingsLink)"
          :reload-token="meetingReload"
          @start="pickFromSheet(() => openMeeting())"
        />
      </SheetContent>
    </Sheet>

    <TaskViewSaveDialog
      v-model:open="showSave"
      :builtin="activeBuiltin"
      :view="activeTaskView"
      :state="state"
      :changed="changedKeys.length > 0"
      :organization-id="listOrganizationId"
      :workspace-generation="switchGeneration"
      @builtin-saved="onBuiltinSaved"
      @saved="onTaskViewSaved"
      @deleted="onTaskViewDeleted"
    />

    <Dialog :open="Boolean(personalAssign)" @update:open="(value) => !value && !assigning && (personalAssign = null)">
      <DialogContent class="sm:max-w-[420px]" data-testid="task-people-project-dialog">
        <DialogHeader>
          <DialogTitle>Move to a project first</DialogTitle>
          <DialogDescription>
            {{ personalAssign?.task.key }} is a personal task, so only you can see it. Pick a project to move it to
            {{ personalAssign?.toName ? `and assign ${personalAssign.toName}` : '(unassigned)' }}.
          </DialogDescription>
        </DialogHeader>
        <select
          v-model="personalAssignProject"
          class="h-8 w-full rounded-md border bg-background px-2 text-sm"
          aria-label="Project"
          data-testid="task-people-project"
        >
          <option v-for="choice in createChoices" :key="choice.id" :value="choice.id">{{ choice.name }}</option>
        </select>
        <DialogFooter>
          <Button variant="outline" :disabled="assigning" @click="personalAssign = null">Cancel</Button>
          <Button
            :disabled="assigning || !personalAssignProject"
            data-testid="task-people-project-confirm"
            @click="confirmPersonalAssign"
            >Move and assign</Button
          >
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <!--
      The sheet (below 1024px, or with the pane hidden). Mounted from the first render, before the dialogs below: a
      portal's place in <body> is fixed when it mounts, and the Move dialog must stay above it.
    -->
    <TaskEpicPanel
      :open="openIsEpic && paneDocked === false && !modalOpen"
      :epic-key="openIsEpic ? openTaskKey : ''"
      :project-id="openIsEpic ? openTaskProject : ''"
      :projects="realProjects"
      :reload-token="paneReload"
      v-bind="epicPanelHandlers"
    />
    <TaskDetailPanel
      :open="Boolean(openTaskKey) && !openIsEpic && paneDocked === false && !modalOpen"
      :task-key="openIsEpic ? '' : openTaskKey"
      :hint="openTaskHint"
      :task-project="openTaskProject"
      :projects="realProjects"
      :reload-token="paneReload"
      @close="closeTaskPanel"
      @changed="onPanelChanged"
      @move="(task) => openMoveDialog([task])"
      @open-full="openTaskFull"
    />
    <!--
      The whole task over the list (#230 Stage B): double-click, Enter or ⤢ (`?full=1`). Loaded on first use: the
      task view is large, and the list must not wait for it.
    -->
    <LazyTaskFullModal
      v-if="modalOpen"
      :open="modalOpen"
      :task-key="openTaskKey"
      :task-project="openTaskProject"
      :from="listUrl"
      :position="modalPosition"
      :has-previous="modalIndex > 0"
      :has-next="modalIndex >= 0 && modalIndex < modalOrder.length - 1"
      :page-link="modalPageLink"
      :project-name="openEpicProject?.name || ''"
      :can-manage="Boolean(openEpicProject?.canManage)"
      :reload-token="paneReload"
      @close="closeTaskModal"
      @step="stepTaskModal"
      @navigate="onModalNavigate"
    />
    <TaskMoveDialog
      :tasks="moveTasks"
      :destinations="moveDestinations"
      :organization-id="listOrganizationId || ''"
      :switch-generation="switchGeneration"
      :initial="moveInitial"
      @close="closeMoveDialog"
      @moved="onTasksMoved"
    />
    <Sheet :open="planOpen && paneMedia === false" @update:open="(value) => !value && closePlan()">
      <SheetContent
        side="right"
        class="flex h-full w-full flex-col gap-0 p-0 sm:max-w-md [&>button.absolute]:hidden"
        data-testid="task-plan-sheet"
      >
        <SheetTitle class="sr-only">Plan suggestions</SheetTitle>
        <SheetDescription class="sr-only">Suggestions for this project's plan</SheetDescription>
        <TaskPlanPanel
          v-if="planOpen && paneMedia === false"
          :project-id="singleProjectId"
          :project-name="planProjectName"
          :auto-ask="planAsk"
          @asked="planAsk = false"
          @close="closePlan"
          @edges="planEdges = $event"
          @show="onPlanShowFromSheet"
          @open-task="openTaskFromMap"
          @new-task="openPlanNewTask"
          @from-library="openPlanLibrary"
          @applied="mapRefresh++"
        />
      </SheetContent>
    </Sheet>
    <TaskQuickCreateDialog
      v-model:open="showCreate"
      :project-id="createOverride || createProjectId"
      allow-personal
      :project-choices="createChoices"
      :workspace-id="listOrganizationId"
      :switch-generation="switchGeneration"
      :default-epic-id="createDefaultEpicId"
      :default-label-names="createDefaultLabelNames"
      :defaults-loading="createDefaultsLoading"
      :lists-project-id="''"
      :initial-description="createText"
      :initial-title="createTitle"
      @created="onCreated"
    />
    <TaskWaitingDialog
      :open="waitingAsk.open"
      :count="waitingAsk.count"
      @update:open="onWaitingAskOpen"
      @confirm="onWaitingAskConfirm"
    />
    <LazyTaskSortRounds
      v-if="sortOpen && singleProjectId"
      :project-id="singleProjectId"
      :project-name="sortProjectName"
      @close="sortOpen = false"
      @applied="onSortApplied"
    />
    <LazyTaskMeeting
      v-if="meetingOpen && singleProjectId"
      :project-id="singleProjectId"
      :project-name="sortProjectName"
      :sort-enabled="sortEnabled"
      :can-manage="Boolean(settingsLink)"
      :organization-id="listOrganizationId || ''"
      @close="onMeetingClose"
    />
    <TaskLibraryDialog
      v-model:open="showLibrary"
      :projects="realProjects"
      :default-project-id="libraryProjectId"
      :default-epic-id="libraryEpicId"
      :organization-id="listOrganizationId || ''"
      :suggested-titles="librarySuggestion ? librarySuggestion.titles : []"
      @added="onLibraryAdded"
    />
  </PageContainer>
</template>

<script>
import { toast } from 'vue-sonner'
import { loadActiveProject } from '~/lib/active-project'
import { apiErrorMessage } from '~/lib/api-error'
import { setPageCommands, clearPageCommands } from '~/lib/command-palette'
import { DUE_FILTER_OPTIONS } from '~/lib/task-due'
import { areaColorVar } from '~/lib/task-areas'
import taskActionsMixin from '~/lib/task-actions-mixin'
import taskWaitingAskMixin from '~/lib/task-waiting-ask-mixin'
import taskViewsMixin from '~/lib/task-views-mixin'
import {
  groupTasksForView,
  listQueryKey,
  projectFilterLabel,
  taskListQuery,
  taskLoadMinimum,
  TASK_PAGE_SIZE,
} from '~/lib/task-page'
import { rememberReminderTimeZone } from '~/lib/task-time-zone'
import { loadScopedList, resetScopedLists, scopedListData } from '~/lib/task-scoped-lists'
import { isUnknownSaveOutcome, noteServerClock, queueTaskSave, taskSaveFetchOptions } from '~/lib/task-save-queue'
import { todayInZone } from '~/lib/task-timeline'
import {
  defaultViewState,
  isProjectIdFilter,
  PROJECT_FILTER_NONE,
  STATUS_FILTERS,
  unsavedViewKeys,
} from '~/lib/task-view-config'
import { ACTIVE_PROJECT_PARAM } from '~/lib/sidebar-nav'
import { isViewLayout, projectPresetOf, projectPresetQuery } from '~/lib/task-entry'
import {
  PERSONAL_SPACE,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  TASK_TYPES,
  TASK_TYPE_LABELS,
} from '~/lib/tasks'
import {
  draggedPaneWidth,
  fittedPaneWidth,
  isTypingTarget,
  loadPanePrefs,
  PANE_COMPACT_BELOW,
  PANE_DEFAULT_WIDTH,
  PANE_DOCK_MEDIA_QUERY,
  PANE_HIDE_BELOW,
  PANE_KEY_STEP,
  PANE_LIST_MIN_WIDTH,
  PANE_MAX_WIDTH,
  PANE_MIN_WIDTH,
  paneFits,
  savePanePrefs,
  stepTaskKey,
} from '~/lib/task-pane'
import { epicPageLink, epicPanelQuery, isEpicKey } from '~/lib/task-epic'
import { subscribeTaskChannels } from '~/lib/tasks-realtime'
import { appendTasks, isQuickCreateKey, rereadTaskPages, taskHref } from '~/lib/tasks-view'

/** One empty list of proposed links, so the Map's layout is not recomputed on every render. */
const NO_EDGES = Object.freeze([])
/** The per-project choice lists of the filter chips (`lib/task-scoped-lists.ts`). */
const SCOPED_LISTS = ['people', 'labels', 'epics', 'areas']
const COUNTS_DEBOUNCE_MS = 800
/** The longest time between the presses of a double-click that lands on the sheet its first click opened. */
const SLOW_DOUBLE_CLICK_MS = 700

/**
 * The one Tasks page (Stage 11). A view (built-in My tasks or All tasks, or a saved view) decides which tasks show;
 * project is just a filter. Filters, layout and sort live in the URL on top of the open view, so a change that is not
 * saved yet is a URL that differs from it (`lib/task-views-mixin.ts`). Data comes from `/api/tasks/list` for the
 * active workspace plus the caller's personal tasks.
 */
export default {
  name: 'TasksPage',
  mixins: [taskViewsMixin, taskActionsMixin, taskWaitingAskMixin],
  data() {
    return {
      state: defaultViewState(),
      // The Move dialog's tasks (empty: closed) and the destination it opens with.
      moveTasks: [],
      moveInitial: '',
      lastQueryKey: '',
      tasks: [],
      projects: [],
      hasMore: false,
      loading: true,
      loadingMore: false,
      error: null,
      refreshError: null,
      moreError: null,
      refreshQueued: false,
      request: 0,
      counts: {},
      countsTimer: null,
      countsRequest: 0,
      // Sort in rounds: how many new tasks the filtered project has (0: no button, no banner), and the open view.
      sortCount: 0,
      sortCountRequest: 0,
      sortOpen: false,
      // Meeting mode (Stage 12H): the open meeting view, and a token that re-reads the meeting card.
      meetingOpen: false,
      meetingReload: 0,
      /**
       * The workspace shows the meeting (Workspace settings → Tasks planning), from the Sort count read; null until
       * known for the project (the button waits, so a switched-off meeting never flashes).
       */
      meetingEnabled: null,
      /** The workspace shows Sort in rounds (also inside the meeting). */
      sortEnabled: true,
      // Choices of the filter chips for the projects in view (`lib/task-scoped-lists.ts`); areas (Stage 12G) also
      // order Group by area.
      ...scopedListData('people'),
      ...scopedListData('labels'),
      ...scopedListData('epics'),
      ...scopedListData('areas'),
      // Bumped on realtime changes: the Map reads again.
      mapRefresh: 0,
      // Stage 12I: the ticked proposed links of the Plan suggestions panel, drawn on the epic map.
      planEdges: [],
      // New task from a "missing tasks" suggestion starts in that epic, with that title.
      createEpicId: '',
      createTitle: '',
      // Plan with AI was just opened by a click: the panel asks the AI at once when nothing is open (never on a
      // reload, Back or a resize, which would spend the workspace's budget unasked).
      planAsk: false,
      // Phones: Show closed the sheet onto the map; the ticked suggestions stay drawn until it is closed for good.
      planPeek: false,
      searchOpen: Boolean(this.$route.query.q),
      searchText: typeof this.$route.query.q === 'string' ? this.$route.query.q : '',
      // The `q` last read from or written to the URL: a different one there came from navigation, not typing.
      routeSearch: typeof this.$route.query.q === 'string' ? this.$route.query.q : '',
      searchTimer: null,
      showCreate: this.$route.query.new === '1',
      showLibrary: false,
      // Stage 12J: From library on an epic: its project and epic instead of the list's.
      libraryOverride: null,
      // Plan with AI's missing tasks opening From library: { epicId, titles } (null for New task ▾ From library).
      librarySuggestion: null,
      // What the new task's description starts with (`?text=`, the command palette's "Create task" from a search).
      createText:
        this.$route.query.new === '1' && typeof this.$route.query.text === 'string' ? this.$route.query.text : '',
      listOrganizationId: '',
      // A saved-view link being looked up in another workspace, and workspace switches seen (newest wins).
      resolvingView: '',
      workspaceGeneration: 0,
      // Moves as soon as a workspace switch is announced (before the new context or views arrive): answers of view
      // saves and Move batches started before it are not applied, and a Move batch stops.
      switchGeneration: 0,
      // The People board: who the list offers, a reassignment in flight, a personal task waiting for a project.
      boardPeople: [],
      assigning: false,
      personalAssign: null,
      personalAssignProject: '',
      // Where this opening of New task puts the task when it is not the filter's project (New personal task).
      createOverride: '',
      showSave: false,
      showViews: false,
      userId: null,
      unsubscribe: null,
      subscribedKey: '',
      unregisterReconnect: null,
      left: false,
      started: false,
      // The docked task pane (#230): whether the screen is wide enough (null until measured), its remembered width,
      // hidden state and parts, the room it shares with the list, its height, and a resize drag in progress.
      // Mounted in the browser: New task works from here (a click before it would be lost).
      hydrated: false,
      paneMedia: null,
      // Bumped when the large modal closes: the pane and the sheet read their task again.
      paneReload: 0,
      /** A row click waiting to open the sheet, so a double-click can open the modal instead. */
      rowClickTimer: null,
      /** The last press (`{ type, x, y, at }`), and the row press that opened the sheet, for slow double-clicks. */
      lastPress: null,
      sheetPress: null,
      panePrefs: { width: PANE_DEFAULT_WIDTH, hidden: false, off: [] },
      paneRoom: 0,
      paneHeight: 0,
      paneDrag: null,
      // My focus's rows in display order (Stage 12E), for the arrow keys and the task modal.
      focusOrder: [],
      paneMinWidth: PANE_MIN_WIDTH,
      paneMaxWidth: PANE_MAX_WIDTH,
      layouts: [
        { value: 'list', label: 'List', icon: 'lucide:list' },
        { value: 'board', label: 'Board', icon: 'lucide:kanban' },
        { value: 'people', label: 'People', icon: 'lucide:users' },
        { value: 'timeline', label: 'Timeline', icon: 'lucide:chart-gantt' },
        { value: 'map', label: 'Map', icon: 'lucide:map' },
      ],
    }
  },
  computed: {
    /**
     * Wide enough for the docked pane: from 1024px, with room for the list and the pane (null: not measured yet). The
     * timeline needs its width: there the task opens in the sheet.
     */
    paneCanDock() {
      if (this.paneMedia === null) return null
      // The timeline needs its width; Plan suggestions (12I) take the pane's place next to the map.
      if (!this.paneMedia || this.state.layout === 'timeline' || this.planOpen) return false
      return paneFits(this.paneRoom)
    },
    /** The pane is docked next to the list (true), the task opens in a sheet (false), or not measured yet (null). */
    paneDocked() {
      if (this.paneCanDock === null) return null
      return this.paneCanDock && !this.panePrefs.hidden
    },
    /** Its drawn width: the chosen one, narrowed so the list keeps its room; during a drag, under the pointer. */
    /** The widest the pane can be here (the list keeps its minimum). */
    paneFittedMax() {
      return fittedPaneWidth(this.paneMaxWidth, this.paneRoom)
    },
    paneWidth() {
      if (this.paneDrag) {
        const limit = this.paneRoom > 0 ? Math.max(PANE_MIN_WIDTH, this.paneRoom - PANE_LIST_MIN_WIDTH) : PANE_MAX_WIDTH
        return Math.min(this.paneDrag.width, limit)
      }
      return fittedPaneWidth(this.panePrefs.width, this.paneRoom)
    },
    paneCompact() {
      return this.paneWidth < PANE_COMPACT_BELOW
    },
    /** Letting go of the drag now hides the pane. */
    paneWillHide() {
      return Boolean(this.paneDrag && this.paneDrag.width < PANE_HIDE_BELOW)
    },
    changedKeys() {
      return this.changedViewKeys(this.state)
    },
    /**
     * A project's Tasks (Stage 12E): which of its views column's presets shows (All tasks, Assigned to me, an epic),
     * or null for other changes.
     */
    projectPreset() {
      if (this.taskEntry !== 'project') return null
      return projectPresetOf(this.state, unsavedViewKeys(this.changedKeys))
    },
    /**
     * Changes that are not saved in a view: the project entry's presets are not, and neither are display choices
     * (layout, timeline scale and lanes), which are not filters.
     */
    unsavedKeys() {
      return this.projectPreset ? [] : unsavedViewKeys(this.changedKeys)
    },
    /** My focus shows as its own sections (Stage 12E), in the list layout. */
    showFocus() {
      return this.state.layout === 'list' && this.state.group === 'focus'
    },
    entryProjectName() {
      const id = this.singleProjectId || this.entryProjectId
      return this.projects.find((project) => project.id === id)?.name || ''
    },
    /** What the title stands under: the project of its Tasks, or My tasks. */
    headerCrumb() {
      if (this.taskEntry === 'project') return this.entryProjectName
      return 'My tasks'
    },
    pageTitle() {
      if (this.taskEntry === 'project') return this.entryProjectName ? `Tasks · ${this.entryProjectName}` : 'Tasks'
      return 'My tasks'
    },
    /** The filter's project when it names one project (No project included): epics, settings and its ⋯ menu. */
    singleProjectId() {
      if (isProjectIdFilter(this.state.project)) return this.state.project
      if (this.state.project === PROJECT_FILTER_NONE) return this.workspaceProject?.id || ''
      return ''
    },
    sortProjectName() {
      return this.projects.find((project) => project.id === this.singleProjectId)?.name || ''
    },
    workspaceProject() {
      return this.projects.find((project) => project.isWorkspace) || null
    },
    noEdges() {
      return NO_EDGES
    },
    /** Plan with AI (Stage 12I) works on one real project (not No project). */
    planAvailable() {
      return Boolean(this.singleProjectId) && isProjectIdFilter(this.state.project)
    },
    /** The panel is open (`?plan=1`, kept across the map's epics) on the Map of one project. */
    planOpen() {
      return this.$route.query.plan === '1' && this.planAvailable && this.state.layout === 'map'
    },
    planProjectName() {
      return this.projects.find((project) => project.id === this.singleProjectId)?.name || 'Project'
    },
    realProjects() {
      return this.projects.filter((project) => !project.isPersonal)
    },
    /** Projects in view whose Tasks settings the person may change (project admins). */
    manageableProjects() {
      return this.realProjects.filter((project) => project.canManage)
    },
    /** Projects that can be connected to GitHub (No project cannot). */
    githubSettingsProjects() {
      return this.manageableProjects.filter((project) => !project.isWorkspace)
    },
    /**
     * The view shows one project (or No project): the gear goes straight to its settings when the person manages it,
     * and is not shown when they do not. Personal tasks have no Tasks settings.
     */
    settingsLink() {
      const id = this.singleProjectId
      if (!id) return null
      return this.manageableProjects.some((project) => project.id === id)
        ? { path: '/tasks/settings', query: { project: id } }
        : null
    },
    /** Every project or several in view: the menu, with each managed project's settings and GitHub repositories. */
    showSettingsMenu() {
      const scoped = this.singleProjectId || this.state.project === 'personal'
      return !scoped && this.manageableProjects.length > 0
    },
    /** A project shortcut is open: All tasks with only a project filter on top. */
    projectShortcut() {
      if (this.activeViewKey !== 'all') return ''
      const keys = this.unsavedKeys
      return keys.length === 1 && keys[0] === 'project' ? this.state.project : ''
    },
    headerTitle() {
      if (this.taskEntry === 'project') {
        if (this.projectPreset?.kind === 'mine') return 'Assigned to me'
        if (this.projectPreset?.kind === 'epic') {
          const epic = this.epics.find((item) => item.id === this.projectPreset.epicId)
          if (epic) return epic.title
        }
        return 'Tasks'
      }
      if (this.projectShortcut) return projectFilterLabel(this.projectShortcut, this.projects)
      return this.activeViewName
    },
    projectOptions() {
      return [
        { value: '', label: 'Any project' },
        { value: PERSONAL_SPACE, label: 'Personal', hint: 'Only you' },
        { value: PROJECT_FILTER_NONE, label: 'No project', hint: 'Team' },
        ...this.realProjects
          .filter((project) => !project.isWorkspace)
          .map((project) => ({ value: project.id, label: project.name })),
      ]
    },
    assigneeOptions() {
      const options = [
        { value: '', label: 'Anyone' },
        { value: 'mine', label: 'Mine', hint: 'Assigned to me + personal' },
        { value: 'none', label: 'Unassigned' },
        ...this.people.map((person) => ({ value: person.id, label: person.name })),
      ]
      // A person filter from a view or link stays readable before the people are loaded.
      const value = this.state.assignee
      if (value && !options.some((option) => option.value === value)) options.push({ value, label: 'Someone' })
      return options
    },
    statusOptions() {
      const labels = { open: 'Open', '': 'Any status', done: 'Done' }
      return [
        ...['open', '', 'done'].map((value) => ({ value, label: labels[value] })),
        ...STATUS_FILTERS.filter((value) => value !== 'open' && value !== 'done').map((value) => ({
          value,
          label: TASK_STATUS_LABELS[value],
        })),
      ]
    },
    typeOptions() {
      return [{ value: '', label: 'Any type' }, ...TASK_TYPES.map((v) => ({ value: v, label: TASK_TYPE_LABELS[v] }))]
    },
    priorityOptions() {
      return [
        { value: '', label: 'Any priority' },
        ...TASK_PRIORITIES.map((v) => ({ value: v, label: TASK_PRIORITY_LABELS[v] })),
      ]
    },
    /** Computed Ready / Blocked (Stage 12A). */
    readinessOptions() {
      return [
        { value: '', label: 'Ready or not' },
        { value: 'ready', label: 'Ready to start' },
        { value: 'blocked', label: 'Blocked' },
      ]
    },
    dueOptions() {
      return [{ value: '', label: 'Any due date' }, ...DUE_FILTER_OPTIONS]
    },
    labelOptions() {
      // Labels match by name across projects: one option per name.
      const byName = new Map()
      for (const label of this.labels) {
        const key = label.name.toLowerCase()
        if (!byName.has(key)) byName.set(key, label)
      }
      const chosen = this.state.labels && this.state.labels !== 'none' ? this.state.labels.split(',') : []
      const options = [
        { value: '', label: 'Any label' },
        { value: 'none', label: 'No label' },
        ...[...byName.values()]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((label) => ({ value: label.id, label: label.name, color: label.color })),
      ]
      for (const id of chosen) if (!options.some((o) => o.value === id)) options.push({ value: id, label: 'Label' })
      return options
    },
    epicOptions() {
      return [
        { value: '', label: 'Any epic' },
        { value: 'none', label: 'No epic' },
        ...this.epics.map((epic) => ({ value: epic.id, label: `${epic.key} ${epic.title}` })),
      ]
    },
    /** Areas match by name across projects (Stage 12G): one option per name. */
    areaOptions() {
      const byName = new Map()
      for (const area of this.areas) {
        const key = area.name.toLowerCase()
        if (!byName.has(key)) byName.set(key, area)
      }
      const options = [
        { value: '', label: 'Any area' },
        { value: 'none', label: 'No area' },
        ...[...byName.values()].map((area) => ({ value: area.id, label: area.name, color: areaColorVar(area.color) })),
      ]
      const value = this.state.area
      if (value && !options.some((option) => option.value === value)) options.push({ value, label: 'Area' })
      return options
    },
    /** The epic the Map shows (`?mapEpic=`, not part of views). */
    mapEpicRef() {
      const value = this.$route.query.mapEpic
      return typeof value === 'string' ? value : ''
    },
    groupOptions() {
      return [
        { value: 'none', label: 'None' },
        { value: 'focus', label: 'My focus' },
        { value: 'mine', label: 'Assigned / Personal' },
        { value: 'project', label: 'Project' },
        { value: 'status', label: 'Status' },
        { value: 'assignee', label: 'Assignee' },
        { value: 'due', label: 'Due date' },
        { value: 'label', label: 'Label' },
        { value: 'area', label: 'Area' },
      ]
    },
    sortOptions() {
      return [
        { value: 'updated', label: 'Updated' },
        { value: 'created', label: 'Created' },
        { value: 'due', label: 'Due date' },
        { value: 'priority', label: 'Priority' },
        { value: 'key', label: 'Key' },
      ]
    },
    timelineLaneOptions() {
      if (this.singleProjectId) {
        return [
          { value: 'epic', label: 'Rows by epic' },
          { value: 'assignee', label: 'Rows by assignee' },
        ]
      }
      return [
        { value: 'project', label: 'Rows by project' },
        { value: 'assignee', label: 'Rows by assignee' },
      ]
    },
    /** One project in view: rows by epic instead of a single project row; epics need one project. */
    timelineLanes() {
      if (this.singleProjectId) return this.state.lanes === 'project' ? 'epic' : this.state.lanes
      return this.state.lanes === 'epic' ? 'project' : this.state.lanes
    },
    groups() {
      // My focus: its rows in the order it shows them (Today first, suggestions, Done this week).
      if (this.showFocus) return [{ id: 'focus', label: '', tasks: this.focusOrder }]
      const assignee = this.state.assignee || ''
      const assigneeName = this.people.find((person) => person.id === assignee)?.name || ''
      return groupTasksForView(this.tasks, this.state.group, this.projects, todayInZone(), {
        assignee,
        assigneeName,
        areaOrder: this.areas.map((area) => area.name),
      })
    },
    countText() {
      const n = this.tasks.length
      return `${n}${this.hasMore ? '+' : ''} ${n === 1 && !this.hasMore ? 'task' : 'tasks'}`
    },
    emptyText() {
      if (unsavedViewKeys(this.changedKeys).length || this.currentSearch()) return 'No tasks match these filters.'
      if (this.activeViewKey === 'my' || this.activeViewKey === 'focus') {
        return 'Nothing assigned to you and no personal tasks. Press N to add one.'
      }
      return 'No tasks here yet. Press N to add one.'
    },
    /** The task open in the detail panel (`?task=<key>`), and its row when the list has it. */
    openTaskKey() {
      const key = this.$route.query.task
      return typeof key === 'string' ? key : ''
    },
    openTaskProject() {
      const space = this.$route.query.taskProject
      return typeof space === 'string' ? space : ''
    },
    openTaskHint() {
      return this.tasks.find((task) => task.key === this.openTaskKey) || null
    },
    /** Stage 12J: `?task=` names an epic (`KEY-E<n>`): the epic panel and the epic's large view show it. */
    openIsEpic() {
      return isEpicKey(this.openTaskKey)
    },
    openEpicProject() {
      return this.openIsEpic ? this.realProjects.find((project) => project.id === this.openTaskProject) || null : null
    },
    /** The one epic the list is filtered to (a project's epic preset or filter), for "Open epic". */
    filteredEpic() {
      const id = this.state.epic
      if (!this.singleProjectId || !id || id === 'none' || id.includes(',')) return null
      const epic = this.epics.find((item) => item.id === id)
      return epic ? { key: epic.key, projectId: this.singleProjectId } : null
    },
    /** What the epic panel asks of the page (docked and sheet). */
    epicPanelHandlers() {
      return {
        onClose: this.closeTaskPanel,
        onOpenFull: (epic) => this.openEpicPanel({ key: epic.key, projectId: this.openTaskProject }, { full: true }),
        onOpenTask: (task) => this.$router.push(this.taskLink(task)),
        onOpenEpic: (epic) => this.openEpicPanel(epic),
        onAddTask: (epic) => this.openEpicCreate(epic),
        onFromLibrary: (epic) => this.openEpicLibrary(epic),
        onOpenMap: (epic) => this.openEpicMap(epic),
        onChanged: () => this.refresh(),
      }
    },
    /** The large task modal is open (`?full=1` with a task). */
    modalOpen() {
      return this.$route.query.full === '1' && Boolean(this.openTaskKey)
    },
    /** The order the modal steps through: the list as shown (other layouts: as loaded). */
    modalOrder() {
      return this.state.layout === 'list' ? this.groups.flatMap((group) => group.tasks) : this.tasks
    },
    modalIndex() {
      return this.modalOrder.findIndex(
        (task) =>
          task.key === this.openTaskKey &&
          (!this.openTaskProject || (task.projectId || PERSONAL_SPACE) === this.openTaskProject)
      )
    },
    modalPosition() {
      return this.modalIndex >= 0 ? `${this.modalIndex + 1} / ${this.modalOrder.length}${this.hasMore ? '+' : ''}` : ''
    },
    /** This view without the open task: where the task page's Back leads. */
    listUrl() {
      const query = { ...this.$route.query }
      delete query.task
      delete query.taskProject
      delete query.full
      return this.$router.resolve({ path: '/tasks', query }).fullPath
    },
    modalPageLink() {
      if (!this.openTaskKey) return null
      if (this.openIsEpic) return epicPageLink({ key: this.openTaskKey, projectId: this.openTaskProject })
      const space = this.openTaskProject
      return taskHref(
        { key: this.openTaskKey, projectId: space && space !== PERSONAL_SPACE ? space : null },
        this.listUrl
      )
    },
    /** New task in the filtered project starts in the filtered epic, so the task stays in view. */
    createDefaultEpicId() {
      if (this.createEpicId) return this.createEpicId
      const epic = this.state.epic
      return this.singleProjectId && epic && epic !== 'none' && !this.createOverride ? epic : ''
    },
    /** ...and with the filtered labels (by name: the destination's labels of those names). */
    createDefaultLabelNames() {
      const labels = this.state.labels
      if (!labels || labels === 'none' || this.createOverride) return []
      const ids = labels.split(',')
      return [...new Set(this.labels.filter((label) => ids.includes(label.id)).map((label) => label.name))]
    },
    /** The label filter's names are not known yet (the labels of the projects in view are still loading). */
    createDefaultsLoading() {
      const labels = this.state.labels
      if (!labels || labels === 'none' || this.createOverride) return false
      // A failed load does not block Create (the labels chip shows the error and Retry).
      return !this.labelsError && this.labelsFor !== this.labelProjectIds().join(',')
    },
    /**
     * Where New task puts a task: the project filter's project; Personal for the Personal filter and for "mine" (My
     * tasks: an unassigned team task would drop out of the view); otherwise No project, so people can be assigned.
     */
    createProjectId() {
      if (isProjectIdFilter(this.state.project)) return this.state.project
      if (this.state.project === PERSONAL_SPACE || this.state.assignee === 'mine') return PERSONAL_SPACE
      return this.workspaceProject?.id || PROJECT_FILTER_NONE
    },
    /** The library dialog's project: the one in view, else the first real project. */
    libraryProjectId() {
      if (this.libraryOverride) return this.libraryOverride.projectId
      return this.singleProjectId || ''
    },
    libraryEpicId() {
      if (this.libraryOverride) return this.libraryOverride.epicId
      if (this.librarySuggestion) return this.librarySuggestion.epicId
      const epic = this.state.epic
      return this.singleProjectId && epic && epic !== 'none' ? epic : ''
    },
    createChoices() {
      const real = this.realProjects.filter((project) => !project.isWorkspace)
      const workspace = this.workspaceProject
      return [
        { id: workspace ? workspace.id : PROJECT_FILTER_NONE, name: 'No project' },
        ...real.map((project) => ({ id: project.id, name: project.name })),
      ]
    },
    /** Where the actions sheet can move a task: No project and the workspace's projects. */
    moveChoices() {
      return this.createChoices
    },
    /** The Move dialog's destinations: the same, as `{ id, name }`. */
    moveDestinations() {
      return this.createChoices.map((choice) => ({ id: choice.id, name: choice.name }))
    },
  },
  watch: {
    // Another project: suggestions drawn for the last one go.
    singleProjectId() {
      this.planEdges = []
      this.planPeek = false
    },
    paneDocked(now, before) {
      // The pane went away (the timeline, a narrower window): its task does not jump into a sheet over the list.
      if (before === true && now === false && this.openTaskKey && !this.modalOpen) this.closeTaskPanel()
      this.$nextTick(this.measurePane)
    },
    showCreate(open) {
      if (!open) {
        this.createOverride = ''
        this.createText = ''
        this.createEpicId = ''
        this.createTitle = ''
      }
      // `?new=1` (a link or the command palette) opened the dialog: the URL drops it, so Back or a reload does not
      // open it again.
      if (open && this.$route.query.new) {
        const query = { ...this.$route.query }
        delete query.new
        delete query.text
        this.$router.replace({ query })
      }
      // A label filter's names are needed for the new task's default labels.
      else if (this.createDefaultsLoading && !this.labelsLoading) this.loadLabels()
    },
    // Another entry (the views sheet's links): the sheet closes; a project's Tasks reads its remembered layout.
    taskEntry(entry) {
      this.showViews = false
      if (entry === 'project' && this.projectLayout === null && this.started) this.loadProjectLayout()
    },
    '$route.query'(next, previous) {
      // Another view picked (or navigation to one): a search still being typed for the old one is dropped.
      if ((next?.view || '') !== (previous?.view || '')) {
        clearTimeout(this.searchTimer)
        const search = typeof next?.q === 'string' ? next.q : ''
        if (this.searchText.trim() !== search) {
          this.searchText = search
          this.$nextTick(() => clearTimeout(this.searchTimer))
        }
      }
      this.syncViewState()
    },
    // A view saved, renamed or deleted: its count (and the others) follow.
    taskViews() {
      if (this.started) this.scheduleCounts()
    },
    singleProjectId(id) {
      this.sortCount = 0
      if (!id) this.sortOpen = false
      this.meetingOpen = false
      if (this.hydrated) this.loadSortCount()
    },
    searchText() {
      clearTimeout(this.searchTimer)
      this.searchTimer = setTimeout(() => this.applySearch(), 300)
    },
  },
  created() {
    useHead({ title: () => this.pageTitle })
    this.state = this.viewStateFromRoute()
  },
  async mounted() {
    // Opened with `?new=1`: the dialog is open from the first paint; the URL drops the flag.
    if (this.showCreate && this.$route.query.new) {
      const query = { ...this.$route.query }
      delete query.new
      delete query.text
      this.$router.replace({ query })
    }
    this.hydrated = true
    rememberReminderTimeZone()
    document.addEventListener('keydown', this.onKeydown)
    window.addEventListener('pointerdown', this.onPointerDown, true)
    this.setupPane()
    setPageCommands(this, {
      handlers: {
        'tasks.new': { run: (text) => this.openCreate('', text), shortcut: ['N'] },
        'tasks.new-personal': { run: () => this.openCreate(PERSONAL_SPACE) },
      },
      actions: this.taskActionCommands(),
    })
    if (this.$realtime?.onReconnect) this.unregisterReconnect = this.$realtime.onReconnect(() => this.refresh())
    window.addEventListener('veerify:active-project-changed', this.onWorkspaceChanged)
    $fetch('/api/auth/session')
      .then((session) => {
        if (this.left) return
        this.userId = session?.data?.user?.id || null
        this.startRealtime()
      })
      .catch(() => {})
    // The menu's project Tasks before the active project was known (`project=active`), and the layout it opens with.
    await Promise.all([this.resolveActiveProjectParam(), this.loadProjectLayout()])
    if (this.left) return
    // A saved view of another workspace: switch there first, then load that workspace's views.
    if (!this.isBuiltinKey(this.activeViewKey)) await this.followViewWorkspace()
    if (this.left) return
    // A saved view named in the URL decides the first load: wait for the saved views (not the built-in ones).
    const savedFirst = !this.isBuiltinKey(this.activeViewKey)
    const views = this.loadTaskViews({ wait: 'saved' })
    if (savedFirst) await views
    if (this.left) return
    this.state = this.viewStateFromRoute()
    this.started = true
    await this.load()
    this.loadCounts()
  },
  beforeUnmount() {
    this.left = true
    this.request++
    clearTimeout(this.countsTimer)
    clearTimeout(this.searchTimer)
    clearTimeout(this.rowClickTimer)
    document.removeEventListener('keydown', this.onKeydown)
    window.removeEventListener('pointerdown', this.onPointerDown, true)
    this.teardownPane()
    clearPageCommands(this)
    window.removeEventListener('veerify:active-project-changed', this.onWorkspaceChanged)
    this.stopRealtime()
    if (this.unregisterReconnect) this.unregisterReconnect()
  },
  methods: {
    listQuery(offset = 0, limit = TASK_PAGE_SIZE) {
      return taskListQuery(this.state, { offset, limit, today: todayInZone(), q: this.currentSearch() })
    },
    currentSearch() {
      const q = this.$route.query.q
      return typeof q === 'string' ? q : ''
    },

    /** Applies a filter now and records it in the URL; reloads only when the request changes. */
    setFilter(name, value) {
      // A project's Tasks remembers its layout for the person (Stage 12E): the base follows, so the URL stays short.
      if (name === 'layout' && this.taskEntry === 'project' && isViewLayout(value) && value !== this.projectLayout) {
        this.projectLayout = value
        $fetch('/api/tasks/preferences', { method: 'PUT', body: { projectLayout: value } }).catch(() => {})
      }
      const next = { ...this.state, [name]: value }
      if (name === 'project') next.epic = ''
      if (JSON.stringify(next) === JSON.stringify(this.state)) return
      const before = listQueryKey(this.state, this.currentSearch())
      this.state = next
      this.writeViewState(next)
      // Group by area orders its groups by the areas' lanes (Stage 12G); grouping alone does not reload the list.
      if (name === 'group' && value === 'area') this.loadAreas()
      if (listQueryKey(next, this.currentSearch()) !== before) this.load()
    },

    /** The URL's view or filters changed (a view picked, back/forward, a link). */
    syncViewState() {
      if (this.$route.path !== '/tasks' || !this.started) return
      if (this.$route.query.project === ACTIVE_PROJECT_PARAM) {
        this.resolveActiveProjectParam()
        return
      }
      // A saved view this workspace does not list (a link followed inside the app): find its workspace first,
      // instead of loading the fallback filters.
      if (this.taskViewsLoaded && !this.isBuiltinKey(this.activeViewKey) && !this.activeTaskView) {
        this.resolveUnknownView()
        return
      }
      const next = this.viewStateFromRoute()
      const search = this.currentSearch()
      if (search !== this.routeSearch) {
        this.routeSearch = search
        if (search !== this.searchText.trim()) this.searchText = search
        if (search) this.searchOpen = true
      }
      const reload = listQueryKey(next, search) !== this.lastQueryKey
      this.state = next
      if (reload) this.load()
    },

    /** My tasks' project links (Stage 12E): that project's Tasks; Personal stays a filter of All tasks. */
    selectProject(projectId) {
      if (projectId === PERSONAL_SPACE) {
        this.selectTaskView('all', { project: projectId })
        return
      }
      const id = projectId === PROJECT_FILTER_NONE ? this.workspaceProject?.id || PROJECT_FILTER_NONE : projectId
      this.$router.push({ path: '/tasks', query: { project: id } })
    },

    /** A project's Tasks: All tasks, Assigned to me or an epic from its views column. */
    selectProjectPreset(preset) {
      const id = this.singleProjectId || this.entryProjectId
      if (!id) return
      this.$router.replace({ query: projectPresetQuery(id, preset) })
    },

    /** `project=active` (the menu's link before the active project was known): the active project's id. */
    async resolveActiveProjectParam() {
      if (this.$route.query.project !== ACTIVE_PROJECT_PARAM) return
      const context = await loadActiveProject().catch(() => null)
      if (this.left || this.$route.query.project !== ACTIVE_PROJECT_PARAM) return
      const id = context?.scope === 'all' ? '' : context?.project?.id || ''
      const query = { ...this.$route.query }
      if (id) query.project = id
      else delete query.project
      await this.$router.replace({ query })
    },

    /** The layout a project's Tasks opens with (the person's last one; the board until then). */
    async loadProjectLayout() {
      // Read whatever the entry: a later move to a project's Tasks then opens in that layout at once.
      try {
        const response = await $fetch('/api/tasks/preferences')
        if (!this.left) this.projectLayout = response?.data?.projectLayout || null
      } catch {
        // The board.
      }
    },

    pickFromSheet(action, value) {
      this.showViews = false
      action(value)
    },

    toggleSearch() {
      this.searchOpen = !this.searchOpen
      if (this.searchOpen) this.$nextTick(() => this.$refs.search?.$el?.focus?.())
      else if (this.searchText) this.searchText = ''
    },

    applySearch() {
      const q = this.searchText.trim()
      const query = { ...this.$route.query }
      if (q) query.q = q
      else delete query.q
      if ((query.q || '') === (this.$route.query.q || '')) return
      this.routeSearch = q
      this.$router.replace({ query })
    },

    /** `followViewWorkspace` for a view link opened after the first load; a view nowhere to be found is dropped. */
    async resolveUnknownView() {
      const key = this.activeViewKey
      if (this.resolvingView === key) return
      this.resolvingView = key
      try {
        const switched = await this.followViewWorkspace()
        // Switched: onWorkspaceChanged reloads the views and the list. Else the list is read again (a view shared
        // a moment ago), and a view still missing is dropped with a notice.
        if (!switched && this.activeViewKey === key && !this.left) await this.loadTaskViews()
      } finally {
        if (this.resolvingView === key) this.resolvingView = ''
      }
    },

    /** Whether a switch event may take the page to another workspace (an event naming one of its projects does not). */
    mayLeaveWorkspace(detail) {
      if (detail?.organizationId) return detail.organizationId !== this.listOrganizationId
      if (detail?.projectId) return !this.projects.some((project) => project.id === detail.projectId)
      return true
    },

    async onWorkspaceChanged(event) {
      // Before the first load (a view link switching workspace), the first load reads the new workspace anyway.
      if (!this.started) return
      // A project's Tasks follows the project switcher (Stage 12E); My tasks stays as it is.
      const switchedTo = event?.detail?.projectId
      if (this.taskEntry === 'project' && switchedTo && switchedTo !== this.state.project) {
        await this.$router.replace({ query: { project: switchedTo } })
      }
      const generation = ++this.workspaceGeneration
      const stale = () => generation !== this.workspaceGeneration || this.left
      // Announced at once, before the new context is known, unless the event says it stays in this workspace (a project
      // of it): answers of view saves, moves and Create made so far are not applied to whatever the page shows next,
      // and view loads still in flight are dropped (reloaded below for the workspace that results).
      if (this.mayLeaveWorkspace(event?.detail)) {
        this.switchGeneration++
        if (this.taskViewsLoading) this.taskViewsRequest++
      }
      // Another active project in the same workspace changes nothing here (project is a filter on this page).
      const context = await loadActiveProject({ force: true }).catch(() => null)
      if (stale()) return
      const organizationId = context?.organization?.id || ''
      if (organizationId && organizationId === this.listOrganizationId) {
        // Back to the workspace the list shows (A → B → A): B's answers are stale, so this workspace's views are read
        // again (also showing a view whose save answer was dropped above), and a list load B interrupted runs again.
        await this.loadTaskViews({ quiet: true })
        if (stale()) return
        if (this.loading) this.load()
        return
      }
      resetScopedLists(this, SCOPED_LISTS, { cancel: true })
      this.request++
      this.loading = true
      // The new workspace's views first: its built-in adjustments decide the filters, an unknown view is dropped.
      // Its projects tell which project filter in the URL still applies (a view link into it keeps its own).
      const [, projects] = await Promise.all([
        this.loadTaskViews({ quiet: true, reset: true }),
        $fetch('/api/tasks/list', { query: { limit: 1 } })
          .then((response) => (response?.data?.projects || []).map((project) => project.id))
          .catch(() => null),
      ])
      if (stale()) return
      const query = { ...this.$route.query }
      const project = String(query.project || '')
      if (isProjectIdFilter(project) && !(projects && projects.includes(project))) {
        // A project of the old workspace (or one not known yet) means nothing here, nor does its epic.
        delete query.project
        delete query.epic
        await this.$router.replace({ query })
        if (stale()) return
      }
      this.state = this.viewStateFromRoute()
      this.load()
      this.loadCounts()
    },

    /** First page for the current filters; older answers still in flight are dropped. */
    async load() {
      const request = ++this.request
      this.lastQueryKey = listQueryKey(this.state, this.currentSearch())
      this.loading = true
      this.loadingMore = false
      this.error = null
      this.moreError = null
      try {
        // Board and People read the whole list: their columns count what is loaded.
        const data = await rereadTaskPages(
          (offset, limit) =>
            $fetch('/api/tasks/list', {
              query: this.listQuery(offset, limit),
              ...(offset === 0 ? { onResponse: noteServerClock } : {}),
            }).then((r) => r.data),
          0,
          taskLoadMinimum(this.state.layout, this.state.group)
        )
        if (request !== this.request) return
        this.apply(data)
        this.refreshError = null
      } catch (err) {
        if (request === this.request) this.error = apiErrorMessage(err, 'Could not load tasks')
      } finally {
        if (request === this.request) {
          this.loading = false
          if (this.refreshQueued) {
            this.refreshQueued = false
            if (!this.error) this.refresh()
          }
        }
      }
    },

    async loadMore() {
      const request = this.request
      this.loadingMore = true
      try {
        const response = await $fetch('/api/tasks/list', { query: this.listQuery(this.tasks.length) })
        if (request !== this.request) return
        // Another workspace by now (switched in another tab): its page does not belong under this list.
        if (response.data.organizationId !== this.listOrganizationId) {
          this.load()
          return
        }
        this.tasks = appendTasks(this.tasks, response.data.tasks || [])
        this.hasMore = Boolean(response.data.hasMore)
        this.moreError = null
      } catch (err) {
        if (request === this.request) this.moreError = apiErrorMessage(err, 'Could not load more tasks')
      } finally {
        if (request === this.request) this.loadingMore = false
      }
    },

    /** Realtime: re-read everything shown so far, quietly; the list stays on errors. */
    async refresh() {
      this.scheduleCounts()
      if (this.loading) {
        this.refreshQueued = true
        return
      }
      if (this.taskWritesInFlight) {
        this.taskRefreshWanted = true
        return
      }
      const request = ++this.request
      this.loadingMore = true
      try {
        const data = await rereadTaskPages(
          (offset, limit) => $fetch('/api/tasks/list', { query: this.listQuery(offset, limit) }).then((r) => r.data),
          this.tasks.length,
          taskLoadMinimum(this.state.layout, this.state.group)
        )
        if (request !== this.request) return
        if (this.taskWritesInFlight) {
          this.taskRefreshWanted = true
          return
        }
        this.apply(data)
        this.refreshError = null
        this.moreError = null
      } catch (err) {
        if (request === this.request) this.refreshError = apiErrorMessage(err, 'Could not refresh tasks')
      } finally {
        if (request === this.request) this.loadingMore = false
      }
    },

    apply(data) {
      this.tasks = data?.tasks || []
      this.projects = data?.projects || []
      // The workspace these projects belong to: No project is made there, whatever another tab switched to.
      const organizationId = data?.organizationId || ''
      // The roster of the workspace read; another workspace's people never stay on the board.
      if (data?.people) this.boardPeople = data.people
      else if (organizationId !== this.listOrganizationId) this.boardPeople = []
      if (organizationId !== this.listOrganizationId) {
        // Dialogs opened for the old workspace (its views, its projects) close rather than act on the new one.
        if (this.personalAssign && !this.assigning) this.personalAssign = null
        if (this.showSave) this.showSave = false
      }
      this.listOrganizationId = organizationId
      this.hasMore = Boolean(data?.hasMore)
      this.pruneTaskSelection()
      this.startRealtime()
      this.loadNamedChoices()
      // A project's Tasks lists its open epics in the views column.
      if (this.taskEntry === 'project' && this.singleProjectId) this.loadEpics()
    },

    /** A filter naming a label, person or epic (a view, a link) shows its name, so its choices load now. */
    loadNamedChoices() {
      const { labels, assignee, epic } = this.state
      if (labels && labels !== 'none') this.loadLabels()
      if (assignee && assignee !== 'mine' && assignee !== 'none') this.loadPeople()
      if (epic && epic !== 'none' && this.singleProjectId) this.loadEpics()
      if ((this.state.area && this.state.area !== 'none') || this.state.group === 'area') this.loadAreas()
    },

    scheduleCounts() {
      clearTimeout(this.countsTimer)
      this.countsTimer = setTimeout(() => this.loadCounts(), COUNTS_DEBOUNCE_MS)
    },

    /** New tasks of the filtered project for Sort in rounds. Extra: a failure just hides the button. */
    async loadSortCount() {
      const request = ++this.sortCountRequest
      const id = this.singleProjectId
      if (!id) {
        this.sortCount = 0
        return
      }
      try {
        const response = await $fetch(`/api/tasks/projects/${encodeURIComponent(id)}/sort`, { query: { count: '1' } })
        // Hidden by the workspace (Workspace settings → Tasks planning): no button, no banner.
        if (request === this.sortCountRequest && !this.left) {
          this.sortCount = response?.data?.enabled === false ? 0 : response?.data?.total || 0
          this.meetingEnabled = response?.data?.tools?.meeting !== false
          this.sortEnabled = response?.data?.enabled !== false
        }
      } catch {
        if (request === this.sortCountRequest) {
          this.sortCount = 0
          // Unknown: the meeting stays offered (its card shows its own state).
          this.meetingEnabled = true
        }
      }
    },

    openMeeting() {
      if (this.singleProjectId) this.meetingOpen = true
    },

    onMeetingClose({ changed } = {}) {
      this.meetingOpen = false
      this.meetingReload++
      if (changed) this.refresh()
    },

    openSort() {
      if (this.singleProjectId) this.sortOpen = true
    },

    onSortApplied({ succeeded, failed, reviewed }) {
      const changed = succeeded ? `Applied ${succeeded} ${succeeded === 1 ? 'change' : 'changes'}` : ''
      const marked = reviewed ? `${reviewed} ${reviewed === 1 ? 'task' : 'tasks'} marked as sorted` : ''
      if (changed || marked) toast.success([changed, marked].filter(Boolean).join(', '))
      if (!failed) this.sortOpen = false
      // The refresh re-reads the counts, the Sort count included.
      this.refresh()
    },

    /** Sidebar counts: built-in views, saved views and projects. Extra: failures keep the last ones. */
    async loadCounts() {
      this.loadSortCount()
      const request = ++this.countsRequest
      try {
        const ids = this.taskViews.slice(0, 25).map((view) => view.id)
        const response = await $fetch('/api/tasks/counts', {
          query: { today: todayInZone(), ...(ids.length ? { views: ids.join(',') } : {}) },
        })
        if (request === this.countsRequest && !this.left) this.counts = response?.data || {}
      } catch {
        // Counts are extra.
      }
    },

    loadPeople() {
      const key = this.state.project || ''
      return loadScopedList(this, 'people', {
        key,
        read: async () => {
          const response = await $fetch('/api/tasks/list', {
            query: { people: '1', limit: '1', ...(key ? { project: key } : {}) },
          })
          return response?.data?.people || []
        },
        current: () => !this.left && (this.state.project || '') === key,
        errorMessage: (err) => apiErrorMessage(err, 'Could not load people'),
      })
    },

    labelProjectIds() {
      return this.singleProjectId ? [this.singleProjectId] : this.realProjects.map((project) => project.id)
    },

    /** Labels of the projects in view (one request per project; labels match by name across them). */
    loadLabels() {
      return this.loadProjectsList('labels', 'Could not load labels')
    },

    /** Areas of the projects in view, in lane order per project (one request per project, like labels). */
    loadAreas() {
      return this.loadProjectsList('areas', 'Could not load areas')
    },

    /** A per-project list (`/api/tasks/projects/<id>/<name>`) of every project in view, as one list. */
    loadProjectsList(name, message) {
      const ids = this.labelProjectIds()
      const key = ids.join(',')
      return loadScopedList(this, name, {
        key,
        read: async () => {
          const lists = await Promise.all(
            ids.slice(0, 30).map((id) => $fetch(`/api/tasks/projects/${encodeURIComponent(id)}/${name}`))
          )
          return lists.flatMap((response) => response?.data || [])
        },
        current: () => !this.left && this.labelProjectIds().join(',') === key,
        errorMessage: (err) => apiErrorMessage(err, message),
      })
    },

    /** The Map's epic (Stage 12G): in the URL so Back returns to the project map; never part of a view. */
    setMapEpic(ref) {
      const query = { ...this.$route.query }
      if (ref) query.mapEpic = ref
      else delete query.mapEpic
      this.$router.push({ query })
    },

    openTaskFromMap(node) {
      this.$router.push(this.taskLink(node))
    },

    /** Plan with AI (Stage 12I): the Map of this project with the suggestions panel (`?plan=1`). */
    openPlan() {
      if (!this.planAvailable) return
      const next = { ...this.state, layout: 'map' }
      const query = { ...this.viewQueryFor(next), plan: '1' }
      this.state = next
      this.planAsk = true
      this.planPeek = false
      this.$router.push({ query })
    },
    closePlan() {
      const query = { ...this.$route.query }
      delete query.plan
      this.planEdges = []
      this.planPeek = false
      this.$router.replace({ query })
    },
    /**
     * On phones the sheet covers the map: Show closes it onto the epic's map and keeps the ticked suggestions drawn
     * there (Plan with AI in the map bar opens the list again).
     */
    onPlanShowFromSheet(epicKey) {
      this.planPeek = true
      const query = { ...this.$route.query }
      delete query.plan
      if (epicKey) query.mapEpic = epicKey
      else delete query.mapEpic
      this.$router.push({ query })
    },
    openPlanNewTask({ epicId, title }) {
      this.createEpicId = epicId || ''
      this.createTitle = title || ''
      this.openCreate(this.singleProjectId)
    },

    loadEpics() {
      const id = this.singleProjectId
      if (!id) {
        // Bumped so an answer for the project shown before is dropped.
        this.epicsRequest++
        this.epicsLoading = false
        return
      }
      return loadScopedList(this, 'epics', {
        key: id,
        read: async () => (await $fetch(`/api/tasks/projects/${encodeURIComponent(id)}/epics`))?.data || [],
        current: () => !this.left && this.singleProjectId === id,
        errorMessage: (err) => apiErrorMessage(err, 'Could not load epics'),
      })
    },

    // Quick actions (lib/task-actions-mixin.ts).
    taskActionsList() {
      return this.tasks
    },
    taskActionsReplace(changed) {
      const byId = new Map(changed.map((task) => [task.id, task]))
      this.tasks = this.tasks.map((task) => byId.get(task.id) || task)
    },
    taskActionsRemove(ids) {
      this.tasks = this.tasks.filter((task) => !ids.includes(task.id))
    },
    // Restored or rolled-back tasks are read back with the current filters (they may no longer match them).
    taskActionsInsert() {
      this.refresh()
    },
    taskActionsRefresh() {
      this.refresh()
    },
    taskActionsActive() {
      return !this.loading && !this.error && this.state.layout !== 'timeline'
    },
    pullRefresh() {
      return this.error ? this.load() : this.refresh()
    },

    /**
     * Move from the actions sheet. A personal task goes straight into the picked project (or No project, created on
     * first use). A project task opens the Move dialog, which previews what a move between projects drops.
     */
    async onSheetTransfer(to) {
      const task = this.actionsTask
      if (!task) return
      if (task.projectId) {
        this.closeTaskActions()
        this.openMoveDialog([task], to)
        return
      }
      // The task is claimed before No project is looked up, so nothing else changes it meanwhile.
      await this.taskActionTransfer(to, async (wanted) => {
        if (wanted !== PROJECT_FILTER_NONE) return wanted
        try {
          const organizationId = this.listOrganizationId
          if (!organizationId) return null
          const response = await $fetch('/api/tasks/workspace-project', { method: 'POST', body: { organizationId } })
          return response.data.id
        } catch (err) {
          toast.error(apiErrorMessage(err, 'Could not move the task'))
          return null
        }
      })
    },

    startRealtime() {
      if (!import.meta.client) return
      const ids = this.realProjects.map((project) => project.id)
      const key = `${this.userId || ''}|${ids.join(',')}`
      if (key === this.subscribedKey) return
      this.stopRealtime()
      this.subscribedKey = key
      this.unsubscribe = subscribeTaskChannels(this.$realtime, { projectIds: ids, userId: this.userId }, () => {
        this.refresh()
        // The selected task may have changed too (a pull request linked or merged).
        this.paneReload++
        this.mapRefresh++
      })
    },

    stopRealtime() {
      if (this.unsubscribe) this.unsubscribe()
      this.unsubscribe = null
      this.subscribedKey = ''
    },

    onKeydown(event) {
      if (this.showCreate) return
      if (this.onListKey(event)) return
      if (!isQuickCreateKey(event)) return
      if (document.querySelector('[role="dialog"], [role="menu"]')) return
      event.preventDefault()
      this.showCreate = true
    },

    /**
     * ↑ ↓ (and J / K) step through the list (#230): with the docked pane the next task is selected and shown there;
     * otherwise the focus moves (Enter opens). Never while typing, in select mode, or with a dialog or menu open.
     * Returns whether it handled the key.
     */
    onListKey(event) {
      if (event.metaKey || event.ctrlKey || event.altKey) return false
      const down = event.key === 'ArrowDown' || event.key === 'j'
      const up = event.key === 'ArrowUp' || event.key === 'k'
      if (!down && !up) return false
      if (this.state.layout !== 'list' || this.selectMode || this.loading) return false
      if (isTypingTarget(event.target)) return false
      if (document.querySelector('[role="dialog"], [role="menu"]')) return false
      // Arrow keys inside the pane (a chip, the comments) keep their usual job.
      if (event.target?.closest?.('[data-testid="tasks-pane"]')) return false
      const order = this.groups.flatMap((group) => group.tasks)
      if (!order.length) return false
      const refOf = (task) => `${task.projectId || PERSONAL_SPACE}:${task.key}`
      const focused = event.target?.closest?.('[data-task-id]')?.getAttribute('data-task-id')
      const from =
        order.find((task) => task.id === focused) ||
        order.find(
          (task) =>
            task.key === this.openTaskKey &&
            (!this.openTaskProject || (task.projectId || PERSONAL_SPACE) === this.openTaskProject)
        )
      const nextRef = stepTaskKey(order.map(refOf), from ? refOf(from) : '', down ? 1 : -1)
      const next = order.find((task) => refOf(task) === nextRef)
      if (!next) return false
      event.preventDefault()
      if (this.paneDocked) this.selectTask(next)
      this.$nextTick(() => {
        const row = document.querySelector(`div[data-task-id="${next.id}"][tabindex]`)
        row?.focus({ preventScroll: true })
        row?.scrollIntoView?.({ block: 'nearest' })
      })
      return true
    },

    /** Shows the task in the docked pane (the URL names it; replaced, so Back leaves the list instead). */
    selectTask(task) {
      const query = { ...this.$route.query, task: task.key, taskProject: task.projectId || PERSONAL_SPACE }
      if (query.task === this.$route.query.task && query.taskProject === this.$route.query.taskProject) return
      this.$router.replace({ query })
    },
    /** A click anywhere on a row: the docked pane shows it, or (no pane) the sheet opens it. */
    openTaskFromRow(task) {
      if (this.paneDocked) return this.selectTask(task)
      // With a mouse (also on a touch-first device) the sheet waits out a double-click, which would otherwise land on
      // the sheet's overlay; `onPointerDown` catches a slower one.
      clearTimeout(this.rowClickTimer)
      const press = this.lastPress
      const wait = press && press.type !== 'touch' ? 250 : 0
      this.rowClickTimer = setTimeout(() => {
        this.sheetPress = wait ? { ...press, task } : null
        this.$router.push(this.taskLink(task))
      }, wait)
    },
    /**
     * Remembers what was pressed with. A second press at the spot of the row click that just opened the sheet is a slow
     * double-click: it opens the task large instead of closing the sheet it lands on.
     */
    onPointerDown(event) {
      const first = this.sheetPress
      this.sheetPress = null
      if (
        first &&
        event.button === 0 &&
        event.pointerType === first.type &&
        event.timeStamp - first.at <= SLOW_DOUBLE_CLICK_MS &&
        Math.abs(event.clientX - first.x) <= 4 &&
        Math.abs(event.clientY - first.y) <= 4 &&
        this.$route.query.task === first.task.key &&
        !this.$route.query.full
      ) {
        event.preventDefault()
        event.stopPropagation()
        this.openTaskFull(first.task)
        return
      }
      this.lastPress = { type: event.pointerType, x: event.clientX, y: event.clientY, at: event.timeStamp }
    },
    /** Double-click, Enter or ⤢: the whole task in the large modal, over the list (Back closes it). */
    openTaskFull(task) {
      clearTimeout(this.rowClickTimer)
      this.$router.push({
        query: {
          ...this.$route.query,
          task: task.key,
          taskProject: task.projectId || PERSONAL_SPACE,
          full: '1',
        },
      })
    },
    /** Back to the list with the same task selected; the list shows what was changed in the modal. */
    closeTaskModal() {
      const query = { ...this.$route.query }
      delete query.full
      this.$router.replace({ query })
      this.paneReload++
      this.refresh()
    },
    /** ↑ ↓ in the modal: the previous / next task of the list, in place. */
    stepTaskModal(step) {
      const next = this.modalOrder[this.modalIndex + step]
      if (!next) return
      this.$router.replace({
        query: { ...this.$route.query, task: next.key, taskProject: next.projectId || PERSONAL_SPACE, full: '1' },
      })
    },
    /**
     * Where the task in the modal wants to go: another task (moved, its current key, or one created from it) opens in
     * the modal; a deleted task closes it and leaves the selection; anything else (Back, another project) closes it.
     */
    onModalNavigate(location, options = {}) {
      const query = { ...this.$route.query }
      const path = typeof location === 'string' ? location.split('?')[0] : location?.path || ''
      // Stage 12J: another epic, a task of an epic, its map or (after Delete) the list, from the epic's large view.
      const epicKey = /^\/tasks\/epics\/([^/]+)$/.exec(path)?.[1]
      if (epicKey && typeof location === 'object') {
        this.openEpicPanel({ key: epicKey.toUpperCase(), projectId: location.query?.project }, { full: true })
        return
      }
      if (path === '/tasks' && typeof location === 'object' && location.query?.mapEpic) {
        this.openEpicMap({ key: location.query.mapEpic, projectId: location.query.project })
        return
      }
      const key = /^\/tasks\/([^/]+)$/.exec(path)?.[1]
      if (key && !options.deleted && !['personal', 'mine', 'settings', 'epics'].includes(key.toLowerCase())) {
        const project = typeof location === 'object' ? location.query?.project : ''
        const next = { ...query, task: key.toUpperCase(), taskProject: project || PERSONAL_SPACE, full: '1' }
        if (options.replace) this.$router.replace({ query: next })
        else this.$router.push({ query: next })
        this.refresh()
        return
      }
      delete query.full
      if (options.deleted) {
        delete query.task
        delete query.taskProject
      }
      this.$router.replace({ query })
      this.refresh()
    },

    setupPane() {
      this.panePrefs = loadPanePrefs()
      this.paneQuery = window.matchMedia?.(PANE_DOCK_MEDIA_QUERY) || null
      this.paneMedia = this.paneQuery ? this.paneQuery.matches : false
      this.onPaneMedia = (event) => {
        this.paneMedia = event.matches
        this.$nextTick(this.measurePane)
      }
      this.paneQuery?.addEventListener?.('change', this.onPaneMedia)
      this.onPaneViewport = () => {
        if (this.paneFrame) return
        this.paneFrame = requestAnimationFrame(() => {
          this.paneFrame = 0
          this.measurePane()
        })
      }
      window.addEventListener('resize', this.onPaneViewport)
      window.addEventListener('scroll', this.onPaneViewport, { passive: true })
      this.$nextTick(this.measurePane)
    },
    teardownPane() {
      this.paneQuery?.removeEventListener?.('change', this.onPaneMedia)
      window.removeEventListener('resize', this.onPaneViewport)
      window.removeEventListener('scroll', this.onPaneViewport)
      if (this.paneFrame) cancelAnimationFrame(this.paneFrame)
    },
    /** The room the pane shares with the list, and the pane's height (from where it sits down to the window's foot). */
    measurePane() {
      const columns = this.$refs.columns
      if (!columns) return
      const sidebar = this.$refs.viewsSidebar
      const sidebarWidth = sidebar && sidebar.offsetParent ? sidebar.offsetWidth : 0
      // gap-6 between the views sidebar, the list and the pane (the same whether the pane is there or not).
      const gaps = sidebarWidth ? 48 : 24
      // At least 1: measured (0 means not yet).
      this.paneRoom = Math.max(1, columns.clientWidth - sidebarWidth - gaps)
      const pane = this.$refs.pane
      if (pane) {
        const top = Math.max(pane.getBoundingClientRect().top, 8)
        this.paneHeight = Math.max(320, Math.round(window.innerHeight - top - 16))
      }
    },
    savePane(patch) {
      this.panePrefs = { ...this.panePrefs, ...patch }
      savePanePrefs(this.panePrefs)
    },
    setPaneHidden(hidden) {
      // Hiding the pane clears the selection: the task would otherwise jump into a sheet over the list.
      if (hidden && this.openTaskKey) this.closeTaskPanel()
      this.savePane({ hidden })
      this.$nextTick(this.measurePane)
    },
    togglePanePart(part) {
      const off = this.panePrefs.off.includes(part)
        ? this.panePrefs.off.filter((item) => item !== part)
        : [...this.panePrefs.off, part]
      this.savePane({ off })
    },
    onPaneResizeStart(event) {
      if (event.button !== 0) return
      event.preventDefault()
      event.currentTarget.setPointerCapture?.(event.pointerId)
      this.paneDrag = { startX: event.clientX, startWidth: this.paneWidth, width: this.paneWidth }
    },
    onPaneResizeMove(event) {
      if (!this.paneDrag) return
      this.paneDrag = {
        ...this.paneDrag,
        width: draggedPaneWidth(this.paneDrag.startWidth, this.paneDrag.startX, event.clientX),
      }
    },
    onPaneResizeEnd() {
      const drag = this.paneDrag
      if (!drag) return
      this.paneDrag = null
      // Dragged nearly shut: hidden, at the width it had (Show pane brings it back as it was).
      if (drag.width < PANE_HIDE_BELOW) {
        this.savePane({ width: drag.startWidth })
        this.setPaneHidden(true)
      } else this.savePane({ width: this.paneWidthFor(drag.width) })
    },
    paneWidthFor(width) {
      return fittedPaneWidth(width, this.paneRoom)
    },
    resetPaneWidth() {
      this.savePane({ width: PANE_DEFAULT_WIDTH })
    },
    /** ← widens the pane, → narrows it (its edge moves the way the arrow points). */
    onPaneResizeKey(event) {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      const step = event.key === 'ArrowLeft' ? PANE_KEY_STEP : -PANE_KEY_STEP
      this.savePane({ width: this.paneWidthFor(Math.max(PANE_MIN_WIDTH, this.paneWidth + step)) })
    },

    openCreate(destination = '', text = '') {
      this.createOverride = destination
      this.createText = typeof text === 'string' ? text : ''
      this.showCreate = true
    },

    /** New task ▾ From library (Stage 12F): opens on the project and epic in view. */
    openLibrary() {
      this.libraryOverride = null
      this.librarySuggestion = null
      this.showLibrary = true
    },
    /** Plan with AI's missing tasks → From library on that epic, the blueprints with those titles ticked (#287). */
    openPlanLibrary({ epicId, titles }) {
      this.libraryOverride = null
      this.librarySuggestion = { epicId: epicId || '', titles: Array.isArray(titles) ? titles : [] }
      this.showLibrary = true
    },

    /** Stage 12J: opens an epic in the pane / sheet over this list (`full`: the large view). */
    openEpicPanel(epic, options = {}) {
      if (!epic?.key) return
      clearTimeout(this.rowClickTimer)
      const projectId = epic.projectId || this.openTaskProject || this.singleProjectId
      this.$router.push({ query: epicPanelQuery(this.$route.query, { key: epic.key, projectId }, options) })
    },
    /** + Task on an epic: New task in its project and epic. */
    openEpicCreate(epic) {
      this.createEpicId = epic.id
      this.createTitle = ''
      this.openCreate(epic.projectId)
    },
    openEpicLibrary(epic) {
      this.librarySuggestion = null
      this.libraryOverride = { projectId: epic.projectId, epicId: epic.id }
      this.showLibrary = true
    },
    /** Map on an epic: the epic's map in its project (the pane closes). */
    openEpicMap(epic) {
      const next = { ...this.state, layout: 'map', project: epic.projectId }
      const query = { ...this.viewQueryFor(next), mapEpic: epic.key }
      this.state = next
      this.$router.push({ query })
    },

    /** After adding from the library: show where the tasks went (the project, and the epic when one was picked). */
    onLibraryAdded({ projectId, epicId }) {
      const workspace = this.workspaceProject
      const project = workspace && workspace.id === projectId ? PROJECT_FILTER_NONE : projectId
      const next = { ...this.state, project, epic: epicId || '' }
      if (JSON.stringify(next) === JSON.stringify(this.state)) {
        this.refresh()
        return
      }
      this.state = next
      this.writeViewState(next)
      this.load()
    },

    onCreated() {
      if (this.$route.query.new) {
        const query = { ...this.$route.query }
        delete query.new
        delete query.text
        this.$router.replace({ query })
      }
      this.refresh()
    },

    async saveTaskDates(task, dates) {
      const space = task.projectId || PERSONAL_SPACE
      // Queued (lib/task-save-queue.ts): drags of the same bar land in the order made, and a stuck save times out.
      let response
      try {
        response = await queueTaskSave((signal, job) =>
          $fetch(`/api/tasks/projects/${encodeURIComponent(space)}/${task.id}`, {
            method: 'PATCH',
            body: dates,
            signal,
            ...taskSaveFetchOptions(job),
          })
        )
      } catch (err) {
        // A timed-out save may have been applied: the list shows what the server has.
        if (isUnknownSaveOutcome(err) && !this.left) this.refresh()
        throw err
      }
      const updated = response.data
      if (this.left) return
      this.tasks = this.tasks.map((item) => (item.id === updated.id ? updated : item))
      if (this.loading) this.load()
      else this.refresh()
    },

    /** Rows and cards open the task's detail panel on this page (`?task=<key>`), keeping the view and filters. */
    taskLink(task) {
      return {
        path: '/tasks',
        query: { ...this.$route.query, task: task.key, taskProject: task.projectId || 'personal' },
      }
    },
    /** The task's own page (Move, and the panel's Open full page). */
    taskPageLink(task) {
      const query = { ...this.$route.query }
      delete query.task
      delete query.taskProject
      delete query.full
      const from = this.$router.resolve({ path: '/tasks', query }).fullPath
      return taskHref(task, from)
    },
    closeTaskPanel() {
      const query = { ...this.$route.query }
      delete query.task
      delete query.taskProject
      delete query.full
      this.$router.replace({ query })
    },
    /**
     * People board: a card dropped from one person (or Unassigned) onto another. A project task swaps just those two
     * assignees (the others stay); a personal task asks for a project first, then moves and assigns in one step.
     */
    async assignAcross(dropped, from, to) {
      // The task as the list has it now (a realtime refresh during the drag may have changed it).
      const task = this.tasks.find((item) => item.id === dropped.id)
      if (!task) return
      // Moved to another space, or no longer in the column it was dragged from (another tab changed it meanwhile):
      // the drop would apply to something else than what was dragged.
      const stillThere =
        from === 'none'
          ? !(task.assignees || []).length
          : !task.projectId || (task.assignees || []).some((person) => person.id === from)
      if ((task.projectId || null) !== (dropped.projectId || null) || (task.projectId && !stillThere)) {
        toast.error(`${task.key} changed meanwhile. Check it and try again.`)
        this.tasks = [...this.tasks]
        return
      }
      if (!task.projectId) {
        if (to === this.userId) return
        const person = this.boardPeople.find((item) => item.id === to)
        // The workspace (and its choices) the picker offers: a later workspace switch cancels it.
        this.personalAssign = {
          task,
          to,
          toName: to === 'none' ? '' : person?.name || 'them',
          organizationId: this.listOrganizationId,
        }
        this.personalAssignProject = this.createChoices[0]?.id || ''
        return
      }
      const add = to === 'none' ? [] : [to]
      const remove = from === 'none' ? [] : [from]
      const before = this.tasks.find((item) => item.id === task.id)
      if (!before) return
      const person = this.boardPeople.find((item) => item.id === to) || { id: to, name: '', image: null }
      const assignees = (before.assignees || []).filter((item) => item.id !== from && item.id !== to)
      if (to !== 'none') assignees.push(person)
      this.tasks = this.tasks.map((item) => (item.id === task.id ? { ...item, assignees } : item))
      this.assigning = true
      this.taskActionsBegin()
      try {
        const response = await queueTaskSave((signal, job) =>
          $fetch(`/api/tasks/projects/${encodeURIComponent(task.projectId)}/${encodeURIComponent(task.id)}`, {
            method: 'PATCH',
            body: {
              ...(add.length ? { addAssigneeIds: add } : {}),
              ...(remove.length ? { removeAssigneeIds: remove } : {}),
              // Checked under the task's lock: still in the column it was dragged from when the write runs.
              expectAssigned: from,
            },
            signal,
            ...taskSaveFetchOptions(job),
          })
        )
        this.tasks = this.tasks.map((item) => (item.id === task.id ? response.data : item))
      } catch (err) {
        this.tasks = this.tasks.map((item) => (item.id === task.id ? before : item))
        toast.error(apiErrorMessage(err, 'Could not reassign the task'))
      } finally {
        this.assigning = false
        this.taskRefreshWanted = true
        this.taskActionsEnd()
      }
    },

    async confirmPersonalAssign() {
      const pending = this.personalAssign
      if (!pending || this.assigning) return
      if (!pending.organizationId || pending.organizationId !== this.listOrganizationId) {
        this.personalAssign = null
        toast.error('The workspace changed. Move the task again.')
        return
      }
      this.assigning = true
      try {
        let to = this.personalAssignProject
        if (to === PROJECT_FILTER_NONE) {
          const made = await $fetch('/api/tasks/workspace-project', {
            method: 'POST',
            body: { organizationId: pending.organizationId },
          })
          to = made.data.id
        }
        const response = await $fetch(`/api/tasks/projects/personal/${encodeURIComponent(pending.task.id)}/transfer`, {
          method: 'POST',
          body: { to, ...(pending.to === 'none' ? {} : { assigneeIds: [pending.to] }) },
        })
        toast.success(`Moved as ${response.data.key}`)
        this.personalAssign = null
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not move the task'))
      } finally {
        this.assigning = false
        this.refresh()
      }
    },

    /** The Move dialog for these tasks (the sheet, the bulk bar, the panel), with `initial` chosen. */
    openMoveDialog(tasks, initial = '') {
      const list = (tasks || []).filter(Boolean).map((task) => ({
        id: task.id,
        key: task.key,
        projectId: task.projectId,
        inboxConversationId: task.inboxConversationId || null,
      }))
      if (!list.length) return
      this.moveInitial = initial
      this.moveTasks = list
    },
    closeMoveDialog() {
      this.moveTasks = []
      this.moveInitial = ''
    },
    /** Moved tasks leave the selection; the panel follows its task to its new key; the list reloads. */
    onTasksMoved(moved) {
      const ids = new Set(moved.map((item) => item.from.id))
      this.moveTasks = this.moveTasks.filter((task) => !ids.has(task.id))
      this.selectedTaskIds = this.selectedTaskIds.filter((id) => !ids.has(id))
      const open = moved.find(
        (item) =>
          item.from.key === this.openTaskKey &&
          (!this.openTaskProject || (item.from.projectId || PERSONAL_SPACE) === this.openTaskProject)
      )
      if (open) {
        this.$router.replace({
          query: { ...this.$route.query, task: open.to.key, taskProject: open.to.projectId || PERSONAL_SPACE },
        })
      }
      this.refresh()
    },

    /** A change made in the panel (Mark done) shows in the list at once; the refresh confirms it. */
    onPanelChanged(task) {
      // A late answer for a task that has since moved (another project) or changed again is not laid over the row.
      const fits = (item) =>
        item.id === task.id &&
        (item.projectId || null) === (task.projectId || null) &&
        !(item.updatedAt && task.updatedAt && Date.parse(item.updatedAt) > Date.parse(task.updatedAt))
      this.tasks = this.tasks.map((item) => (fits(item) ? { ...item, ...task } : item))
      this.refresh()
    },
  },
}
</script>
