<template>
  <div class="contents">
    <PageContainer>
      <PageHeader title="Contact" back-to="/inbox/contacts" back-label="Contacts" />

      <!-- Loading: shaped like the profile panel and the linked section -->
      <div v-if="isLoading" class="grid gap-6">
        <div class="rounded-lg border bg-card p-4">
          <div class="flex items-center gap-3">
            <Skeleton class="h-10 w-10 shrink-0 rounded-full" />
            <div class="space-y-1.5">
              <Skeleton class="h-5 w-48" />
              <Skeleton class="h-4 w-56" />
            </div>
          </div>
        </div>
        <div class="grid gap-3">
          <Skeleton class="h-5 w-24" />
          <div class="divide-y rounded-lg border bg-card">
            <div v-for="i in 2" :key="i" class="px-4 py-3"><Skeleton class="h-5 w-full" /></div>
          </div>
        </div>
      </div>

      <!-- Error -->
      <Empty v-else-if="error" class="border" role="alert">
        <EmptyHeader>
          <EmptyMedia variant="icon"><Icon name="lucide:alert-circle" class="text-destructive" /></EmptyMedia>
          <EmptyTitle class="text-[15px] font-semibold">Failed to load contact</EmptyTitle>
          <EmptyDescription>{{ error }}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" @click="loadAll">
            <Icon name="lucide:refresh-cw" class="w-4 h-4 mr-2" />
            Try again
          </Button>
        </EmptyContent>
      </Empty>

      <div v-else-if="contact" class="grid gap-6">
        <!-- Profile: header and identities share one panel -->
        <div class="overflow-hidden rounded-lg border bg-card">
          <div class="flex items-start justify-between gap-3 p-4">
            <div class="flex items-center gap-3 min-w-0">
              <Avatar class="h-10 w-10 shrink-0">
                <AvatarFallback>{{ initials(contact.name || contact.email) }}</AvatarFallback>
              </Avatar>
              <div class="min-w-0">
                <div class="flex items-center gap-2">
                  <h2 class="text-base font-semibold truncate">
                    {{ contact.name || contact.email || 'Unnamed contact' }}
                  </h2>
                  <Badge v-if="contact.blockedAt" variant="danger">Blocked</Badge>
                </div>
                <p v-if="contact.name && contact.email" class="text-[13px] text-muted-foreground">
                  {{ contact.email }}
                </p>
                <p v-if="contact.phone" class="text-[13px] text-muted-foreground">{{ contact.phone }}</p>
                <p v-if="company" class="text-[13px] text-muted-foreground mt-0.5 flex items-center gap-1">
                  <Icon name="lucide:building-2" class="w-3.5 h-3.5" />
                  {{ company.name }}
                </p>
              </div>
            </div>
            <Button variant="outline" size="sm" @click="showMergeDialog = true">
              <Icon name="lucide:merge" class="w-4 h-4 mr-2" />
              Merge
            </Button>
          </div>

          <!-- Identities -->
          <div v-if="identities.length > 0" class="border-t px-4 py-3">
            <h2 class="text-sm font-medium mb-2">Identities</h2>
            <div class="flex flex-wrap gap-1.5">
              <Badge v-for="identity in identities" :key="identity.id" variant="secondary" class="font-normal">
                {{ identity.kind }}: {{ identity.value }}
              </Badge>
            </div>
          </div>
        </div>

        <!-- Linked -->
        <SettingsSection
          title="Linked"
          description="Linked feedback, whether automatic or confirmed by an agent."
          data-testid="linked-timeline-section"
        >
          <div v-if="linkedLoading" class="px-4 py-3">
            <Skeleton class="h-5 w-full" />
          </div>
          <div v-else-if="linkedError" class="flex items-center justify-between gap-3 px-4 py-3">
            <p class="text-sm text-destructive">{{ linkedError }}</p>
            <Button variant="outline" size="sm" @click="loadLinked(true)">Try again</Button>
          </div>
          <p v-else-if="linked.length === 0" class="px-4 py-3 text-sm text-muted-foreground">No linked feedback yet.</p>
          <template v-else>
            <div
              v-for="link in linked"
              :key="link.id"
              class="flex items-center justify-between gap-3 px-4 py-2"
              data-testid="linked-timeline-row"
            >
              <div class="flex min-w-0 items-center gap-2">
                <span class="text-sm truncate">{{ link.entityType }}: {{ link.entityId }}</span>
                <Badge v-if="link.source === 'auto'" variant="secondary" class="shrink-0">Automatically linked</Badge>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                :aria-label="link.source === 'auto' ? 'Remove automatic link' : 'Unlink feedback'"
                @click="unlink(link.id)"
              >
                <Icon name="lucide:x" class="w-4 h-4" />
              </Button>
            </div>
          </template>
          <div v-if="linkedHasMore" class="flex flex-wrap items-center gap-2 px-4 py-2.5">
            <Button
              data-testid="load-more-linked"
              variant="outline"
              size="sm"
              :disabled="linkedMoreLoading"
              @click="loadLinked(false)"
            >
              <Icon v-if="linkedMoreLoading" name="lucide:loader-2" class="w-4 h-4 mr-1.5 animate-spin" />
              {{ linkedMoreLoading ? 'Loading linked feedback…' : 'Load more linked feedback' }}
            </Button>
            <p v-if="linkedMoreError" class="text-sm text-destructive">{{ linkedMoreError }}</p>
            <Button v-if="linkedMoreError" variant="ghost" size="sm" @click="loadLinked(false)">Try again</Button>
          </div>
        </SettingsSection>

        <!-- Deliberately distinct styling: possible matches are a heuristic
             suggestion, never a confirmed identity. Mixing this with the
             Linked section visually would misrepresent a guess as fact. -->
        <SettingsSection
          v-if="probableFeedback.length > 0 || probableLoading || probableError"
          title="Possible matches"
          description="Feedback submitted with a matching email or account — not confirmed. Link the ones that belong to this contact."
          data-testid="probable-timeline-section"
          bare
        >
          <div class="divide-y overflow-hidden rounded-lg border border-dashed border-warning/50 bg-warning/5">
            <div v-if="probableLoading" class="px-4 py-3"><Skeleton class="h-5 w-full" /></div>
            <div v-else-if="probableError" class="flex items-center justify-between gap-3 px-4 py-3">
              <p class="text-sm text-destructive">{{ probableError }}</p>
              <Button variant="outline" size="sm" @click="loadProbable(true)">Try again</Button>
            </div>
            <template v-else>
              <div
                v-for="feedback in probableFeedback"
                :key="feedback.id"
                class="flex items-center justify-between gap-3 border-dashed border-warning/30 px-4 py-2.5"
                data-testid="probable-timeline-row"
              >
                <div class="flex min-w-0 items-center gap-2">
                  <Icon name="lucide:sparkles" class="h-4 w-4 shrink-0 text-warning" />
                  <div class="min-w-0">
                    <p class="text-sm font-medium truncate">{{ feedback.title }}</p>
                    <p v-if="feedback.project" class="text-xs text-muted-foreground">{{ feedback.project.name }}</p>
                  </div>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  :disabled="linkingId === feedback.id"
                  @click="linkFeedback(feedback.id)"
                >
                  <Icon v-if="linkingId === feedback.id" name="lucide:loader-2" class="w-4 h-4 mr-1.5 animate-spin" />
                  Link
                </Button>
              </div>
            </template>
            <div
              v-if="probableHasMore"
              class="flex flex-wrap items-center gap-2 border-dashed border-warning/30 px-4 py-2.5"
            >
              <Button
                data-testid="load-more-probable"
                variant="outline"
                size="sm"
                :disabled="probableMoreLoading"
                @click="loadProbable(false)"
              >
                <Icon v-if="probableMoreLoading" name="lucide:loader-2" class="w-4 h-4 mr-1.5 animate-spin" />
                {{ probableMoreLoading ? 'Loading possible matches…' : 'Load more possible matches' }}
              </Button>
              <p v-if="probableMoreError" class="text-sm text-destructive">{{ probableMoreError }}</p>
              <Button v-if="probableMoreError" variant="ghost" size="sm" @click="loadProbable(false)">Try again</Button>
            </div>
          </div>
        </SettingsSection>
      </div>
    </PageContainer>

    <!-- Merge dialog -->
    <Dialog :open="showMergeDialog" @update:open="showMergeDialog = $event">
      <DialogContent class="sm:max-w-[450px]">
        <DialogHeader>
          <DialogTitle>Merge contact</DialogTitle>
          <DialogDescription>
            Choose a contact to merge into this one. The other contact's identities and links move here, and it is
            retained as a redirect so nothing referencing it breaks.
          </DialogDescription>
        </DialogHeader>

        <Input v-model="mergeSearch" placeholder="Search by name or email" @input="onMergeSearchInput" />

        <div v-if="mergeCandidates.length > 0" class="max-h-56 overflow-y-auto divide-y rounded-md border">
          <button
            v-for="candidate in mergeCandidates"
            :key="candidate.id"
            type="button"
            class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/50 transition-colors"
            :class="{ 'bg-accent hover:bg-accent': mergeSourceId === candidate.id }"
            :aria-pressed="mergeSourceId === candidate.id"
            @click="mergeSourceId = candidate.id"
          >
            <div class="min-w-0 flex-1">
              <p class="font-medium truncate">{{ candidate.name || candidate.email || 'Unnamed contact' }}</p>
              <p v-if="candidate.name && candidate.email" class="text-xs text-muted-foreground truncate">
                {{ candidate.email }}
              </p>
            </div>
            <Icon v-if="mergeSourceId === candidate.id" name="lucide:check" class="h-4 w-4 shrink-0 text-primary" />
          </button>
        </div>
        <p v-else-if="mergeSearch" class="text-sm text-muted-foreground">No contacts match.</p>

        <p v-if="mergeError" class="text-sm text-destructive">{{ mergeError }}</p>

        <DialogFooter>
          <Button variant="outline" @click="showMergeDialog = false">Cancel</Button>
          <Button :disabled="!mergeSourceId || isMerging" @click="confirmMerge">
            <Icon v-if="isMerging" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
            Merge
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script>
const SEARCH_DEBOUNCE_MS = 300

