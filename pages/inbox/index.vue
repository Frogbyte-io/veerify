<template>
  <div class="contents">
    <div
      ref="pageRoot"
      class="min-h-0 flex-1 basis-0"
      data-testid="support-inbox-page"
      :data-active-project-listener-ready="activeProjectListenerReady ? 'true' : 'false'"
    >
      <!-- Loading project context -->
      <div
        v-if="isLoadingProject"
        class="flex h-full overflow-hidden"
        :class="forceSinglePane ? '' : '@container/panes'"
        data-testid="support-inbox-skeleton"
      >
        <div class="hidden w-[232px] shrink-0 space-y-2 border-r bg-sidebar p-3 @4xl/panes:block">
          <Skeleton class="h-10 w-full" />
          <Skeleton v-for="n in 6" :key="n" class="h-7 w-full" />
        </div>
        <div
          class="w-full min-w-0 shrink-0 space-y-3 p-3 @2xl/panes:w-[320px] @2xl/panes:border-r @6xl/panes:w-[360px]"
        >
          <Skeleton class="h-6 w-1/3" />
          <Skeleton class="h-9 w-full" />
          <div v-for="n in 6" :key="n" class="flex gap-3 py-1.5">
            <Skeleton class="h-8 w-8 shrink-0 rounded-full" />
            <div class="flex-1 space-y-2">
              <Skeleton class="h-3.5 w-1/2" />
              <Skeleton class="h-3.5 w-full" />
            </div>
          </div>
        </div>
        <div class="hidden min-w-0 flex-1 flex-col @2xl/panes:flex">
          <div class="border-b p-4">
            <Skeleton class="h-5 w-1/2" />
          </div>
          <div class="mx-auto w-full max-w-3xl flex-1 space-y-4 p-4">
            <Skeleton class="h-20 w-2/3" />
            <Skeleton class="h-20 w-3/5" />
          </div>
          <div class="mx-auto w-full max-w-3xl p-4">
            <Skeleton class="h-28 w-full rounded-lg" />
          </div>
        </div>
      </div>

      <!-- Notices (load error, Inbox off, no inbox) use the standard page frame and gutters -->
      <div
        v-else-if="showNotice"
        class="h-full overflow-y-auto px-4 pt-4 pb-10 sm:px-6 lg:px-8"
        data-testid="support-inbox-notice"
      >
        <PageContainer>
          <PageHeader title="Inbox" description="Conversations with your customers" />

          <!-- Project error -->
          <Empty v-if="projectError" class="border">
            <EmptyHeader>
              <EmptyMedia variant="icon"><Icon name="lucide:alert-circle" class="text-destructive" /></EmptyMedia>
              <EmptyTitle class="text-[15px] font-semibold">Failed to load the project</EmptyTitle>
              <EmptyDescription>{{ projectError }}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="outline" @click="initProjectContext">
                <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
                Try again
              </Button>
            </EmptyContent>
          </Empty>

          <!-- Inbox switched off for this project -->
          <Empty v-else-if="supportDisabled" class="border" data-testid="support-disabled">
            <EmptyHeader>
              <EmptyMedia variant="icon"><Icon name="lucide:life-buoy" /></EmptyMedia>
              <EmptyTitle v-if="combined" class="text-[15px] font-semibold">
                Inbox is switched off in every project
              </EmptyTitle>
              <EmptyTitle v-else class="text-[15px] font-semibold">Inbox is switched off for this project</EmptyTitle>
              <EmptyDescription v-if="combined">
                Pick a project and switch Inbox on under Project settings, Tools.
              </EmptyDescription>
              <EmptyDescription v-else-if="activeProject?.role === 'admin'">
                Switch it on under Project settings, Tools.
              </EmptyDescription>
              <EmptyDescription v-else class="flex items-center justify-center gap-1.5">
                <Icon name="lucide:lock" class="h-3.5 w-3.5" />
                Project admins can switch Inbox on.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent v-if="!combined && activeProject?.role === 'admin'">
              <Button as-child variant="outline">
                <NuxtLink to="/project/settings?tab=tools">
                  <Icon name="lucide:layout-grid" class="mr-2 h-4 w-4" />
                  Project settings: Tools
                </NuxtLink>
              </Button>
            </EmptyContent>
          </Empty>

          <!-- No inbox yet: point to settings, where managers create one -->
          <Empty v-else class="border" data-testid="support-inbox-empty">
            <div
              v-if="inboxAccessError"
              data-testid="support-inbox-access-error"
              class="text-sm text-destructive"
              role="alert"
            >
              {{ inboxAccessError }}
            </div>
            <EmptyHeader>
              <EmptyMedia variant="icon"><Icon name="lucide:inbox" /></EmptyMedia>
              <EmptyTitle class="text-[15px] font-semibold" data-testid="support-no-assignment">
                No inboxes are assigned to you.
              </EmptyTitle>
              <EmptyDescription v-if="combined" class="max-w-md">
                Pick a project to create an inbox in its settings, or ask an inbox administrator to add you to one.
              </EmptyDescription>
              <EmptyDescription v-else class="max-w-md">
                Admins can create an inbox and set up domains, addresses and agents in inbox settings. Otherwise, ask an
                inbox administrator to add you to an inbox.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent v-if="!combined">
              <Button as-child>
                <NuxtLink to="/inbox/settings" data-testid="support-inbox-empty-settings">
                  <Icon name="lucide:settings" class="mr-2 h-4 w-4" />
                  Open inbox settings
                </NuxtLink>
              </Button>
            </EmptyContent>
          </Empty>
        </PageContainer>
      </div>

      <!-- Panes, sized by the container (not the viewport) so they adapt when the
           app sidebar opens or collapses: narrow = one pane (list or thread),
           @2xl = list + thread, 898px = inbox column too, 1340px = details inline.
           Short landscape drops the container, so no @…/panes variant matches: one pane, like a phone. -->
      <div
        v-else
        class="relative flex h-full overflow-hidden"
        :class="forceSinglePane ? '' : '@container/panes'"
        data-testid="support-inbox-panes"
      >
        <div
          v-if="inboxAccessError"
          data-testid="support-inbox-access-error"
          class="absolute top-3 left-1/2 z-10 -translate-x-1/2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive shadow-sm"
          role="alert"
        >
          {{ inboxAccessError }}
        </div>

        <!-- Inbox switcher, views, addresses, tags -->
        <aside v-if="!isCompactPanes" class="w-[232px] shrink-0 border-r bg-sidebar">
          <SupportInboxSidebar v-bind="sidebarProps" v-on="sidebarListeners" />
        </aside>

        <!-- Tablet: views stay one tap away in an icon rail; the rest is in the drawer -->
        <aside v-else-if="showViewRail" class="w-14 shrink-0 border-r bg-sidebar" data-testid="support-view-rail">
          <SupportInboxRail
            :active-inbox-name="combined ? 'All inboxes' : activeInbox?.name || 'Inbox'"
            :combined="combined"
            :active-view="markedView"
            :unread-counts="unreadCounts"
            @select-view="selectView"
            @open-inboxes="showInboxSheet = true"
          />
        </aside>

        <!-- Conversation list -->
        <section
          class="w-full min-w-0 shrink-0 @2xl/panes:block @2xl/panes:border-r @6xl/panes:w-[360px]"
          :class="[
            selectedConversationId ? 'hidden' : 'block',
            showViewRail ? '@2xl/panes:w-[280px] @3xl/panes:w-[320px]' : '@2xl/panes:w-[320px]',
          ]"
          aria-label="Conversations"
        >
          <SupportConversationList
            :conversations="conversationsEnriched"
            :selected-conversation-id="selectedConversationId"
            :is-loading="isLoadingConversations"
            :is-loading-more="isLoadingMoreConversations"
            :error="conversationsError"
            :has-more="hasMoreConversations"
            :search-query="conversationSearch"
            :filters="listFilters"
            :saved-view="activeSavedView"
            :saved-view-changed="savedViewChanged"
            :can-save-view="!combined"
            :csat-summary="csatSummary"
            :active-inbox-id="combined ? null : activeInboxId"
            :title="activeViewLabel"
            :active-address="activeAddress"
            :active-tag="activeTag"
            :members="inboxMembers"
            :current-user-id="currentUserId"
            :current-user-name="currentUserName"
            :show-drawer-button="isCompactPanes && !showViewRail"
            :hide-title-row="usesPhoneHeader"
            :show-project="combined"
            :scope-projects="scopeProjectList"
            :subtitle="listSubtitle"
            :selecting="selecting"
            :selected-ids="selectedIds"
            :bulk-busy="bulkBusy"
            @select="selectConversation"
            @start-selection="selecting = true"
            @clear-selection="clearSelection"
            @toggle-selection="toggleSelection"
            @toggle-all="toggleAllSelected"
            @bulk-change="({ change, name }) => applyBulk(change, name)"
            @run-macro="runMacroOnSelection"
            @search="handleConversationSearch"
            @clear-search="clearConversationSearch"
            @filter="changeFilters"
            @clear-filters="setListFilters({ view: activeView }, { savedViewId: null })"
            @save-view="showViewDialog = true"
            @quick-action="handleQuickAction"
            @open-inboxes="showInboxSheet = true"
            @go-to-inbox="selectView('inbox')"
            @retry="() => loadConversations(true)"
            @load-more="() => loadConversations(false)"
          >
            <template v-if="combined" #scope>
              <ProjectScopeChips
                :model-value="projectFilter"
                :projects="scopeProjectList"
                page="inbox"
                module="supportEnabled"
                :counts="projectCounts"
                @update:model-value="handleProjectFilterChange"
              />
            </template>
          </SupportConversationList>
        </section>

        <!-- Thread -->
        <section
          class="min-w-0 flex-1 @2xl/panes:block"
          :class="selectedConversationId ? 'block' : 'hidden'"
          aria-label="Conversation"
        >
          <SupportConversationThread
            :conversation-id="selectedConversationId"
            :conversation="conversationDetail"
            :contact="conversationContact"
            :current-user-id="currentUserId"
            :members="inboxMembers"
            :messages="messages"
            :is-loading-detail="isLoadingDetail"
            :detail-error="detailError"
            :is-loading-messages="isLoadingMessages"
            :messages-error="messagesError"
            :is-updating="isUpdatingConversation || bulkBusy"
            :project-id="threadProjectId"
            :details-open="showDetails"
            :receiving-address="receivingAddress"
            :project="threadScopeProject"
            @open-in-project="openInProject"
            @retry-detail="loadConversationDetail"
            @retry-messages="loadMessages"
            @update-conversation="patchConversation"
            @claim-conversation="claimConversation"
            @mark-unread="markConversationUnread"
            @run-macro="runMacroHere"
            @toggle-details="toggleDetails"
            @back="closeConversation"
          >
            <template #composer>
              <div
                v-if="selectedConversationId && focusLoading"
                class="border-t p-3"
                data-testid="support-composer-skeleton"
              >
                <Skeleton class="h-28 w-full rounded-lg" />
              </div>
              <SupportComposer
                v-else-if="selectedConversationId"
                ref="composer"
                :conversation-id="selectedConversationId"
                :project-id="threadProjectId"
                :project-name="threadScopeProject?.name || ''"
                :contact="conversationContact"
                :current-user-name="currentUserName"
                :conversation="conversationDetail"
                :addresses="addresses"
                :inbox-sending-address="inboxSendingAddress"
                @posted="handleMessagePosted"
                @draft-state-changed="handleDraftStateChanged"
              />
            </template>
          </SupportConversationThread>
        </section>

        <!-- Details inline on wide panes -->
        <aside
          v-if="detailsInline && showDetails && selectedConversationId"
          class="w-[300px] shrink-0 border-l bg-sidebar"
          aria-label="Conversation details"
        >
          <SupportConversationDetails v-bind="detailsProps" v-on="detailsListeners">
            <SupportContactPanel v-bind="contactPanelProps" v-on="contactPanelListeners" />
          </SupportConversationDetails>
        </aside>
      </div>
    </div>

    <!-- Inbox column as a drawer when the panes are too narrow -->
    <Sheet v-if="isCompactPanes" :open="showInboxSheet" @update:open="showInboxSheet = $event">
      <!-- Phones: a bottom sheet opened from the title in the top bar (sideways: from the left, it is taller).
           No drawn X (it covered the settings gear): tapping outside or picking anything closes it. -->
      <SheetContent
        :side="usesBottomSheet ? 'bottom' : 'left'"
        :class="
          usesBottomSheet ? 'max-h-[80svh] rounded-t-2xl pb-[env(safe-area-inset-bottom)]' : 'w-[86vw] max-w-[300px]'
        "
        class="gap-0 p-0"
        :show-close-button="false"
        data-testid="support-inbox-sheet"
      >
        <SheetHeader class="sr-only">
          <SheetTitle>Inboxes</SheetTitle>
          <SheetDescription>Switch inbox, view, address or tag</SheetDescription>
        </SheetHeader>
        <SupportInboxSidebar
          v-bind="sidebarProps"
          class="min-h-0 flex-1"
          @select-inbox="(id) => closeInboxSheetAfter(selectInbox(id))"
          @select-view="(view) => closeInboxSheetAfter(selectView(view))"
          @select-saved-view="(id) => closeInboxSheetAfter(selectSavedView(id))"
          @select-address="(id) => closeInboxSheetAfter(selectAddress(id))"
          @select-tag="(id) => closeInboxSheetAfter(selectTag(id))"
          @retry="loadInboxes"
          @create-tag="createTag"
        />
      </SheetContent>
    </Sheet>

    <!-- Details as a slide-over when the panes are too narrow to show it inline -->
    <Sheet
      v-if="!detailsInline"
      :open="showDetails && Boolean(selectedConversationId)"
      @update:open="showDetails = $event"
    >
      <SheetContent
        side="right"
        class="w-full gap-0 p-0 sm:max-w-sm [&>button]:hidden"
        data-testid="support-details-sheet"
      >
        <SheetHeader class="sr-only">
          <SheetTitle>Conversation details</SheetTitle>
          <SheetDescription>Properties, contact and history</SheetDescription>
        </SheetHeader>
        <SupportConversationDetails v-bind="detailsProps" v-on="detailsListeners">
          <SupportContactPanel v-bind="contactPanelProps" v-on="contactPanelListeners" />
        </SupportConversationDetails>
      </SheetContent>
    </Sheet>

    <SupportConversationFeedbackDialog
      :open="showFeedbackBridgeDialog"
      :conversation="conversationDetail"
      :messages="messages"
      :project-id="threadProjectId"
      :project-slug="threadProject?.slug || ''"
      :products="threadProducts"
      :is-submitting="isCreatingFeedback"
      @update:open="showFeedbackBridgeDialog = $event"
      @submit="convertConversationToFeedback"
      @link="linkExistingFeedback"
    />

    <SupportViewSaveDialog
      :open="showViewDialog"
      :inbox-id="combined ? null : activeInboxId"
      :view="activeSavedView"
      :filters="listFilters"
      :changed="savedViewChanged"
      @update:open="showViewDialog = $event"
      @saved="handleViewSaved"
      @deleted="handleViewDeleted"
    />

    <SupportMacroSendDialog
      :macro="macroToSend"
      :conversations="macroRecipients"
      :current-user-name="currentUserName"
      @confirm="sendMacro"
      @close="macroToSend = null"
    />

    <div
      v-if="showShortcutHelp"
      data-testid="support-shortcut-help"
      role="dialog"
      aria-modal="true"
      aria-labelledby="support-shortcut-help-title"
      class="fixed inset-0 z-50 flex items-start justify-center bg-black/20 p-6 pt-24 backdrop-blur-[1px]"
      @click.self="showShortcutHelp = false"
    >
      <div class="w-full max-w-sm rounded-lg border bg-card p-4 text-card-foreground shadow-xl">
        <div class="flex items-start justify-between gap-4">
          <div>
            <p id="support-shortcut-help-title" class="text-sm font-semibold">Keyboard shortcuts</p>
            <p class="mt-1 text-xs text-muted-foreground">Shortcuts work when you are not editing a field.</p>
          </div>
          <button
            type="button"
            data-testid="support-shortcut-help-close"
            aria-label="Close keyboard shortcuts"
            class="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            @click="showShortcutHelp = false"
          >
            <Icon name="lucide:x" class="h-4 w-4" />
          </button>
        </div>
        <div class="mt-4 grid grid-cols-[4rem_1fr] items-center gap-x-3 gap-y-2 text-xs">
          <kbd class="rounded border bg-muted px-1.5 py-1 text-center font-mono">j / k</kbd>
          <span>Next / previous conversation</span>
          <kbd class="rounded border bg-muted px-1.5 py-1 text-center font-mono">r / n</kbd>
          <span>Reply / internal note</span>
          <kbd class="rounded border bg-muted px-1.5 py-1 text-center font-mono">c</kbd>
          <span>Assign to me</span>
          <kbd class="rounded border bg-muted px-1.5 py-1 text-center font-mono">i</kbd>
          <span>Show or hide details</span>
          <kbd class="rounded border bg-muted px-1.5 py-1 text-center font-mono">e</kbd>
          <span>Resolve conversation</span>
          <kbd class="rounded border bg-muted px-1.5 py-1 text-center font-mono">#</kbd>
          <span>Delete conversation (move to Trash)</span>
          <kbd class="rounded border bg-muted px-1.5 py-1 text-center font-mono">!</kbd>
          <span>Mark conversation as spam</span>
          <kbd class="rounded border bg-muted px-1.5 py-1 text-center font-mono">x</kbd>
          <span>Select conversation; c, e, # and ! then apply to all selected</span>
          <kbd class="rounded border bg-muted px-1.5 py-1 text-center font-mono">/</kbd>
          <span>Focus conversation search</span>
          <kbd class="rounded border bg-muted px-1.5 py-1 text-center font-mono">?</kbd>
          <span>Toggle this help</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import {
  storeUndoneReplyDraft,
  SUPPORT_REPLY_HELD_EVENT,
  UNDO_SEND_MARGIN_MS,
  UNDO_SEND_MS,
} from '~/lib/support-undo-send'
import { loadActiveProject } from '~/lib/active-project'
import { undoStatusPatch } from '~/lib/support-snooze'
import { supportMacroPatch } from '~/lib/support-macros'
import {
  DEFAULT_SUPPORT_VIEW,
  normalizeSupportFilters,
  sameSupportFilters,
  supportFiltersFromQuery,
  supportFiltersToListParams,
  supportFiltersToQuery,
} from '~/lib/support-saved-views'
import { conversationCount, idRange, SUPPORT_BULK_LIMIT, supportBulkMessage, supportBulkUndo } from '~/lib/support-bulk'
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'
import { clearMobileHeader, mobileShell, setMobileHeader } from '~/lib/mobile-shell'
import { clearDashboardBootstrapCache } from '~/lib/dashboard-bootstrap-client'
import {
  findScopeProject,
  isAllProjects,
  parseProjectFilter,
  projectFilterParam,
  readRememberedProjectFilter,
  scopeProjects,
  scopeProjectsWithModule,
} from '~/lib/project-scope'
import {
  getNextSupportConversationId,
  getSupportShortcutAction,
  isSupportShortcutEditableTarget,
} from '~/lib/support-keyboard-shortcuts'

const ACTIVE_PROJECT_CHANGED_EVENT = 'veerify:active-project-changed'
const SUPPORT_DRAFT_STATE_CHANGED_EVENT = 'veerify:support-draft-state-changed'
// All projects has no single inbox: `activeInboxId` holds this marker so the per-inbox context checks keep working.
const COMBINED_INBOX_ID = 'all-inboxes'
const VIEW_LABELS = {
  inbox: 'Inbox',
  'assigned-to-me': 'Assigned to me',
  unassigned: 'Unassigned',
  'breaching-soon': 'Breaching soon',
  snoozed: 'Snoozed',
  resolved: 'Resolved',
  archived: 'Archived',
  spam: 'Spam',
  trash: 'Trash',
  all: 'All conversations',
}
// Views that only show conversations still being worked: resolving one takes it out.
const WORKING_VIEWS = ['inbox', 'assigned-to-me', 'unassigned', 'breaching-soon']
const EMPTY_UNREAD_COUNTS = { inbox: 0, unassigned: 0, assignedToMe: 0, breachingSoon: 0, byAddress: {} }
// Container width from which the details panel sits beside the thread instead of sliding over it.
const DETAILS_INLINE_MIN_WIDTH = 1340
const DETAILS_OPEN_STORAGE_KEY = 'veerify:support:details-open'
const DRAFT_STORAGE_PREFIX = 'veerify:support:draft'
const DRAFT_MODES = ['reply', 'note']