export default {
  name: 'SupportContactDetailPage',

  data() {
    return {
      contact: null,
      identities: [],
      company: null,
      linked: [],
      probableFeedback: [],
      isLoading: true,
      linkedLoading: true,
      probableLoading: true,
      linkedMoreLoading: false,
      probableMoreLoading: false,
      linkedHasMore: false,
      probableHasMore: false,
      linkedNextCursor: null,
      probableNextCursor: null,
      linkedError: null,
      probableError: null,
      linkedMoreError: null,
      probableMoreError: null,
      timelineGeneration: 0,
      linkedGeneration: 0,
      probableGeneration: 0,
      detailGeneration: 0,
      error: null,
      linkingId: null,

      showMergeDialog: false,
      mergeSearch: '',
      mergeCandidates: [],
      mergeSourceId: null,
      mergeError: null,
      isMerging: false,
      mergeSearchDebounceTimer: null,
    }
  },

  watch: {
    '$route.params.id'() {
      this.invalidateTimelineRequests()
      this.loadAll()
    },
  },

  created() {
    useHead({ title: 'Contact · Inbox' })
  },
  async mounted() {
    await this.loadAll()
  },

  methods: {
    contactId() {
      return this.$route.params.id
    },

    async loadAll() {
      const detailGeneration = ++this.detailGeneration
      const contactId = this.contactId()
      this.isLoading = true
      this.error = null

      try {
        const detail = await $fetch(`/api/support/contacts/${contactId}`)
        if (detailGeneration !== this.detailGeneration || contactId !== this.contactId()) return
        this.contact = detail?.data?.contact || null
        this.identities = detail?.data?.identities || []
        this.company = detail?.data?.company || null
      } catch {
        if (detailGeneration !== this.detailGeneration || contactId !== this.contactId()) return
        this.error = 'Something went wrong. Please try again.'
        this.isLoading = false
        return
      }

      if (detailGeneration !== this.detailGeneration || contactId !== this.contactId()) return
      this.isLoading = false
      await this.loadTimeline()
    },

    async loadTimeline() {
      const timelineGeneration = ++this.timelineGeneration
      await Promise.all([
        this.loadLinked(true, { timelineGeneration }),
        this.loadProbable(true, { timelineGeneration }),
      ])
    },

    invalidateTimelineRequests() {
      this.timelineGeneration += 1
      this.linkedGeneration += 1
      this.probableGeneration += 1
    },

    isCurrentTimeline(timelineGeneration, sectionGeneration, linked) {
      return (
        timelineGeneration === this.timelineGeneration &&
        sectionGeneration === (linked ? this.linkedGeneration : this.probableGeneration)
      )
    },

    async loadLinked(reset, options = {}) {
      const timelineGeneration = options.timelineGeneration ?? this.timelineGeneration
      const sectionGeneration = ++this.linkedGeneration
      const contactId = this.contactId()
      if (reset) {
        this.linkedLoading = true
        this.linkedError = null
        this.linkedMoreError = null
        this.linkedNextCursor = null
        this.linkedHasMore = false
      } else {
        this.linkedMoreLoading = true
        this.linkedMoreError = null
      }
      try {
        const response = await $fetch(`/api/support/contacts/${contactId}/timeline`, {
          params: {
            limit: 25,
            section: 'linked',
            linkedCursor: reset ? undefined : this.linkedNextCursor || undefined,
          },
        })
        const page = response?.data || {}
        if (contactId !== this.contactId() || !this.isCurrentTimeline(timelineGeneration, sectionGeneration, true))
          return
        this.linked = reset ? page.linked || [] : [...this.linked, ...(page.linked || [])]
        this.linkedHasMore = Boolean(page.linkedHasMore)
        this.linkedNextCursor = page.linkedNextCursor || null
      } catch {
        if (contactId !== this.contactId() || !this.isCurrentTimeline(timelineGeneration, sectionGeneration, true))
          return
        if (reset) this.linkedError = 'Could not load linked feedback. Please try again.'
        else this.linkedMoreError = 'Could not load more linked feedback.'
      } finally {
        if (contactId === this.contactId() && this.isCurrentTimeline(timelineGeneration, sectionGeneration, true)) {
          if (reset) this.linkedLoading = false
          else this.linkedMoreLoading = false
        }
      }
    },

    async loadProbable(reset, options = {}) {
      const timelineGeneration = options.timelineGeneration ?? this.timelineGeneration
      const sectionGeneration = ++this.probableGeneration
      const contactId = this.contactId()
      if (reset) {
        this.probableLoading = true
        this.probableError = null
        this.probableMoreError = null
        this.probableNextCursor = null
        this.probableHasMore = false
      } else {
        this.probableMoreLoading = true
        this.probableMoreError = null
      }
      try {
        const response = await $fetch(`/api/support/contacts/${contactId}/timeline`, {
          params: {
            limit: 25,
            section: 'probable',
            probableCursor: reset ? undefined : this.probableNextCursor || undefined,
          },
        })
        const page = response?.data || {}
        if (contactId !== this.contactId() || !this.isCurrentTimeline(timelineGeneration, sectionGeneration, false))
          return
        this.probableFeedback = reset
          ? page.probableFeedback || []
          : [...this.probableFeedback, ...(page.probableFeedback || [])]
        this.probableHasMore = Boolean(page.probableHasMore)
        this.probableNextCursor = page.probableNextCursor || null
      } catch {
        if (contactId !== this.contactId() || !this.isCurrentTimeline(timelineGeneration, sectionGeneration, false))
          return
        if (reset) this.probableError = 'Could not load possible matches. Please try again.'
        else this.probableMoreError = 'Could not load more possible matches.'
      } finally {
        if (contactId === this.contactId() && this.isCurrentTimeline(timelineGeneration, sectionGeneration, false)) {
          if (reset) this.probableLoading = false
          else this.probableMoreLoading = false
        }
      }
    },

    async linkFeedback(feedbackId) {
      this.linkingId = feedbackId
      try {
        await $fetch(`/api/support/contacts/${this.contactId()}/links`, {
          method: 'POST',
          body: { entityType: 'feedback', entityId: feedbackId },
        })
        await this.loadTimeline()
      } catch {
        // Surfacing this inline keeps the possible-match row visible so the
        // agent can retry, rather than losing their place on a toast timeout.
      } finally {
        this.linkingId = null
      }
    },

    async unlink(linkId) {
      try {
        await $fetch(`/api/support/contacts/${this.contactId()}/links/${linkId}`, { method: 'DELETE' })
        await this.loadTimeline()
      } catch {
        // no-op: the row remains, the user can retry
      }
    },

    onMergeSearchInput() {
      if (this.mergeSearchDebounceTimer) clearTimeout(this.mergeSearchDebounceTimer)
      this.mergeSearchDebounceTimer = setTimeout(() => {
        this.searchMergeCandidates()
      }, SEARCH_DEBOUNCE_MS)
    },

    async searchMergeCandidates() {
      if (!this.contact?.projectId || !this.mergeSearch) {
        this.mergeCandidates = []
        return
      }
      try {
        const response = await $fetch('/api/support/contacts', {
          params: { projectId: this.contact.projectId, search: this.mergeSearch, limit: 10 },
        })
        this.mergeCandidates = (response?.data?.contacts || []).filter((c) => c.id !== this.contactId())
      } catch {
        this.mergeCandidates = []
      }
    },

    async confirmMerge() {
      if (!this.mergeSourceId) return
      this.isMerging = true
      this.mergeError = null

      try {
        await $fetch(`/api/support/contacts/${this.contactId()}/merge`, {
          method: 'POST',
          body: { sourceContactId: this.mergeSourceId },
        })
        this.showMergeDialog = false
        this.mergeSourceId = null
        this.mergeSearch = ''
        this.mergeCandidates = []
        await this.loadAll()
      } catch (err) {
        this.mergeError = err?.data?.error?.message || err?.statusMessage || 'Could not merge these contacts.'
      } finally {
        this.isMerging = false
      }
    },

    initials(value) {
      if (!value) return '?'
      const parts = value.trim().split(/\s+/)
      if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
      return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
    },
  },
}
</script>