export default {
  name: 'SupportInboxPage',

  created() {
    useHead({ title: 'Inbox' })
  },

  data() {
    return {
      // Open "Reply sent · Undo" offers (#38): `{ expiresAt, toastId, timer, expire }`.
      undoOffers: [],
      activeProjectId: '',
      activeProject: null,
      activeProjectProducts: [],
      supportDisabled: false,
      currentUserId: '',
      currentUserName: '',
      contextGeneration: 0,
      activeProjectListenerReady: false,
      isLoadingProject: true,
      projectError: null,

      // All projects: one list over every inbox the user can work in (see `/api/support/conversations/combined`).
      combined: false,
      scopeContext: null,
      projectFilter: [],
      projectCounts: null,
      totalInboxes: 0,
      combinedInboxes: [],
      combinedLoaded: false,
      subscribedInboxKey: '',
      // The inbox and project of the open conversation: members, addresses, tags and products are theirs.
      focus: null,
      focusLoading: false,
      focusToken: 0,
      focusProducts: [],
      conversationsRequestId: 0,
      isOpeningProject: false,

      inboxes: [],
      activeInboxId: null,
      isLoadingInboxes: true,
      inboxesError: null,
      inboxAccessError: null,

      inboxMembers: [],

      // View and filters of the list; changed only through `setListFilters`.
      listFilters: { view: DEFAULT_SUPPORT_VIEW },
      savedViews: [],
      activeSavedViewId: null,
      showViewDialog: false,
      addresses: [],
      inboxSendingAddress: null,
      tags: [],
      conversationTags: [],
      conversationTagsBusy: false,
      showDetails: false,

      conversations: [],
      isLoadingConversations: true,
      isLoadingMoreConversations: false,
      conversationsError: null,
      // Selecting several conversations (#44). `selectionAnchor` is where a shift-click range starts.
      selecting: false,
      selectedIds: [],
      selectionAnchor: null,
      bulkBusy: false,
      // A macro with a reply waiting for its confirmation, and the conversations it was started on (#41).
      macroToSend: null,
      macroRecipients: [],
      reloadTimer: null,
      hasMoreConversations: false,
      conversationsNextCursor: null,
      conversationSearch: '',
      csatSummary: null,
      conversationSearchDebounceTimer: null,
      unreadCounts: { ...EMPTY_UNREAD_COUNTS },
      conversationDraftIds: [],
      contactCache: {},

      selectedConversationId: null,
      conversationDetail: null,
      conversationContact: null,
      isLoadingDetail: false,
      detailError: null,
      isUpdatingConversation: false,
      showFeedbackBridgeDialog: false,
      isCreatingFeedback: false,

      messages: [],
      isLoadingMessages: false,
      messagesError: null,

      contactPanelContact: null,
      contactPanelCompany: null,
      contactPanelLoading: false,
      contactPanelError: null,
      timelineLinked: [],
      timelineProbableFeedback: [],
      timelineLinkedLoading: false,
      timelineProbableLoading: false,
      timelineLinkedMoreLoading: false,
      timelineProbableMoreLoading: false,
      timelineLinkedHasMore: false,
      timelineProbableHasMore: false,
      timelineLinkedCursor: null,
      timelineProbableCursor: null,
      timelineLinkedError: null,
      timelineProbableError: null,
      timelineLinkedMoreError: null,
      timelineProbableMoreError: null,
      timelineGeneration: 0,
      timelineLinkedGeneration: 0,
      timelineProbableGeneration: 0,
      previousConversations: [],
      previousConversationsLoading: false,
      linkingFeedbackId: null,

      unsubscribeInboxChannel: null,
      unsubscribeConversationChannel: null,
      unregisterReconnectHook: null,
      showShortcutHelp: false,
      showInboxSheet: false,
      pageWidth: null,
      pageResizeObserver: null,
    }
  },

  computed: {
    noInbox() {
      if (this.combined) return this.combinedLoaded && this.totalInboxes === 0
      return !this.isLoadingInboxes && !this.inboxesError && this.inboxes.length === 0
    },

    scopeProjectList() {
      return scopeProjects(this.scopeContext)
    },

    // The project of the open conversation: the active one, or in All projects the conversation's own.
    threadProjectId() {
      if (!this.combined) return this.activeProjectId
      return this.focus?.projectId || this.conversationDetail?.projectId || ''
    },

    threadProject() {
      if (!this.combined) return this.activeProject
      return findScopeProject(this.scopeContext, this.threadProjectId)
    },

    // Shown (tag, "Open in …", the composer's From note) only in All projects.
    threadScopeProject() {
      return this.combined ? this.threadProject : null
    },

    threadProducts() {
      return this.combined ? this.focusProducts : this.activeProjectProducts
    },

    listSubtitle() {
      if (!this.combined) return ''
      const count = this.projectFilter.length || scopeProjectsWithModule(this.scopeContext, 'supportEnabled').length
      return `Newest first, across ${count} ${count === 1 ? 'project' : 'projects'}`
    },
    showNotice() {
      return Boolean(this.projectError) || this.supportDisabled || this.noInbox
    },
    // Mirrors the @4xl/panes container query (56rem): below it the inbox
    // sidebar moves into a drawer opened from a compact toolbar. Rendered
    // with v-if so the desktop DOM carries no hidden duplicates. The extra
    // 2px is the pane card's border, which the container query excludes.
    isCompactPanes() {
      return this.forceSinglePane || (this.pageWidth !== null && this.pageWidth < 898)
    },
    // Phones sideways and a foldable's cover screen in landscape are wide but only ~400px tall: list and
    // thread side by side would leave the thread a sliver, so show one pane at a time with the full height.
    forceSinglePane() {
      return mobileShell.isShortLandscape
    },
    usesBottomSheet() {
      return this.usesPhoneHeader && !this.forceSinglePane
    },
    // Tablets and unfolded foldables (list + thread fit, the full sidebar does not):
    // an icon rail keeps the views visible. Mirrors @2xl/panes (42rem).
    showViewRail() {
      return this.isCompactPanes && !this.forceSinglePane && this.pageWidth >= 672
    },
    // Phones: the list title (view switcher) and count move into the one top bar of the layout.
    usesPhoneHeader() {
      return (
        mobileShell.isCompact === true &&
        this.isCompactPanes &&
        !this.showViewRail &&
        !this.isLoadingProject &&
        !this.showNotice
      )
    },
    phoneHeader() {
      if (!this.usesPhoneHeader) return null
      const count = this.conversationsEnriched.length
      return {
        title: this.activeViewLabel,
        count: !this.isLoadingConversations && count ? `${count}${this.hasMoreConversations ? '+' : ''}` : '',
        onTitleClick: this.openInboxSheet,
        titleTestId: 'support-list-title-views',
        // An open conversation brings its own header (back) and composer.
        hidden: Boolean(this.selectedConversationId),
      }
    },

    activeInbox() {
      if (this.combined) return null
      return this.inboxes.find((inbox) => inbox.id === this.activeInboxId) || null
    },

    detailsInline() {
      return this.pageWidth !== null && this.pageWidth >= DETAILS_INLINE_MIN_WIDTH
    },

    activeView() {
      return this.listFilters.view
    },
    activeAddressId() {
      return this.listFilters.addressId || null
    },
    activeTagId() {
      return this.listFilters.tagId || null
    },
    activeSavedView() {
      return this.savedViews.find((view) => view.id === this.activeSavedViewId) || null
    },
    savedViewChanged() {
      return Boolean(this.activeSavedView) && !sameSupportFilters(this.activeSavedView.filters, this.listFilters)
    },
    /** The view to mark in the sidebar: none while a saved view is open. */
    markedView() {
      return this.activeSavedView ? '' : this.activeView
    },

    activeViewLabel() {
      if (this.activeSavedView) return this.activeSavedView.name
      return VIEW_LABELS[this.activeView] || 'Inbox'
    },

    activeAddress() {
      return this.addresses.find((address) => address.id === this.activeAddressId) || null
    },

    activeTag() {
      return this.tags.find((tag) => tag.id === this.activeTagId) || null
    },

    receivingAddress() {
      const id = this.conversationDetail?.mailAddressId
      return (id && this.addresses.find((address) => address.id === id)?.address) || ''
    },

    sidebarProps() {
      return {
        inboxes: this.combined ? this.combinedInboxes : this.inboxes,
        combined: this.combined,
        activeInboxId: this.combined ? null : this.activeInboxId,
        isLoading: this.isLoadingInboxes,
        error: this.inboxesError,
        capabilities: this.activeInbox?.capabilities,
        activeView: this.markedView,
        savedViews: this.savedViews,
        activeSavedViewId: this.activeSavedViewId,
        unreadCounts: this.unreadCounts,
        addresses: this.addresses,
        activeAddressId: this.activeAddressId,
        tags: this.tags,
        activeTagId: this.activeTagId,
      }
    },

    sidebarListeners() {
      return {
        'select-inbox': this.selectInbox,
        'select-view': this.selectView,
        'select-saved-view': this.selectSavedView,
        'select-address': this.selectAddress,
        'select-tag': this.selectTag,
        retry: this.loadInboxes,
        'create-tag': this.createTag,
      }
    },

    // Feedback on for the open conversation's project (its own switch in All projects)
    threadFeedbackEnabled() {
      const modules = this.combined ? this.threadProject?.modules : this.scopeContext?.modules
      return modules?.feedbackEnabled !== false
    },

    detailsProps() {
      return {
        conversation: this.conversationDetail,
        feedbackEnabled: this.threadFeedbackEnabled,
        currentUserId: this.currentUserId,
        members: this.inboxMembers,
        isUpdating: this.isUpdatingConversation,
        tags: this.tags,
        conversationTags: this.conversationTags,
        tagsBusy: this.conversationTagsBusy,
      }
    },

    detailsListeners() {
      return {
        close: () => this.setDetailsOpen(false),
        'update-conversation': this.patchConversation,
        'convert-to-feedback': () => {
          // Two modals do not stack well: the slide-over closes before the dialog opens.
          if (!this.detailsInline) this.showDetails = false
          this.openFeedbackBridgeDialog()
        },
        'add-tag': this.addConversationTag,
        'remove-tag': this.removeConversationTag,
      }
    },

    contactPanelProps() {
      return {
        feedbackEnabled: this.threadFeedbackEnabled,
        contact: this.contactPanelContact,
        company: this.contactPanelCompany,
        isLoading: this.contactPanelLoading,
        error: this.contactPanelError,
        linked: this.timelineLinked,
        probableFeedback: this.timelineProbableFeedback,
        linkedLoading: this.timelineLinkedLoading,
        probableLoading: this.timelineProbableLoading,
        linkedMoreLoading: this.timelineLinkedMoreLoading,
        probableMoreLoading: this.timelineProbableMoreLoading,
        linkedHasMore: this.timelineLinkedHasMore,
        probableHasMore: this.timelineProbableHasMore,
        linkedError: this.timelineLinkedError,
        probableError: this.timelineProbableError,
        linkedMoreError: this.timelineLinkedMoreError,
        probableMoreError: this.timelineProbableMoreError,
        previousConversations: this.previousConversations,
        previousConversationsLoading: this.previousConversationsLoading,
        linkingId: this.linkingFeedbackId,
      }
    },

    contactPanelListeners() {
      return {
        retry: this.loadContactPanel,
        'link-feedback': this.linkFeedback,
        'unlink-feedback': this.unlinkFeedback,
        'load-linked': (reset) => this.loadTimelineSection('linked', reset),
        'load-probable': (reset) => this.loadTimelineSection('probable', reset),
        'select-conversation': this.selectConversation,
      }
    },

    /** What the list shows. A selection belongs to it: another inbox, view or filter starts without one. */
    listScope() {
      return JSON.stringify([
        this.contextGeneration,
        this.activeInboxId,
        supportFiltersToQuery(this.listFilters),
        this.conversationSearch,
        this.projectFilter,
      ])
    },

    conversationsEnriched() {
      return this.conversations.map((item) => {
        const cached = this.contactCache[item.contactId]
        const isSentinel = cached === 'loading' || cached === 'error'
        return {
          ...item,
          contact: cached && !isSentinel ? cached : null,
          contactLoading: cached === 'loading',
          hasDraft: this.conversationDraftIds.includes(item.id),
        }
      })
    },
  },

  watch: {
    listScope() {
      this.clearSelection()
    },
    phoneHeader: {
      immediate: true,
      handler(header) {
        if (header) setMobileHeader(this, header)
        else clearMobileHeader(this)
      },
    },
    // Inline (wide panes) the panel stays open unless the agent closed it; as a slide-over it starts closed.
    detailsInline: {
      handler(inline) {
        this.showDetails = inline ? this.storageGet(DETAILS_OPEN_STORAGE_KEY) !== '0' : false
      },
    },
  },

  async mounted() {
    if (import.meta.client) {
      this.pageWidth = this.$refs.pageRoot?.clientWidth ?? null
      this.showDetails = this.detailsInline && this.storageGet(DETAILS_OPEN_STORAGE_KEY) !== '0'
      if (typeof ResizeObserver !== 'undefined' && this.$refs.pageRoot) {
        this.pageResizeObserver = new ResizeObserver(([entry]) => {
          this.pageWidth = entry.contentRect.width
        })
        this.pageResizeObserver.observe(this.$refs.pageRoot)
      }
      window.addEventListener('keydown', this.handleKeyboardShortcut)
      window.addEventListener(SUPPORT_DRAFT_STATE_CHANGED_EVENT, this.handleDraftStateWindowEvent)
      window.addEventListener(SUPPORT_REPLY_HELD_EVENT, this.handleReplyHeldEvent)
      document.addEventListener('visibilitychange', this.handleUndoVisibility)
    }
    await this.initProjectContext()

    if (import.meta.client) {
      window.addEventListener(ACTIVE_PROJECT_CHANGED_EVENT, this.handleActiveProjectChanged)
      this.activeProjectListenerReady = true
      this.unregisterReconnectHook = this.$realtime.onReconnect(this.handleRealtimeReconnect)
    }
  },

  beforeUnmount() {
    clearMobileHeader(this)
    this.pageResizeObserver?.disconnect()
    if (import.meta.client) {
      window.removeEventListener('keydown', this.handleKeyboardShortcut)
      window.removeEventListener(ACTIVE_PROJECT_CHANGED_EVENT, this.handleActiveProjectChanged)
      window.removeEventListener(SUPPORT_DRAFT_STATE_CHANGED_EVENT, this.handleDraftStateWindowEvent)
      window.removeEventListener(SUPPORT_REPLY_HELD_EVENT, this.handleReplyHeldEvent)
      document.removeEventListener('visibilitychange', this.handleUndoVisibility)
      // The toaster outlives this page: an Undo offer left on screen would act on a page that is gone.
      for (const offer of [...this.undoOffers]) offer.expire()
    }
    if (this.unregisterReconnectHook) this.unregisterReconnectHook()
    if (this.unsubscribeInboxChannel) this.unsubscribeInboxChannel()
    if (this.unsubscribeConversationChannel) this.unsubscribeConversationChannel()
    if (this.conversationSearchDebounceTimer) clearTimeout(this.conversationSearchDebounceTimer)
    clearTimeout(this.reloadTimer)
  },

  methods: {
    openInboxSheet() {
      this.showInboxSheet = true
    },
    handleKeyboardShortcut(event) {
      if (event.key === 'Escape' && this.showShortcutHelp) {
        event.preventDefault()
        this.showShortcutHelp = false
        return
      }
      if (event.key === 'Escape' && this.selecting && !event.defaultPrevented) {
        // Escape first closes the menu or dialog that is open over the list.
        if (!document.querySelector('[role="menu"], [role="dialog"]')) this.clearSelection()
        return
      }
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      if (isSupportShortcutEditableTarget(event.target)) return

      const action = getSupportShortcutAction(event.key)
      if (!action) return
      event.preventDefault()

      const bulk = this.selectedIds.length ? this.bulkShortcut(action) : undefined
      if (bulk !== undefined) {
        if (bulk) void this.applyBulk(bulk, 'you')
      } else if (action === 'select') {
        if (this.selectedConversationId) this.toggleSelection({ id: this.selectedConversationId })
      } else if (action === 'next' || action === 'previous') {
        this.navigateConversations(action === 'next' ? 1 : -1)
      } else if (action === 'reply' || action === 'note') {
        this.setComposerMode(action)
      } else if (action === 'claim') {
        void this.claimConversation()
      } else if (action === 'resolve') {
        void this.patchConversation({ status: 'resolved' })
      } else if (action === 'delete') {
        if (!this.conversationDetail?.deletedAt) void this.patchConversation({ deleted: true })
      } else if (action === 'spam') {
        if (!this.conversationDetail?.spamAt && !this.conversationDetail?.deletedAt)
          void this.patchConversation({ spam: true })
      } else if (action === 'search') {
        this.focusConversationSearch()
      } else if (action === 'details') {
        if (this.selectedConversationId) this.toggleDetails()
      } else if (action === 'help') {
        this.showShortcutHelp = !this.showShortcutHelp
      }
    },

    /** With conversations selected, these keys act on all of them; null where the view has no such action. */
    bulkShortcut(action) {
      const inFolder = this.activeView === 'trash' || this.activeView === 'spam'
      if (action === 'claim') return inFolder ? null : { patch: { assigneeUserId: this.currentUserId } }
      if (action === 'resolve') return inFolder ? null : { patch: { status: 'resolved' } }
      if (action === 'spam') return inFolder ? null : { patch: { spam: true } }
      if (action === 'delete') return this.activeView === 'trash' ? null : { patch: { deleted: true } }
      return undefined
    },

    clearSelection() {
      this.selecting = false
      this.selectedIds = []
      this.selectionAnchor = null
    },

    /** Tick or untick a row; with `range` (shift-click) everything from the last ticked row to this one. */
    toggleSelection({ id, range = false }) {
      const listed = this.conversations.map((conversation) => conversation.id)
      if (this.bulkBusy || !listed.includes(id)) return
      if (this.selectedIds.includes(id) && !range) {
        this.setSelection(this.selectedIds.filter((selected) => selected !== id))
      } else {
        const added = range ? idRange(listed, this.selectionAnchor, id) : [id]
        this.setSelection([...new Set([...this.selectedIds, ...added])])
      }
      this.selectionAnchor = id
    },

    toggleAllSelected() {
      if (this.bulkBusy) return
      const all = this.conversations.map((conversation) => conversation.id)
      const allSelected = this.selectedIds.length >= Math.min(all.length, SUPPORT_BULK_LIMIT)
      this.setSelection(allSelected ? [] : all)
    },

    /** Unticking the last conversation ends selecting. */
    setSelection(ids) {
      if (!ids.length) {
        this.clearSelection()
        return
      }
      if (ids.length > SUPPORT_BULK_LIMIT) toast(`You can select up to ${SUPPORT_BULK_LIMIT} conversations at once.`)
      this.selecting = true
      this.selectedIds = ids.slice(0, SUPPORT_BULK_LIMIT)
    },

    /** Change every selected conversation and offer Undo. `name`: the assignee or tag, for the message. */
    async applyBulk(change, name = '') {
      if (this.bulkBusy || !this.selectedIds.length) return
      const request = { ...change, items: this.bulkItems(this.selectedIds) }
      const results = await this.sendBulk(request, this.keepFailedSelected())
      if (!results) return
      const changed = results.filter((result) => result.ok && result.changed)
      const undo = supportBulkUndo(change, results)
      if (undo) {
        toast(supportBulkMessage(change, changed.length, name), {
          action: { label: 'Undo', onClick: () => void this.undoBulk(undo) },
        })
      }
      this.reportBulkFailures(results, undo)
    },

    async undoBulk(request) {
      const results = await this.sendBulk(request)
      if (!results) return
      const left = results.filter((result) => !result.ok)
      const undone = results.length - left.length
      if (undone) toast(`Undone for ${conversationCount(undone)}`)
      if (left.length) {
        const changedSince = left.every((result) => result.error.statusCode === 409)
        toast.error(
          changedSince
            ? `${conversationCount(left.length)} changed since and stayed as it is now`
            : `Could not undo ${conversationCount(left.length)}: ${left[0].error.message}`
        )
      }
    },

    /** Run a macro on the open conversation: a reply goes into the editor, anything else is done at once (#41). */
    async runMacroHere(macro) {
      const id = this.selectedConversationId
      if (!id || this.bulkBusy) return
      if (macro.reply) {
        this.$refs.composer?.startMacro?.(macro)
        return
      }
      await this.applyMacro(macro, [id], { advance: true })
    },

    /** Run a macro on the selected conversations; one that emails customers asks first. */
    async runMacroOnSelection(macro) {
      if (this.bulkBusy || !this.selectedIds.length) return
      if (macro.reply) {
        this.macroRecipients = this.conversationsEnriched.filter((item) => this.selectedIds.includes(item.id))
        this.macroToSend = macro
        return
      }
      await this.applyMacro(macro, this.selectedIds)
    },

    async applyMacro(macro, ids, { advance = false } = {}) {
      const request = { macroId: macro.id, macroUpdatedAt: macro.updatedAt, items: this.bulkItems(ids) }
      const results = await this.sendBulk(request, this.keepFailedSelected(), { advance })
      if (!results) return
      const undo = supportBulkUndo({ patch: supportMacroPatch(macro.actions, this.currentUserId) }, results)
      const changed = results.filter((result) => result.ok && result.changed)
      if (undo) {
        toast(`Ran ${macro.name} on ${conversationCount(changed.length)}`, {
          action: { label: 'Undo', onClick: () => void this.undoBulk(undo) },
        })
      }
      this.reportBulkFailures(results, undo)
    },

    /** Confirmed: email the macro's reply in every conversation it was started on, with Undo while it is held. */
    async sendMacro() {
      const macro = this.macroToSend
      const ids = this.macroRecipients.map((item) => item.id)
      this.macroToSend = null
      if (!macro || !ids.length || this.bulkBusy) return
      const request = {
        macroId: macro.id,
        macroUpdatedAt: macro.updatedAt,
        sendReply: true,
        items: this.bulkItems(ids),
      }
      const startedAt = Date.now()
      const results = await this.sendBulk(request, this.keepFailedSelected(), {
        onAnswer: (answers) => {
          const held = answers.filter((result) => result.ok && result.messageId && result.undoMs)
          if (!held.length) return
          this.offerUndoSend({
            message: held.length === 1 ? '1 reply sent' : `${held.length} replies sent`,
            // The first hold to end closes the offer: Undo takes back all of them or is not offered.
            undoDeadline: startedAt + Math.min(...held.map((result) => result.undoMs)),
            undo: () => this.undoMacroReplies(held),
          })
        },
      })
      if (results) this.reportBulkFailures(results, true, 'Could not send in')
    },

    async undoMacroReplies(held) {
      const items = held.map(({ conversationId, messageId }) => ({ conversationId, messageId }))
      let results
      try {
        const response = await $fetch('/api/support/conversations/bulk/undo-replies', {
          method: 'POST',
          body: { items },
        })
        results = response?.data?.results || []
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Could not undo the replies'))
        return
      }
      const undone = results.filter((result) => result.ok).length
      if (undone) toast(undone === 1 ? '1 reply not sent' : `${undone} replies not sent`)
      if (undone < results.length) {
        toast.error(`Too late for ${conversationCount(results.length - undone)}: already sent.`)
      }
      await this.reloadAfterUndo(items.map((item) => item.conversationId))
    },

    bulkItems(ids) {
      return ids.map((conversationId) => ({ conversationId }))
    },

    /** Conversations that failed stay selected, unless the list has moved on to something else. */
    keepFailedSelected() {
      const scope = this.listScope
      return (answers) => {
        if (scope !== this.listScope) return
        const doneIds = answers.filter((result) => result.ok).map((result) => result.conversationId)
        if (this.selectedIds.length) this.setSelection(this.selectedIds.filter((id) => !doneIds.includes(id)))
      }
    },

    reportBulkFailures(results, didSomething, what = 'Could not change') {
      const failed = results.filter((result) => !result.ok)
      if (failed.length) {
        toast.error(`${what} ${conversationCount(failed.length)}: ${failed[0].error.message}`)
      } else if (!didSomething) {
        toast(
          results.length === 1
            ? 'Nothing to change: the conversation already was that way.'
            : 'Nothing to change: the selected conversations already were that way.'
        )
      }
    },

    /**
     * Send a bulk request, then show the list and the open conversation as they are now. `onDone` gets the results
     * before that reload, `onAnswer` even when the page has moved on. `advance`: when the open conversation leaves the
     * view, open the next one. Returns the per-conversation results, or null when the request itself failed.
     */
    async sendBulk(request, onDone = null, { advance = false, onAnswer = null } = {}) {
      const context = {
        generation: this.contextGeneration,
        projectId: this.activeProjectId,
        inboxId: this.activeInboxId,
      }
      const current = () => this.isCurrentContext(context.generation, context.projectId, context.inboxId)
      this.bulkBusy = true
      let results
      try {
        const response = await $fetch('/api/support/conversations/bulk', { method: 'POST', body: request })
        results = response?.data?.results || []
      } catch (err) {
        toast.error(apiErrorMessage(err, 'Failed to update these conversations'))
        return null
      } finally {
        this.bulkBusy = false
      }
      onAnswer?.(results)
      if (!current()) return results

      onDone?.(results)
      const openId = this.selectedConversationId
      const nextId = this.neighbourConversationId(openId)
      const reloads = [this.loadConversations(true, context)]
      if (openId && results.some((result) => result.conversationId === openId && result.changed)) {
        const open = { ...context, conversationId: openId }
        await this.loadConversationDetail(open)
        if (this.selectedConversationId === openId && this.leavesView(this.conversationDetail)) {
          if (advance) await this.advanceFrom(openId, nextId, context)
          else this.closeConversation()
        } else {
          reloads.push(this.loadMessages(open), this.loadConversationTags(open))
        }
      }
      await Promise.all(reloads)
      return results
    },

    navigateConversations(direction) {
      const nextConversationId = getNextSupportConversationId(
        this.conversations.map((conversation) => conversation.id),
        this.selectedConversationId,
        direction
      )
      if (!nextConversationId || nextConversationId === this.selectedConversationId) return
      void this.selectConversation(nextConversationId)
    },

    setComposerMode(mode) {
      const composer = this.$refs.composer
      if (!composer || typeof composer.setMode !== 'function') return
      composer.setMode(mode)
      this.$nextTick(() => composer.$refs?.input?.focus?.())
    },

    focusConversationSearch() {
      if (!import.meta.client) return
      const input = document.querySelector('[data-testid="support-conversation-search"]')
      input?.focus?.()
    },

    async handleActiveProjectChanged() {
      this.resetInboxState()
      await this.initProjectContext()
    },

    resetInboxState() {
      this.contextGeneration += 1
      if (this.unsubscribeInboxChannel) {
        this.unsubscribeInboxChannel()
        this.unsubscribeInboxChannel = null
      }
      if (this.unsubscribeConversationChannel) {
        this.unsubscribeConversationChannel()
        this.unsubscribeConversationChannel = null
      }
      this.inboxes = []
      this.currentUserId = ''
      this.currentUserName = ''
      this.activeInboxId = null
      this.inboxMembers = []
      this.addresses = []
      this.listFilters = { view: DEFAULT_SUPPORT_VIEW }
      this.savedViews = []
      this.activeSavedViewId = null
      this.showViewDialog = false
      this.tags = []
      this.conversationTags = []
      this.inboxSendingAddress = null
      this.conversationSearch = ''
      this.csatSummary = null
      if (this.conversationSearchDebounceTimer) {
        clearTimeout(this.conversationSearchDebounceTimer)
        this.conversationSearchDebounceTimer = null
      }
      this.conversations = []
      this.unreadCounts = { ...EMPTY_UNREAD_COUNTS }
      this.conversationDraftIds = []
      this.contactCache = {}
      this.selectedConversationId = null
      this.conversationDetail = null
      this.conversationContact = null
      this.messages = []
      this.resetContactPanel()
      this.combined = false
      this.scopeContext = null
      this.projectFilter = []
      this.projectCounts = null
      this.totalInboxes = 0
      this.combinedInboxes = []
      this.combinedLoaded = false
      this.subscribedInboxKey = ''
      this.focus = null
      this.focusLoading = false
      this.focusToken += 1
      this.focusProducts = []
      this.conversationsError = null
      this.hasMoreConversations = false
      this.conversationsNextCursor = null
    },

    async initProjectContext() {
      const generation = this.contextGeneration
      this.isLoadingProject = true
      this.projectError = null

      try {
        // Shared cache: a warm navigation resolves at once; session loads alongside.
        const sessionPromise = $fetch('/api/auth/session')
        sessionPromise.catch(() => {})
        const activeContext = await loadActiveProject()
        const activeProjectData = activeContext?.project

        if (!activeProjectData?.id) {
          if (generation === this.contextGeneration) {
            this.projectError = 'No active project found'
            this.isLoadingProject = false
          }
          return
        }

        if (generation !== this.contextGeneration) return
        this.activeProjectId = activeProjectData.id
        this.activeProject = activeProjectData
        this.activeProjectProducts = activeContext.products || []
        this.scopeContext = activeContext
        this.combined = isAllProjects(activeContext)
        this.supportDisabled = this.combined
          ? scopeProjectsWithModule(activeContext, 'supportEnabled').length === 0
          : activeContext.modules?.supportEnabled === false
        if (this.supportDisabled) {
          this.isLoadingProject = false
          return
        }
        const sessionResponse = await sessionPromise
        if (generation !== this.contextGeneration) return
        this.currentUserId = sessionResponse?.data?.user?.id || ''
        this.currentUserName = sessionResponse?.data?.user?.name || sessionResponse?.data?.user?.email || ''
        this.isLoadingProject = false
        if (this.combined) await this.loadCombinedInbox({ generation, projectId: activeProjectData.id })
        else await this.loadInboxes({ generation, projectId: activeProjectData.id })
      } catch {
        if (generation === this.contextGeneration) {
          this.projectError = 'Something went wrong. Please try again.'
          this.isLoadingProject = false
        }
      }
    },

    isCurrentContext(generation, projectId, inboxId = null) {
      return (
        generation === this.contextGeneration &&
        this.activeProjectId === projectId &&
        (!inboxId || this.activeInboxId === inboxId)
      )
    },

    isCurrentConversation(generation, projectId, inboxId, conversationId) {
      return this.isCurrentContext(generation, projectId, inboxId) && this.selectedConversationId === conversationId
    },

    async loadInboxes({
      recovering = false,
      generation = this.contextGeneration,
      projectId = this.activeProjectId,
    } = {}) {
      if (!projectId || !this.isCurrentContext(generation, projectId)) return

      this.isLoadingInboxes = true
      this.inboxesError = null
      if (!recovering) this.inboxAccessError = null

      try {
        const response = await $fetch('/api/support/inboxes', { params: { projectId } })
        if (!this.isCurrentContext(generation, projectId)) return
        this.inboxes = response?.data?.inboxes || []

        const requestedInboxId = this.$route.query.inboxId
        const initialInboxId =
          (typeof requestedInboxId === 'string' && this.inboxes.some((i) => i.id === requestedInboxId)
            ? requestedInboxId
            : null) ||
          this.inboxes[0]?.id ||
          null

        if (initialInboxId) {
          await this.selectInbox(initialInboxId, { generation, projectId, useRouteView: true })
          // Deep link from a conversation_assigned notification
          // (`/inbox?conversationId=…`). Opened after the inbox loads,
          // because selectInbox clears any current selection.
          if (this.isCurrentContext(generation, projectId)) await this.openRequestedConversation()
        }
      } catch (error) {
        if (!this.isCurrentContext(generation, projectId)) return
        if (this.isForbiddenError(error)) {
          this.inboxes = []
          this.activeInboxId = null
          this.inboxMembers = []
          if (!recovering) this.inboxAccessError = 'You do not have access to this inbox'
          return
        }
        this.inboxesError = 'Failed to load inboxes. Please try again.'
      } finally {
        if (this.isCurrentContext(generation, projectId)) this.isLoadingInboxes = false
      }
    },

    /** The project filter to start with: the URL first, else what was remembered for this page. */
    initialProjectFilter() {
      const selectable = scopeProjectsWithModule(this.scopeContext, 'supportEnabled')
      const valid = (ids) => ids.filter((id) => selectable.some((project) => project.id === id))
      const fromUrl = valid(parseProjectFilter(this.$route.query.projects))
      if (fromUrl.length > 0) return fromUrl
      return valid(readRememberedProjectFilter('inbox', this.scopeProjectList[0]?.organizationId))
    },

    /** All projects: no inbox to pick, the one list covers every inbox. */
    async loadCombinedInbox({ generation = this.contextGeneration, projectId = this.activeProjectId } = {}) {
      if (!projectId || !this.isCurrentContext(generation, projectId)) return

      this.isLoadingInboxes = true
      this.inboxesError = null
      this.inboxAccessError = null
      this.activeInboxId = COMBINED_INBOX_ID
      this.listFilters = this.combinedFilters(supportFiltersFromQuery(this.$route.query))
      this.conversationSearch = this.normalizeConversationSearch(this.$route.query.search)
      this.projectFilter = this.initialProjectFilter()

      try {
        await this.loadConversations(true, { generation, projectId, inboxId: COMBINED_INBOX_ID })
        // Deep link from a notification (`/inbox?conversationId=…`), opened once the list is in.
        if (this.isCurrentContext(generation, projectId, COMBINED_INBOX_ID)) await this.openRequestedConversation()
      } finally {
        if (this.isCurrentContext(generation, projectId)) this.isLoadingInboxes = false
      }
    },

    async handleProjectFilterChange(ids) {
      if (ids.join(',') === this.projectFilter.join(',')) return
      this.unselectConversation()
      this.projectFilter = ids
      if (import.meta.client) {
        // The chips write `?projects=` themselves; `$route` may not show it yet, so state it here too.
        await this.$router
          .replace({ query: { ...this.$route.query, projects: projectFilterParam(ids), conversationId: undefined } })
          .catch(() => {})
      }
      await this.loadConversations(true)
    },

    /**
     * Members, addresses, tags and products of the open conversation's inbox and project (All projects).
     * The composer waits for them, so a reply never starts from another project's addresses.
     */
    async loadFocus(target, { generation = this.contextGeneration } = {}) {
      if (!target?.inboxId || !target?.projectId) return
      if (this.focus?.inboxId === target.inboxId) return
      const projectId = this.activeProjectId
      const token = ++this.focusToken
      this.focus = { projectId: target.projectId, inboxId: target.inboxId }
      this.focusLoading = true
      this.inboxMembers = []
      this.addresses = []
      this.inboxSendingAddress = null
      this.tags = []
      this.focusProducts = []

      const slug = findScopeProject(this.scopeContext, target.projectId)?.slug
      const [members, addresses, tags, products] = await Promise.allSettled([
        $fetch(`/api/support/inboxes/${target.inboxId}/members`),
        $fetch(`/api/support/inboxes/${target.inboxId}/addresses`),
        $fetch('/api/support/tags', { params: { projectId: target.projectId } }),
        slug ? $fetch(`/api/projects/${encodeURIComponent(slug)}/products`) : Promise.resolve(null),
      ])
      if (token !== this.focusToken || !this.isCurrentContext(generation, projectId)) return

      const forbidden = [members, addresses].find(
        (result) => result.status === 'rejected' && this.isForbiddenError(result.reason)
      )
      if (forbidden) {
        await this.recoverFromForbiddenInbox({ generation, projectId, inboxId: COMBINED_INBOX_ID })
        return
      }
      this.inboxMembers = members.status === 'fulfilled' ? members.value?.data?.members || [] : []
      this.addresses = addresses.status === 'fulfilled' ? addresses.value?.data?.addresses || [] : []
      this.inboxSendingAddress =
        (addresses.status === 'fulfilled' && addresses.value?.data?.inboxSendingAddress) ||
        this.combinedInboxes.find((inbox) => inbox.id === target.inboxId)?.emailAddress ||
        null
      this.tags = tags.status === 'fulfilled' ? tags.value?.data?.tags || [] : []
      this.focusProducts = products.status === 'fulfilled' ? products.value?.data || [] : []
      this.focusLoading = false
    },

    /** Switch to the conversation's project and keep it open there. */
    async openInProject() {
      const detail = this.conversationDetail
      const conversationId = this.selectedConversationId
      if (!detail?.projectId || !conversationId || this.isOpeningProject) return
      this.isOpeningProject = true
      try {
        // The single-project page opens this conversation from the address, as for a notification link.
        await this.$router.replace({
          query: { conversationId, inboxId: detail.inboxId, view: this.$route.query.view || undefined },
        })
        await $fetch('/api/projects/active', { method: 'POST', body: { projectId: detail.projectId } })
        clearDashboardBootstrapCache()
        if (import.meta.client) {
          window.dispatchEvent(
            new CustomEvent(ACTIVE_PROJECT_CHANGED_EVENT, { detail: { projectId: detail.projectId } })
          )
        }
      } catch (error) {
        toast.error(error?.data?.error?.message || 'Failed to switch project')
        await this.$router
          .replace({ query: { ...this.$route.query, inboxId: undefined, conversationId } })
          .catch(() => {})
      } finally {
        this.isOpeningProject = false
      }
    },

    async selectInbox(
      inboxId,
      { generation = this.contextGeneration, projectId = this.activeProjectId, useRouteView = false } = {}
    ) {
      if (!inboxId || inboxId === this.activeInboxId) return
      if (!this.isCurrentContext(generation, projectId)) return

      if (this.unsubscribeInboxChannel) {
        this.unsubscribeInboxChannel()
        this.unsubscribeInboxChannel = null
      }
      this.unselectConversation()

      this.activeInboxId = inboxId
      this.inboxAccessError = null
      this.listFilters = useRouteView
        ? supportFiltersFromQuery(this.$route.query)
        : normalizeSupportFilters({ view: DEFAULT_SUPPORT_VIEW })
      this.savedViews = []
      this.activeSavedViewId =
        useRouteView && typeof this.$route.query.saved === 'string' ? this.$route.query.saved : null
      this.showViewDialog = false
      this.addresses = []
      this.inboxSendingAddress = null
      this.conversationSearch = useRouteView ? this.normalizeConversationSearch(this.$route.query.search) : ''

      if (import.meta.client) {
        this.$router
          .replace({
            query: {
              ...this.$route.query,
              inboxId,
              ...supportFiltersToQuery(this.listFilters),
              saved: this.activeSavedViewId || undefined,
              search: this.conversationSearch || undefined,
            },
          })
          .catch(() => {})
      }

      await Promise.all([
        this.loadInboxMembers({ generation, projectId, inboxId }),
        this.loadAddresses({ generation, projectId, inboxId }),
        this.loadTags({ generation, projectId, inboxId }),
        this.loadSavedViews({ generation, projectId, inboxId }),
        this.loadConversations(true, { generation, projectId, inboxId }),
        this.loadCsatSummary({ generation, projectId }),
      ])
      if (this.isCurrentContext(generation, projectId, inboxId)) this.subscribeInbox()
    },

    isForbiddenError(error) {
      return error?.statusCode === 403 || error?.status === 403 || error?.response?.status === 403
    },

    async recoverFromForbiddenInbox({
      generation = this.contextGeneration,
      projectId = this.activeProjectId,
      inboxId = null,
    } = {}) {
      if (!this.isCurrentContext(generation, projectId, inboxId)) return
      if (this.combined) {
        // Access to one inbox went away: show the list again as the server now sees it.
        this.unselectConversation()
        this.focus = null
        this.focusLoading = false
        this.projectFilter = []
        if (import.meta.client) {
          await this.$router
            .replace({ query: { ...this.$route.query, projects: undefined, conversationId: undefined } })
            .catch(() => {})
        }
        await this.loadConversations(true, { generation, projectId, inboxId })
        if (this.isCurrentContext(generation, projectId)) this.inboxAccessError = 'You do not have access to this inbox'
        return
      }
      this.unselectConversation()
      this.activeInboxId = null
      this.inboxMembers = []
      this.conversations = []
      this.contactCache = {}
      if (import.meta.client) {
        await this.$router
          .replace({ query: { ...this.$route.query, inboxId: undefined, conversationId: undefined } })
          .catch(() => {})
      }
      await this.loadInboxes({ recovering: true, generation, projectId })
      if (this.isCurrentContext(generation, projectId)) this.inboxAccessError = 'You do not have access to this inbox'
    },

    async openRequestedConversation() {
      const requested = this.$route.query.conversationId
      if (typeof requested !== 'string' || !requested) return
      if (this.selectedConversationId === requested) return

      // The target may sit beyond the first page of the list, or in a
      // different inbox than the one that opened, so select it directly rather
      // than looking it up in `this.conversations`. selectConversation surfaces
      // its own error state if the id is unreadable.
      await this.selectConversation(requested)
    },

    async loadInboxMembers({
      generation = this.contextGeneration,
      projectId = this.activeProjectId,
      inboxId = this.activeInboxId,
    } = {}) {
      if (!inboxId || !this.isCurrentContext(generation, projectId, inboxId)) return
      try {
        const response = await $fetch(`/api/support/inboxes/${inboxId}/members`)
        if (!this.isCurrentContext(generation, projectId, inboxId)) return
        this.inboxMembers = response?.data?.members || []
      } catch (error) {
        if (!this.isCurrentContext(generation, projectId, inboxId)) return
        this.inboxMembers = []
        if (this.isForbiddenError(error)) await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
      }
    },

    async loadAddresses({
      generation = this.contextGeneration,
      projectId = this.activeProjectId,
      inboxId = this.activeInboxId,
    } = {}) {
      if (!inboxId || !this.isCurrentContext(generation, projectId, inboxId)) return
      try {
        const response = await $fetch(`/api/support/inboxes/${inboxId}/addresses`)
        if (!this.isCurrentContext(generation, projectId, inboxId)) return
        this.addresses = response?.data?.addresses || []
        this.inboxSendingAddress = response?.data?.inboxSendingAddress || this.activeInbox?.emailAddress || null
        // A stale ?address= from the URL must not filter the list by an address this inbox no longer has.
        if (this.activeAddressId && !this.addresses.some((address) => address.id === this.activeAddressId)) {
          this.listFilters = normalizeSupportFilters({ ...this.listFilters, addressId: undefined })
          await this.loadConversations(true, { generation, projectId, inboxId })
        }
      } catch {
        // The Addresses group is a convenience filter: without it the inbox still works.
        if (this.isCurrentContext(generation, projectId, inboxId)) this.addresses = []
      }
    },

    selectAddress(addressId) {
      return this.changeFilters({ addressId: addressId || undefined })
    },

    selectTag(tagId) {
      return this.changeFilters({ tagId: tagId || undefined })
    },

    changeFilters(patch) {
      return this.setListFilters({ ...this.listFilters, ...patch })
    },

    /** All projects filters by nothing that belongs to one inbox: addresses, tags and people. */
    combinedFilters({ addressId: _addressId, tagId: _tagId, assignee, ...filters }) {
      return ['me', 'none'].includes(assignee) ? { ...filters, assignee } : filters
    },

    /** Everything that changes what the list shows goes through here: state, address, then the list. */
    async setListFilters(filters, { savedViewId = this.activeSavedViewId } = {}) {
      const next = normalizeSupportFilters(filters)
      const changed = !sameSupportFilters(next, this.listFilters)
      if (!changed && savedViewId === this.activeSavedViewId) return
      if (changed) this.unselectConversation()
      this.listFilters = next
      this.activeSavedViewId = savedViewId
      if (import.meta.client) {
        await this.$router
          .replace({
            query: {
              ...this.$route.query,
              ...supportFiltersToQuery(next),
              saved: savedViewId || undefined,
              search: this.conversationSearch || undefined,
              ...(changed ? { conversationId: undefined } : {}),
            },
          })
          .catch(() => {})
      }
      if (changed) await this.loadConversations(true)
    },

    async loadSavedViews({
      generation = this.contextGeneration,
      projectId = this.activeProjectId,
      inboxId = this.activeInboxId,
    } = {}) {
      if (!inboxId || !this.isCurrentContext(generation, projectId, inboxId)) return
      try {
        const response = await $fetch('/api/support/views', { params: { inboxId } })
        if (!this.isCurrentContext(generation, projectId, inboxId)) return
        this.savedViews = response?.data?.views || []
        // Deleted, or no longer shared: its filters stay, as plain filters.
        if (this.activeSavedViewId && !this.activeSavedView) {
          await this.setListFilters(this.listFilters, { savedViewId: null })
        }
      } catch {
        // Shortcuts to filters: the inbox works without them.
        if (this.isCurrentContext(generation, projectId, inboxId)) this.savedViews = []
      }
    },

    selectSavedView(id) {
      const view = this.savedViews.find((item) => item.id === id)
      if (view) return this.setListFilters(view.filters, { savedViewId: id })
    },

    handleViewSaved(view) {
      if (view.inboxId !== this.activeInboxId) return
      this.savedViews = [...this.savedViews.filter((item) => item.id !== view.id), view].sort((a, b) =>
        a.name.localeCompare(b.name)
      )
      return this.setListFilters(this.listFilters, { savedViewId: view.id })
    },

    handleViewDeleted(id) {
      this.savedViews = this.savedViews.filter((item) => item.id !== id)
      if (id === this.activeSavedViewId) return this.setListFilters(this.listFilters, { savedViewId: null })
    },

    async loadTags({
      generation = this.contextGeneration,
      projectId = this.activeProjectId,
      inboxId = this.activeInboxId,
    } = {}) {
      if (!projectId || !this.isCurrentContext(generation, projectId, inboxId)) return
      try {
        const response = await $fetch('/api/support/tags', { params: { projectId } })
        if (!this.isCurrentContext(generation, projectId, inboxId)) return
        this.tags = response?.data?.tags || []
        if (this.activeTagId && !this.tags.some((tag) => tag.id === this.activeTagId)) {
          this.listFilters = normalizeSupportFilters({ ...this.listFilters, tagId: undefined })
          await this.loadConversations(true, { generation, projectId, inboxId })
        }
      } catch {
        // Tags are a filter and a label: the inbox works without them.
        if (this.isCurrentContext(generation, projectId, inboxId)) this.tags = []
      }
    },

    async loadConversationTags({
      generation = this.contextGeneration,
      projectId = this.activeProjectId,
      inboxId = this.activeInboxId,
      conversationId = this.selectedConversationId,
    } = {}) {
      if (!conversationId || !this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
      try {
        const response = await $fetch(`/api/support/conversations/${conversationId}/tags`)
        if (this.isCurrentConversation(generation, projectId, inboxId, conversationId)) {
          this.conversationTags = response?.data?.tags || []
        }
      } catch {
        if (this.isCurrentConversation(generation, projectId, inboxId, conversationId)) this.conversationTags = []
      }
    },

    async addConversationTag(tagId) {
      await this.changeConversationTag(tagId, 'add')
    },

    async removeConversationTag(tagId) {
      await this.changeConversationTag(tagId, 'remove')
    },

    async changeConversationTag(tagId, change) {
      const conversationId = this.selectedConversationId
      if (!conversationId || !tagId || this.conversationTagsBusy) return
      const context = {
        generation: this.contextGeneration,
        projectId: this.activeProjectId,
        inboxId: this.activeInboxId,
        conversationId,
      }
      this.conversationTagsBusy = true
      try {
        if (change === 'add') {
          await $fetch(`/api/support/conversations/${conversationId}/tags`, { method: 'POST', body: { tagId } })
        } else {
          await $fetch(`/api/support/conversations/${conversationId}/tags/${tagId}`, { method: 'DELETE' })
        }
        await Promise.all([this.loadConversationTags(context), this.loadMessages(context)])
      } catch (error) {
        if (this.isCurrentConversation(context.generation, context.projectId, context.inboxId, conversationId)) {
          toast.error(error?.data?.error?.message || 'Failed to update tags')
        }
      } finally {
        this.conversationTagsBusy = false
      }
    },

    async createTag(name) {
      if (!this.activeProjectId) return
      const generation = this.contextGeneration
      const projectId = this.activeProjectId
      const inboxId = this.activeInboxId
      if (!this.isCurrentContext(generation, projectId, inboxId)) return
      try {
        await $fetch('/api/support/tags', {
          method: 'POST',
          body: { projectId, name },
        })
        await this.loadTags({ generation, projectId, inboxId })
      } catch (error) {
        if (!this.isCurrentContext(generation, projectId, inboxId)) return
        if (this.isForbiddenError(error)) {
          await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
          return
        }
        toast.error(error?.data?.error?.message || 'Failed to create tag')
      }
    },

    normalizeConversationSearch(value) {
      if (typeof value !== 'string') return ''
      return value.trim().slice(0, 200)
    },

    /** Leaving a saved view for a standard one leaves its filters too; otherwise the filters stay. */
    selectView(view) {
      if (this.activeSavedView) return this.setListFilters({ view }, { savedViewId: null })
      return this.changeFilters({ view })
    },

    async loadConversations(
      reset,
      { generation = this.contextGeneration, projectId = this.activeProjectId, inboxId = this.activeInboxId } = {}
    ) {
      if (!inboxId || !this.isCurrentContext(generation, projectId, inboxId)) return

      // While selecting, the rows stay on screen (as many as are loaded) and the selection with them.
      const keepRows = reset && this.selecting && this.conversations.length > 0
      if (reset) {
        this.isLoadingConversations = !keepRows
        this.conversationsNextCursor = null
      } else {
        this.isLoadingMoreConversations = true
      }
      this.conversationsError = null
      // Only the newest request may fill the list (the project filter and realtime reload while one is in flight).
      const requestId = ++this.conversationsRequestId

      try {
        const common = {
          ...supportFiltersToListParams(this.listFilters),
          search: this.conversationSearch || undefined,
          limit: keepRows ? Math.min(100, Math.max(25, this.conversations.length)) : 25,
          cursor: reset ? undefined : this.conversationsNextCursor || undefined,
        }
        const response = this.combined
          ? await $fetch('/api/support/conversations/combined', {
              params: { ...common, projects: projectFilterParam(this.projectFilter) },
            })
          : await $fetch('/api/support/conversations', {
              params: {
                inboxId,
                ...common,
              },
            })

        if (!this.isCurrentContext(generation, projectId, inboxId) || requestId !== this.conversationsRequestId) return
        const page = response?.data?.conversations || []
        this.conversations = reset ? page : [...this.conversations, ...page]
        if (this.selectedIds.length) {
          const listed = new Set(this.conversations.map((conversation) => conversation.id))
          const kept = this.selectedIds.filter((id) => listed.has(id))
          if (kept.length < this.selectedIds.length) this.setSelection(kept)
        }
        this.unreadCounts = { ...EMPTY_UNREAD_COUNTS, ...(response?.data?.unreadCounts || {}) }
        this.hasMoreConversations = Boolean(response?.data?.hasMore)
        this.conversationsNextCursor = response?.data?.nextCursor || null
        if (this.combined) {
          this.projectCounts = response?.data?.projectCounts || {}
          this.totalInboxes = response?.data?.totalInboxes ?? 0
          this.combinedInboxes = response?.data?.inboxes || []
          this.combinedLoaded = true
          this.subscribeCombinedInboxes()
        }
        this.syncConversationDraftIndicators()

        await this.ensureContactsLoaded(
          page.map((c) => c.contactId),
          { generation, projectId, inboxId }
        )
      } catch (error) {
        if (!this.isCurrentContext(generation, projectId, inboxId) || requestId !== this.conversationsRequestId) return
        if (this.isForbiddenError(error)) {
          await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
          return
        }
        this.conversationsError = 'Failed to load conversations. Please try again.'
      } finally {
        if (this.isCurrentContext(generation, projectId, inboxId) && requestId === this.conversationsRequestId) {
          this.isLoadingConversations = false
          this.isLoadingMoreConversations = false
        }
      }
    },

    async loadCsatSummary({ generation = this.contextGeneration, projectId = this.activeProjectId } = {}) {
      if (!projectId || !this.isCurrentContext(generation, projectId)) return
      try {
        const response = await $fetch(`/api/support/projects/${projectId}/csat-summary`)
        if (!this.isCurrentContext(generation, projectId)) return
        this.csatSummary = response?.data || null
      } catch {
        if (this.isCurrentContext(generation, projectId)) this.csatSummary = null
      }
    },

    async applyConversationSearch() {
      if (!this.activeInboxId) return

      if (import.meta.client) {
        await this.$router
          .replace({
            query: {
              ...this.$route.query,
              search: this.conversationSearch || undefined,
            },
          })
          .catch(() => {})
      }

      await this.loadConversations(true)
    },

    handleConversationSearch(value) {
      this.conversationSearch = this.normalizeConversationSearch(value)
      if (this.conversationSearchDebounceTimer) clearTimeout(this.conversationSearchDebounceTimer)
      this.conversationSearchDebounceTimer = setTimeout(() => {
        this.conversationSearchDebounceTimer = null
        this.applyConversationSearch()
      }, 250)
    },

    async clearConversationSearch() {
      if (this.conversationSearchDebounceTimer) {
        clearTimeout(this.conversationSearchDebounceTimer)
        this.conversationSearchDebounceTimer = null
      }
      if (!this.conversationSearch) return
      this.conversationSearch = ''
      await this.applyConversationSearch()
    },

    draftKey(conversationId, mode) {
      return `${DRAFT_STORAGE_PREFIX}:${conversationId}:${mode}`
    },

    storageGet(key) {
      if (!import.meta.client) return null
      try {
        return window.localStorage.getItem(key)
      } catch {
        return null
      }
    },

    storageSet(key, value) {
      if (!import.meta.client) return
      try {
        window.localStorage.setItem(key, value)
      } catch {
        // Private windows and blocked storage: the preference just isn't remembered.
      }
    },

    conversationHasDraft(conversationId) {
      if (!conversationId) return false
      return DRAFT_MODES.some((mode) => (this.storageGet(this.draftKey(conversationId, mode)) || '').trim().length > 0)
    },

    syncConversationDraftIndicators() {
      if (!import.meta.client) return
      this.conversationDraftIds = this.conversations
        .map((item) => item.id)
        .filter((conversationId) => this.conversationHasDraft(conversationId))
    },

    setConversationDraftIndicator(conversationId, hasDraft) {
      if (!conversationId) return
      const ids = new Set(this.conversationDraftIds)
      if (hasDraft) ids.add(conversationId)
      else ids.delete(conversationId)
      this.conversationDraftIds = [...ids]
    },

    handleDraftStateChanged({ conversationId, hasDraft }) {
      this.setConversationDraftIndicator(conversationId, Boolean(hasDraft))
    },

    handleDraftStateWindowEvent(event) {
      const detail = event?.detail
      if (!detail || typeof detail.conversationId !== 'string') return
      this.setConversationDraftIndicator(detail.conversationId, Boolean(detail.hasDraft))
    },

    async ensureContactsLoaded(
      contactIds,
      { generation = this.contextGeneration, projectId = this.activeProjectId, inboxId = this.activeInboxId } = {}
    ) {
      if (!this.isCurrentContext(generation, projectId, inboxId)) return
      // Retry ids never fetched, or whose last fetch failed. A resolved-but-null
      // contact stays cached as null so it is not re-requested on every render.
      const uniqueIds = [...new Set(contactIds)].filter((id) => {
        if (!id) return false
        const cached = this.contactCache[id]
        return cached === undefined || cached === 'error'
      })
      if (uniqueIds.length === 0) return

      for (const id of uniqueIds) {
        if (!this.isCurrentContext(generation, projectId, inboxId)) return
        this.contactCache[id] = 'loading'
      }

      await Promise.all(
        uniqueIds.map(async (id) => {
          try {
            const response = await $fetch(`/api/support/contacts/${id}`)
            if (!this.isCurrentContext(generation, projectId, inboxId)) return
            this.contactCache[id] = response?.data?.contact || null
          } catch (error) {
            if (!this.isCurrentContext(generation, projectId, inboxId)) return
            if (this.isForbiddenError(error)) {
              await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
              return
            }
            // Sentinel rather than `delete` - a dynamic delete is a lint error,
            // and this keeps the id retryable on the next enrich pass.
            this.contactCache[id] = 'error'
          }
        })
      )
    },

    async closeInboxSheetAfter(pending) {
      this.showInboxSheet = false
      await pending
    },

    unselectConversation() {
      if (this.unsubscribeConversationChannel) {
        this.unsubscribeConversationChannel()
        this.unsubscribeConversationChannel = null
      }
      this.selectedConversationId = null
      this.conversationDetail = null
      this.conversationContact = null
      this.messages = []
      this.messagesError = null
      this.detailError = null
      this.conversationTags = []
      this.resetContactPanel()
    },

    async selectConversation(conversationId) {
      if (!conversationId || conversationId === this.selectedConversationId) return
      const generation = this.contextGeneration
      const projectId = this.activeProjectId
      const inboxId = this.activeInboxId
      if (!this.isCurrentContext(generation, projectId, inboxId)) return

      if (this.unsubscribeConversationChannel) {
        this.unsubscribeConversationChannel()
        this.unsubscribeConversationChannel = null
      }

      this.selectedConversationId = conversationId
      this.resetContactPanel()

      if (import.meta.client) {
        this.$router.replace({ query: { ...this.$route.query, conversationId } }).catch(() => {})
      }

      if (this.combined) {
        // The list row names the conversation's inbox and project; a deep link learns them from the detail below.
        const row = this.conversations.find((item) => item.id === conversationId)
        if (row) void this.loadFocus({ projectId: row.projectId, inboxId: row.inboxId }, { generation })
      }

      this.subscribeConversation(conversationId)

      await this.updateConversationReadState(false, { generation, projectId, inboxId, conversationId })
      await Promise.all([
        this.loadConversationDetail({ generation, projectId, inboxId, conversationId }),
        this.loadMessages({ generation, projectId, inboxId, conversationId }),
        this.loadConversationTags({ generation, projectId, inboxId, conversationId }),
        this.loadConversations(true, { generation, projectId, inboxId }),
      ])
    },

    async updateConversationReadState(isUnread, context) {
      const { generation, projectId, inboxId, conversationId } = context
      if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return

      try {
        await $fetch(`/api/support/conversations/${conversationId}/read-state`, {
          method: 'PUT',
          body: { isUnread },
        })
      } catch (error) {
        if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
        if (this.isForbiddenError(error)) {
          await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
          return
        }
        alert(error?.data?.error?.message || 'Failed to update read state')
      }
    },

    async markConversationUnread() {
      const context = {
        generation: this.contextGeneration,
        projectId: this.activeProjectId,
        inboxId: this.activeInboxId,
        conversationId: this.selectedConversationId,
      }
      if (!this.isCurrentConversation(context.generation, context.projectId, context.inboxId, context.conversationId))
        return

      this.isUpdatingConversation = true
      try {
        await this.updateConversationReadState(true, context)
        if (!this.isCurrentConversation(context.generation, context.projectId, context.inboxId, context.conversationId))
          return
        await Promise.all([this.loadConversationDetail(context), this.loadConversations(true, context)])
      } finally {
        if (this.isCurrentConversation(context.generation, context.projectId, context.inboxId, context.conversationId))
          this.isUpdatingConversation = false
      }
    },

    async loadConversationDetail({
      generation = this.contextGeneration,
      projectId = this.activeProjectId,
      inboxId = this.activeInboxId,
      conversationId = this.selectedConversationId,
    } = {}) {
      if (
        !conversationId ||
        !this.isCurrentContext(generation, projectId, inboxId) ||
        conversationId !== this.selectedConversationId
      )
        return

      // Refreshing the open conversation (after a reply, Undo or a realtime event) keeps it on screen: the skeleton
      // would unmount the composer and drop its attachments and uploads.
      const refresh = this.conversationDetail?.id === conversationId && !this.detailError
      if (!refresh) this.isLoadingDetail = true
      this.detailError = null

      try {
        const response = await $fetch(`/api/support/conversations/${conversationId}`)
        if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
        this.conversationDetail = response?.data?.conversation || null
        this.conversationContact = response?.data?.contact || null
        if (this.combined && this.conversationDetail) {
          const { projectId: detailProjectId, inboxId: detailInboxId } = this.conversationDetail
          void this.loadFocus({ projectId: detailProjectId, inboxId: detailInboxId }, { generation })
        }

        if (this.conversationContact?.id) {
          // The contact sidebar is secondary; a slow history request must not
          // keep the conversation and composer behind the detail skeleton.
          void this.loadContactPanel({ generation, projectId, inboxId, conversationId }).catch(() => {
            if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
            this.contactPanelError = 'Failed to load contact details. Please try again.'
            this.contactPanelLoading = false
          })
        }
      } catch (error) {
        if (this.isForbiddenError(error)) {
          if (this.isCurrentConversation(generation, projectId, inboxId, conversationId))
            await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
          return
        }
        if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
        // A failed refresh keeps what is shown; the next refresh or event tries again.
        if (!refresh) this.detailError = 'Failed to load this conversation. Please try again.'
      } finally {
        if (this.isCurrentConversation(generation, projectId, inboxId, conversationId)) this.isLoadingDetail = false
      }
    },

    async loadMessages({
      generation = this.contextGeneration,
      projectId = this.activeProjectId,
      inboxId = this.activeInboxId,
      conversationId = this.selectedConversationId,
    } = {}) {
      if (
        !conversationId ||
        !this.isCurrentContext(generation, projectId, inboxId) ||
        conversationId !== this.selectedConversationId
      )
        return

      this.isLoadingMessages = true
      this.messagesError = null

      try {
        const response = await $fetch(`/api/support/conversations/${conversationId}/messages`)
        if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
        const items = response?.data?.messages || []
        this.messages = [...items].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
        this.scrollMessagesToBottom()
      } catch (error) {
        if (this.isForbiddenError(error)) {
          if (this.isCurrentConversation(generation, projectId, inboxId, conversationId))
            await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
          return
        }
        if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
        this.messagesError = 'Could not load messages. Please try again.'
        this.messages = []
      } finally {
        if (this.isCurrentConversation(generation, projectId, inboxId, conversationId)) this.isLoadingMessages = false
      }
    },

    scrollMessagesToBottom() {
      if (!import.meta.client) return
      this.$nextTick(() => {
        const el = this.$el?.querySelector?.('[data-testid="support-conversation-thread-scroll"]')
        if (el) el.scrollTop = el.scrollHeight
      })
    },

    async patchConversation(patch) {
      if (!this.selectedConversationId || this.isUpdatingConversation) return
      const generation = this.contextGeneration
      const projectId = this.activeProjectId
      const inboxId = this.activeInboxId
      const conversationId = this.selectedConversationId
      if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return

      const before = this.conversationDetail
      const nextId = this.neighbourConversationId(conversationId)
      this.isUpdatingConversation = true
      try {
        const response = await $fetch(`/api/support/conversations/${conversationId}`, {
          method: 'PATCH',
          body: patch,
        })
        const updated = response?.data?.conversation || null
        if (this.isCurrentConversation(generation, projectId, inboxId, conversationId) && updated) {
          this.conversationDetail = updated
        }
        // Resolving, archiving or moving a conversation to a folder takes it out
        // of the current view: move on to the next one (or back to the list on a
        // single pane) rather than leave open a thread the list no longer shows.
        if (this.leavesView(updated || { ...before, ...patch })) {
          if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
          // The `finally` below only resets this while the conversation is still selected.
          this.isUpdatingConversation = false
          this.offerUndo(before, patch, response?.data?.previous)
          await this.advanceFrom(conversationId, nextId, { generation, projectId, inboxId })
          return
        }
        // The PATCH writes an `activity` message server-side describing the
        // change - reload the thread and list so it appears without waiting
        // on the realtime round-trip for the agent's own action.
        if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
        await Promise.all([
          this.loadMessages({ generation, projectId, inboxId, conversationId }),
          this.loadConversations(true, { generation, projectId, inboxId }),
        ])
      } catch (err) {
        if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
        if (this.isForbiddenError(err)) {
          await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
          return
        }
        toast.error(apiErrorMessage(err, 'Failed to update this conversation'))
        // 409: it changed underneath (a snooze that already ended); show it as it is now.
        if (apiErrorStatus(err) === 409) {
          await Promise.all([
            this.loadConversationDetail({ generation, projectId, inboxId, conversationId }),
            this.loadMessages({ generation, projectId, inboxId, conversationId }),
            this.loadConversations(true, { generation, projectId, inboxId }),
          ])
        }
      } finally {
        if (this.isCurrentConversation(generation, projectId, inboxId, conversationId))
          this.isUpdatingConversation = false
      }
    },

    /** True when the current view no longer lists a conversation in this state. */
    leavesView(state) {
      if (!state) return false
      const view = this.activeView
      if (view === 'trash') return !state.deletedAt
      if (state.deletedAt) return true
      if (view === 'spam') return !state.spamAt
      if (state.spamAt) return true
      if (view === 'all') return false
      if (WORKING_VIEWS.includes(view)) return !['open', 'pending'].includes(state.status)
      const viewStatus = { snoozed: 'snoozed', resolved: 'resolved', archived: 'closed' }[view]
      return Boolean(viewStatus) && state.status !== viewStatus
    },

    /** The conversation the list would show next after this one leaves it. */
    neighbourConversationId(conversationId) {
      const ids = this.conversations.map((conversation) => conversation.id)
      const index = ids.indexOf(conversationId)
      if (index === -1) return null
      return ids[index + 1] || ids[index - 1] || null
    },

    /** Below @2xl the list and thread share one pane: after an action, go back to the list. */
    isSinglePane() {
      return this.forceSinglePane || (this.pageWidth !== null && this.pageWidth < 672)
    },

    async advanceFrom(conversationId, nextId, { generation, projectId, inboxId }) {
      if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
      this.unselectConversation()
      if (nextId && !this.isSinglePane()) {
        await this.selectConversation(nextId)
        return
      }
      if (import.meta.client) {
        this.$router.replace({ query: { ...this.$route.query, conversationId: undefined } }).catch(() => {})
      }
      await this.loadConversations(true, { generation, projectId, inboxId })
    },

    /**
     * Toast for an action that moved a conversation out of the view, with a one-click undo. `previous` is the status
     * the server says this change replaced; the one on screen (`before`) may have been out of date (#241).
     */
    offerUndo(before, patch, previous = null) {
      if (!before?.id) return
      const label = before.behaviour === 'mail' ? 'Mail' : `#${before.displayId}`
      let message = ''
      let undo = {}
      if ('deleted' in patch) {
        message = patch.deleted ? `Moved ${label} to Trash` : `Restored ${label}`
        undo.deleted = !patch.deleted
      } else if ('spam' in patch) {
        message = patch.spam ? `Marked ${label} as spam` : `Moved ${label} out of Spam`
        undo.spam = !patch.spam
      } else if (patch.status) {
        const verbs = {
          resolved: 'Resolved',
          closed: 'Archived',
          snoozed: 'Snoozed',
          open: 'Reopened',
          pending: 'Updated',
        }
        message =
          before.behaviour === 'mail' && patch.status === 'resolved'
            ? 'Marked done'
            : `${verbs[patch.status] || 'Updated'} ${label}`
        undo = undoStatusPatch(previous || before)
      } else {
        return
      }
      toast(message, {
        action: { label: 'Undo', onClick: () => void this.patchConversationById(before.id, undo) },
      })
    },

    /**
     * A reply just sent is held for a few seconds (#38): offer to take it back. Undo removes it, puts back what it
     * changed (a resolve sent with it too) and returns its text to the composer as a draft.
     */
    handleReplyHeldEvent(event) {
      const { conversationId, messageId, undoDeadline, macro = null } = event?.detail || {}
      if (!conversationId || !messageId) return
      this.offerUndoSend({ undoDeadline, undo: () => this.undoSend(conversationId, messageId, macro) })
    },

    /**
     * Offer Undo until a fixed time: the server's hold counted from when the reply was sent (before its response came
     * back, so never later than the server's), less a margin. Sonner pauses a toast on hover and in a hidden tab, so
     * the expiry is enforced here: a timer and a tab resume dismiss it, and a late click does nothing.
     */
    offerUndoSend({ message = 'Reply sent', undoDeadline, undo }) {
      const expiresAt = (Number.isFinite(undoDeadline) ? undoDeadline : Date.now() + UNDO_SEND_MS) - UNDO_SEND_MARGIN_MS
      const remaining = expiresAt - Date.now()
      if (remaining <= 0) return
      const offer = { expiresAt, toastId: null, timer: null }
      const expire = () => {
        clearTimeout(offer.timer)
        if (offer.toastId !== null) toast.dismiss(offer.toastId)
        this.undoOffers = this.undoOffers.filter((entry) => entry !== offer)
      }
      offer.toastId = toast(message, {
        duration: remaining,
        action: {
          label: 'Undo',
          onClick: () => {
            const late = Date.now() >= offer.expiresAt
            expire()
            if (late) toast.error('Too late: the reply was already sent.')
            else void undo()
          },
        },
      })
      offer.timer = setTimeout(expire, remaining)
      offer.expire = expire
      this.undoOffers = [...this.undoOffers, offer]
    },

    /** Back in a tab that was hidden: timers may have run late, so close every Undo offer whose time is up. */
    handleUndoVisibility() {
      if (document.visibilityState !== 'visible') return
      for (const offer of this.undoOffers) if (Date.now() >= offer.expiresAt) offer.expire()
    },

    async undoSend(conversationId, messageId, macro = null) {
      try {
        const response = await $fetch(
          `/api/support/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/undo`,
          { method: 'POST' }
        )
        const text = response?.data?.body || ''
        // Back in the composer showing that conversation, or stored as its reply draft for the next one to open with.
        if (!this.$refs.composer?.restoreUndoneReply?.(conversationId, text, macro))
          storeUndoneReplyDraft(conversationId, text, macro)
        this.setConversationDraftIndicator(conversationId, true)
        toast('Reply not sent. It is back in the editor.')
      } catch (error) {
        toast.error(
          error?.data?.error?.code === 'ALREADY_SENT'
            ? 'Too late: the reply was already sent.'
            : error?.data?.error?.message || 'Could not undo the reply'
        )
        return
      }
      await this.reloadAfterUndo([conversationId])
    },

    /** The list, and the open conversation when it is one of these, as they are after replies were taken back. */
    async reloadAfterUndo(conversationIds) {
      const generation = this.contextGeneration
      const projectId = this.activeProjectId
      const inboxId = this.activeInboxId
      const conversationId = this.selectedConversationId
      await Promise.all([
        this.loadConversations(true, { generation, projectId, inboxId }),
        ...(conversationIds.includes(conversationId)
          ? [
              this.loadConversationDetail({ generation, projectId, inboxId, conversationId }),
              this.loadMessages({ generation, projectId, inboxId, conversationId }),
            ]
          : []),
      ])
    },

    /**
     * PATCH a conversation that may not be the selected one (quick actions, undo). Returns the server's answer
     * (`{ conversation, changed, previous }`), or null when the change failed.
     */
    async patchConversationById(conversationId, patch) {
      const generation = this.contextGeneration
      const projectId = this.activeProjectId
      const inboxId = this.activeInboxId
      let result = null
      try {
        const response = await $fetch(`/api/support/conversations/${conversationId}`, { method: 'PATCH', body: patch })
        result = response?.data || {}
      } catch (err) {
        if (!this.isCurrentContext(generation, projectId, inboxId)) return null
        if (this.isForbiddenError(err)) {
          await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
          return null
        }
        toast.error(apiErrorMessage(err, 'Failed to update this conversation'))
        return null
      }
      if (!this.isCurrentContext(generation, projectId, inboxId)) return result
      const reloads = [this.loadConversations(true, { generation, projectId, inboxId })]
      if (this.selectedConversationId === conversationId) {
        reloads.push(
          this.loadConversationDetail({ generation, projectId, inboxId, conversationId }),
          this.loadMessages({ generation, projectId, inboxId, conversationId })
        )
      }
      await Promise.all(reloads)
      return result
    },

    /** Hover and swipe actions on list rows. */
    async handleQuickAction({ id, action }) {
      if (!id) return
      if (id === this.selectedConversationId) {
        if (action === 'claim') await this.claimConversation()
        else if (action === 'resolve') await this.patchConversation({ status: 'resolved' })
        return
      }
      const before = this.conversations.find((conversation) => conversation.id === id)
      if (action === 'resolve') {
        const result = await this.patchConversationById(id, { status: 'resolved' })
        if (result) this.offerUndo(before, { status: 'resolved' }, result.previous)
        return
      }
      if (action === 'claim') {
        const generation = this.contextGeneration
        const projectId = this.activeProjectId
        const inboxId = this.activeInboxId
        try {
          const response = await $fetch(`/api/support/conversations/${id}/claim`, { method: 'POST' })
          if (response?.data?.claimed === false) toast('Another agent claimed this conversation first.')
        } catch (err) {
          if (this.isCurrentContext(generation, projectId, inboxId)) {
            toast.error(err?.data?.error?.message || 'Failed to claim this conversation')
          }
          return
        }
        if (this.isCurrentContext(generation, projectId, inboxId)) {
          await this.loadConversations(true, { generation, projectId, inboxId })
        }
      }
    },

    closeConversation() {
      this.unselectConversation()
      if (import.meta.client) {
        this.$router.replace({ query: { ...this.$route.query, conversationId: undefined } }).catch(() => {})
      }
    },

    toggleDetails() {
      this.setDetailsOpen(!this.showDetails)
    },

    setDetailsOpen(open) {
      this.showDetails = open
      // Remember the choice where the panel sits inline; as a slide-over it always starts closed.
      if (this.detailsInline) this.storageSet(DETAILS_OPEN_STORAGE_KEY, open ? '1' : '0')
    },

    openFeedbackBridgeDialog() {
      if (!this.selectedConversationId || this.conversationDetail?.linkedFeedbackId) return
      this.showFeedbackBridgeDialog = true
    },

    async convertConversationToFeedback(payload) {
      if (!this.selectedConversationId || this.isCreatingFeedback) return

      const generation = this.contextGeneration
      const projectId = this.activeProjectId
      const inboxId = this.activeInboxId
      const conversationId = this.selectedConversationId
      if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return

      this.isCreatingFeedback = true
      try {
        const response = await $fetch(`/api/support/conversations/${conversationId}/feedback`, {
          method: 'POST',
          body: payload,
        })
        if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return

        if (response?.data?.conversation) this.conversationDetail = response.data.conversation
        this.showFeedbackBridgeDialog = false
        await Promise.all([
          this.loadConversationDetail({ generation, projectId, inboxId, conversationId }),
          this.loadMessages({ generation, projectId, inboxId, conversationId }),
          this.loadConversations(true, { generation, projectId, inboxId }),
        ])
      } catch (error) {
        if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
        if (this.isForbiddenError(error)) {
          await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
          return
        }
        alert(error?.data?.error?.message || 'Failed to create feedback from this conversation')
      } finally {
        if (this.isCurrentConversation(generation, projectId, inboxId, conversationId)) this.isCreatingFeedback = false
      }
    },

    async linkExistingFeedback(feedbackId) {
      if (!this.selectedConversationId || this.isCreatingFeedback || !feedbackId) return

      const generation = this.contextGeneration
      const projectId = this.activeProjectId
      const inboxId = this.activeInboxId
      const conversationId = this.selectedConversationId
      if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return

      this.isCreatingFeedback = true
      try {
        const response = await $fetch(`/api/support/conversations/${conversationId}/feedback`, {
          method: 'PUT',
          body: { feedbackId },
        })
        if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return

        if (response?.data?.conversation) this.conversationDetail = response.data.conversation
        this.showFeedbackBridgeDialog = false
        await Promise.all([
          this.loadConversationDetail({ generation, projectId, inboxId, conversationId }),
          this.loadMessages({ generation, projectId, inboxId, conversationId }),
          this.loadConversations(true, { generation, projectId, inboxId }),
        ])
      } catch (error) {
        if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
        if (this.isForbiddenError(error)) {
          await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
          return
        }
        alert(error?.data?.error?.message || 'Failed to link this feedback')
      } finally {
        if (this.isCurrentConversation(generation, projectId, inboxId, conversationId)) this.isCreatingFeedback = false
      }
    },

    async claimConversation() {
      if (!this.selectedConversationId || this.isUpdatingConversation) return
      const generation = this.contextGeneration
      const projectId = this.activeProjectId
      const inboxId = this.activeInboxId
      const conversationId = this.selectedConversationId
      if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return

      this.isUpdatingConversation = true
      try {
        const response = await $fetch(`/api/support/conversations/${conversationId}/claim`, { method: 'POST' })
        if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
        if (response?.data?.conversation) this.conversationDetail = response.data.conversation
        if (response?.data?.claimed === false) alert('This conversation was claimed by another agent.')

        await Promise.all([
          this.loadMessages({ generation, projectId, inboxId, conversationId }),
          this.loadConversations(true, { generation, projectId, inboxId }),
        ])
      } catch (err) {
        if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
        if (this.isForbiddenError(err)) {
          await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
          return
        }
        alert(err?.data?.error?.message || 'Failed to claim this conversation')
      } finally {
        if (this.isCurrentConversation(generation, projectId, inboxId, conversationId))
          this.isUpdatingConversation = false
      }
    },

    async handleMessagePosted({
      resolved = false,
      macroStatus = null,
      previous = null,
      behaviour = null,
      heldMessageId = null,
    } = {}) {
      const generation = this.contextGeneration
      const projectId = this.activeProjectId
      const inboxId = this.activeInboxId
      const conversationId = this.selectedConversationId
      if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return

      const before = this.conversationDetail
      if (behaviour) {
        toast(behaviour === 'helpdesk' ? `Sent · now support case #${before?.displayId}` : 'Sent · now plain mail')
      }
      const status = resolved ? 'resolved' : macroStatus
      if (status && this.leavesView({ ...before, status })) {
        const nextId = this.neighbourConversationId(conversationId)
        // This reply is held: its Undo (#38) takes back the reply and the resolve together.
        if (resolved && !heldMessageId) {
          this.offerUndo({ ...before, behaviour: behaviour || before?.behaviour }, { status: 'resolved' }, previous)
        }
        await this.advanceFrom(conversationId, nextId, { generation, projectId, inboxId })
        return
      }

      // An outgoing reply may have auto-claimed the conversation in the same
      // transaction as the message. Refresh all three views immediately so
      // the owner shown in the header/list does not lag behind the thread.
      await Promise.all([
        this.loadConversationDetail({ generation, projectId, inboxId, conversationId }),
        this.loadMessages({ generation, projectId, inboxId, conversationId }),
        this.loadConversations(true, { generation, projectId, inboxId }),
      ])
    },

    resetContactPanel() {
      this.invalidateTimelineRequests()
      this.contactPanelContact = null
      this.contactPanelCompany = null
      this.contactPanelError = null
      this.timelineLinked = []
      this.timelineProbableFeedback = []
      this.timelineLinkedLoading = false
      this.timelineProbableLoading = false
      this.timelineLinkedMoreLoading = false
      this.timelineProbableMoreLoading = false
      this.timelineLinkedHasMore = false
      this.timelineProbableHasMore = false
      this.timelineLinkedCursor = null
      this.timelineProbableCursor = null
      this.timelineLinkedError = null
      this.timelineProbableError = null
      this.timelineLinkedMoreError = null
      this.timelineProbableMoreError = null
      this.previousConversations = []
    },

    invalidateTimelineRequests() {
      this.timelineGeneration += 1
      this.timelineLinkedGeneration += 1
      this.timelineProbableGeneration += 1
    },

    isCurrentTimeline(generation, sectionGeneration, linked, context) {
      return (
        this.isCurrentConversation(context.generation, context.projectId, context.inboxId, context.conversationId) &&
        generation === this.timelineGeneration &&
        sectionGeneration === (linked ? this.timelineLinkedGeneration : this.timelineProbableGeneration)
      )
    },

    async loadContactPanel({
      generation = this.contextGeneration,
      projectId = this.activeProjectId,
      inboxId = this.activeInboxId,
      conversationId = this.selectedConversationId,
    } = {}) {
      const contactId = this.conversationContact?.id
      if (
        !contactId ||
        !this.isCurrentContext(generation, projectId, inboxId) ||
        conversationId !== this.selectedConversationId
      )
        return

      this.contactPanelLoading = true
      this.contactPanelError = null

      try {
        const response = await $fetch(`/api/support/contacts/${contactId}`)
        if (!this.isCurrentContext(generation, projectId, inboxId) || conversationId !== this.selectedConversationId)
          return
        this.contactPanelContact = response?.data?.contact || null
        this.contactPanelCompany = response?.data?.company || null
      } catch (error) {
        if (this.isForbiddenError(error)) {
          if (this.isCurrentConversation(generation, projectId, inboxId, conversationId))
            await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
          return
        }
        if (this.isCurrentConversation(generation, projectId, inboxId, conversationId)) {
          this.contactPanelError = 'Failed to load contact details. Please try again.'
          this.contactPanelLoading = false
        }
        return
      }
      if (this.isCurrentConversation(generation, projectId, inboxId, conversationId)) this.contactPanelLoading = false

      await Promise.all([
        this.loadTimeline(contactId, { generation, projectId, inboxId, conversationId }),
        this.loadPreviousConversations(contactId, { generation, projectId, inboxId, conversationId }),
      ])
    },

    async loadTimeline(
      contactId,
      {
        generation = this.contextGeneration,
        projectId = this.activeProjectId,
        inboxId = this.activeInboxId,
        conversationId = this.selectedConversationId,
      } = {}
    ) {
      if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
      const timelineGeneration = ++this.timelineGeneration
      this.timelineLinkedCursor = null
      this.timelineProbableCursor = null
      await Promise.all([
        this.loadTimelineSection('linked', true, {
          contactId,
          generation,
          projectId,
          inboxId,
          conversationId,
          timelineGeneration,
        }),
        this.loadTimelineSection('probable', true, {
          contactId,
          generation,
          projectId,
          inboxId,
          conversationId,
          timelineGeneration,
        }),
      ])
    },

    async loadTimelineSection(
      section,
      reset,
      {
        contactId = this.contactPanelContact?.id,
        generation = this.contextGeneration,
        projectId = this.activeProjectId,
        inboxId = this.activeInboxId,
        conversationId = this.selectedConversationId,
        timelineGeneration,
      } = {}
    ) {
      if (!contactId || !this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
      const linked = section === 'linked'
      const requestGeneration = timelineGeneration ?? this.timelineGeneration
      const requestSectionGeneration = linked ? ++this.timelineLinkedGeneration : ++this.timelineProbableGeneration
      const context = { generation, projectId, inboxId, conversationId }
      const loadingKey = linked ? 'timelineLinkedLoading' : 'timelineProbableLoading'
      const moreLoadingKey = linked ? 'timelineLinkedMoreLoading' : 'timelineProbableMoreLoading'
      const errorKey = linked ? 'timelineLinkedError' : 'timelineProbableError'
      const moreErrorKey = linked ? 'timelineLinkedMoreError' : 'timelineProbableMoreError'
      const cursorKey = linked ? 'timelineLinkedCursor' : 'timelineProbableCursor'
      const hasMoreKey = linked ? 'timelineLinkedHasMore' : 'timelineProbableHasMore'
      if (reset) {
        this[loadingKey] = true
        this[errorKey] = null
        this[moreErrorKey] = null
        this[cursorKey] = null
        this[hasMoreKey] = false
      } else {
        this[moreLoadingKey] = true
        this[moreErrorKey] = null
      }
      try {
        const response = await $fetch(`/api/support/contacts/${contactId}/timeline`, {
          params: {
            limit: 25,
            section: linked ? 'linked' : 'probable',
            [linked ? 'linkedCursor' : 'probableCursor']: reset ? undefined : this[cursorKey] || undefined,
          },
        })
        if (!this.isCurrentTimeline(requestGeneration, requestSectionGeneration, linked, context)) return
        const page = response?.data || {}
        if (linked) {
          this.timelineLinked = reset ? page.linked || [] : [...this.timelineLinked, ...(page.linked || [])]
          this.timelineLinkedHasMore = Boolean(page.linkedHasMore)
          this.timelineLinkedCursor = page.linkedNextCursor || null
        } else {
          this.timelineProbableFeedback = reset
            ? page.probableFeedback || []
            : [...this.timelineProbableFeedback, ...(page.probableFeedback || [])]
          this.timelineProbableHasMore = Boolean(page.probableHasMore)
          this.timelineProbableCursor = page.probableNextCursor || null
        }
      } catch (error) {
        if (
          this.isForbiddenError(error) &&
          this.isCurrentTimeline(requestGeneration, requestSectionGeneration, linked, context)
        ) {
          await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
        }
        if (this.isCurrentTimeline(requestGeneration, requestSectionGeneration, linked, context)) {
          this[reset ? errorKey : moreErrorKey] = linked
            ? reset
              ? 'Could not load linked feedback. Please try again.'
              : 'Could not load more linked feedback.'
            : reset
              ? 'Could not load possible matches. Please try again.'
              : 'Could not load more possible matches.'
        }
      } finally {
        if (this.isCurrentTimeline(requestGeneration, requestSectionGeneration, linked, context)) {
          this[reset ? loadingKey : moreLoadingKey] = false
        }
      }
    },

    async loadPreviousConversations(
      contactId,
      {
        generation = this.contextGeneration,
        projectId = this.activeProjectId,
        inboxId = this.activeInboxId,
        conversationId = this.selectedConversationId,
      } = {}
    ) {
      if (!inboxId || !this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
      this.previousConversationsLoading = true
      try {
        const response = await $fetch('/api/support/conversations', {
          params: { inboxId: this.combined ? this.conversationDetail?.inboxId : inboxId, contactId, limit: 5 },
        })
        if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
        this.previousConversations = (response?.data?.conversations || []).filter((c) => c.id !== conversationId)
      } catch (error) {
        if (this.isForbiddenError(error) && this.isCurrentConversation(generation, projectId, inboxId, conversationId))
          await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
        if (this.isCurrentConversation(generation, projectId, inboxId, conversationId)) this.previousConversations = []
      } finally {
        if (this.isCurrentConversation(generation, projectId, inboxId, conversationId))
          this.previousConversationsLoading = false
      }
    },

    async linkFeedback(feedbackId) {
      const contactId = this.contactPanelContact?.id
      if (!contactId) return
      const generation = this.contextGeneration
      const projectId = this.activeProjectId
      const inboxId = this.activeInboxId
      const conversationId = this.selectedConversationId
      if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return

      this.linkingFeedbackId = feedbackId
      try {
        await $fetch(`/api/support/contacts/${contactId}/links`, {
          method: 'POST',
          body: { entityType: 'feedback', entityId: feedbackId },
        })
        if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
        await this.loadTimeline(contactId, { generation, projectId, inboxId, conversationId })
      } catch (error) {
        if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return
        if (this.isForbiddenError(error)) {
          await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
          return
        }
        // Leave the possible-match row visible so the agent can retry.
      } finally {
        if (this.isCurrentConversation(generation, projectId, inboxId, conversationId)) this.linkingFeedbackId = null
      }
    },

    async unlinkFeedback(linkId) {
      const contactId = this.contactPanelContact?.id
      if (!contactId) return
      const generation = this.contextGeneration
      const projectId = this.activeProjectId
      const inboxId = this.activeInboxId
      const conversationId = this.selectedConversationId
      if (!this.isCurrentConversation(generation, projectId, inboxId, conversationId)) return

      try {
        await $fetch(`/api/support/contacts/${contactId}/links/${linkId}`, { method: 'DELETE' })
        if (this.isCurrentConversation(generation, projectId, inboxId, conversationId)) {
          await this.loadTimeline(contactId, { generation, projectId, inboxId, conversationId })
        }
      } catch (error) {
        if (
          this.isForbiddenError(error) &&
          this.isCurrentConversation(generation, projectId, inboxId, conversationId)
        ) {
          await this.recoverFromForbiddenInbox({ generation, projectId, inboxId })
        }
      }
    },

    /** A bulk change sends one event per conversation: reload the list once for a burst of them. */
    reloadConversationsSoon() {
      if (this.reloadTimer) return
      this.reloadTimer = setTimeout(() => {
        this.reloadTimer = null
        // The bulk change reloads the list itself when it is done.
        if (!this.bulkBusy) void this.loadConversations(true)
      }, 200)
    },

    subscribeInbox() {
      if (!import.meta.client || !this.activeInboxId) return
      this.unsubscribeInboxChannel = this.$realtime.subscribe(`inbox:${this.activeInboxId}`, {
        onEvent: () => this.reloadConversationsSoon(),
        // Not retried automatically (see lib/realtime-client.ts) - the list
        // pane still works via the direct fetch above, it just won't live-update.
        onSubscribeError: (reason) => {
          console.warn(`Could not subscribe to inbox updates: ${reason}`)
        },
      })
    },

    /** All projects: listen on every inbox the list covers, again whenever that set changes. */
    subscribeCombinedInboxes() {
      if (!import.meta.client) return
      const ids = this.combinedInboxes.map((inbox) => inbox.id).sort()
      const key = ids.join(',')
      if (this.unsubscribeInboxChannel && key === this.subscribedInboxKey) return
      if (this.unsubscribeInboxChannel) this.unsubscribeInboxChannel()
      const unsubscribers = ids.map((id) =>
        this.$realtime.subscribe(`inbox:${id}`, {
          onEvent: () => this.reloadConversationsSoon(),
          onSubscribeError: (reason) => {
            console.warn(`Could not subscribe to inbox updates: ${reason}`)
          },
        })
      )
      this.subscribedInboxKey = key
      this.unsubscribeInboxChannel = () => unsubscribers.forEach((unsubscribe) => unsubscribe())
    },

    subscribeConversation(conversationId) {
      if (!import.meta.client || !conversationId) return
      this.unsubscribeConversationChannel = this.$realtime.subscribe(`conversation:${conversationId}`, {
        onEvent: () => {
          this.loadConversationDetail()
          this.loadMessages()
        },
        onSubscribeError: (reason) => {
          console.warn(`Could not subscribe to conversation updates: ${reason}`)
        },
      })
    },

    handleRealtimeReconnect() {
      // Envelopes carry only ids, and events published during a reconnect gap
      // are lost - refetch through the normal authorized endpoints rather
      // than trusting anything about what might have been missed.
      if (this.activeInboxId) this.loadConversations(true)
      if (this.selectedConversationId) {
        this.loadConversationDetail()
        this.loadMessages()
      }
    },
  },
}
</script>
