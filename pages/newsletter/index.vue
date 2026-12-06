<template>
  <PageContainer data-testid="newsletter-subscribers-page">
    <PageHeader title="Subscribers" description="People on your newsletter lists, with proof of their consent">
      <template #actions>
        <Button
          data-testid="newsletter-add-subscriber-button"
          :disabled="isLoading || newsletterOff || lists.length === 0"
          @click="addOpen = true"
        >
          <Icon name="lucide:user-plus" class="mr-2 h-4 w-4" />
          Add subscriber
        </Button>
      </template>
    </PageHeader>

    <div v-if="!newsletterOff" class="flex flex-col gap-2 sm:flex-row">
      <div class="relative flex-1">
        <Icon
          name="lucide:search"
          class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          v-model="search"
          placeholder="Search by email or name"
          class="pl-9"
          aria-label="Search subscribers"
          @input="onSearchInput"
        />
      </div>
      <select v-model="listId" :class="selectClasses" aria-label="List" @change="loadSubscribers(true)">
        <option value="">All lists</option>
        <option v-for="list in lists" :key="list.id" :value="list.id">{{ list.name }}</option>
      </select>
      <select v-model="status" :class="selectClasses" aria-label="Status" @change="loadSubscribers(true)">
        <option value="">Any status</option>
        <option value="confirmed">Subscribed</option>
        <option value="pending">Waiting for confirmation</option>
        <option value="unsubscribed">Unsubscribed</option>
      </select>
    </div>

    <div v-if="isLoading" class="space-y-2">
      <Skeleton v-for="i in 6" :key="i" class="h-16 w-full" />
    </div>

    <NewsletterOff v-else-if="newsletterOff" :is-admin="isAdmin" />

    <Card v-else-if="error">
      <CardContent class="py-8 text-center">
        <Icon name="lucide:alert-circle" class="mx-auto mb-3 h-8 w-8 text-destructive" />
        <p class="mb-2 font-medium">Could not load subscribers</p>
        <p class="mb-4 text-sm text-muted-foreground">{{ error }}</p>
        <Button variant="outline" @click="init">
          <Icon name="lucide:refresh-cw" class="mr-2 h-4 w-4" />
          Try again
        </Button>
      </CardContent>
    </Card>

    <Card v-else-if="lists.length === 0" data-testid="newsletter-no-lists">
      <CardContent class="space-y-3 py-12 text-center">
        <Icon name="lucide:list-checks" class="mx-auto h-8 w-8 text-muted-foreground" />
        <p class="text-lg font-medium">Create a list first</p>
        <p class="mx-auto max-w-sm text-sm text-muted-foreground">
          A list is what people subscribe to, like Product updates or a weekly digest.
        </p>
        <Button as-child variant="outline">
          <NuxtLink to="/newsletter/lists">Go to lists</NuxtLink>
        </Button>
      </CardContent>
    </Card>

    <Card v-else-if="subscribers.length === 0" data-testid="newsletter-no-subscribers">
      <CardContent class="py-12 text-center">
        <Icon name="lucide:mail" class="mx-auto mb-4 h-8 w-8 text-muted-foreground" />
        <p class="mb-1 text-lg font-medium">{{ filtered ? 'No subscribers match' : 'No subscribers yet' }}</p>
        <p class="mx-auto max-w-sm text-sm text-muted-foreground">
          People appear here when they sign up through your website, the public site, the API, or when you add them.
        </p>
      </CardContent>
    </Card>

    <div v-else class="space-y-2">
      <button
        v-for="item in subscribers"
        :key="item.id"
        type="button"
        class="flex w-full items-center justify-between gap-4 rounded-lg border bg-card p-4 text-left transition-colors hover:bg-accent/50"
        data-testid="newsletter-subscriber-row"
        @click="openId = item.id"
      >
        <div class="min-w-0">
          <p class="truncate font-medium">{{ item.name || item.email }}</p>
          <p v-if="item.name" class="truncate text-sm text-muted-foreground">{{ item.email }}</p>
        </div>
        <div class="flex shrink-0 flex-wrap items-center justify-end gap-2">
          <span v-for="sub in item.lists" :key="sub.listId" class="flex items-center gap-1 text-xs">
            <span class="hidden text-muted-foreground md:inline">{{ sub.listName }}</span>
            <NewsletterStatusBadge :status="sub.status" short />
          </span>
          <span class="hidden text-xs text-muted-foreground sm:inline">{{ formatDate(item.createdAt) }}</span>
          <Icon name="lucide:chevron-right" class="h-4 w-4 text-muted-foreground" />
        </div>
      </button>

      <div v-if="nextCursor" class="flex justify-center pt-2">
        <Button variant="outline" size="sm" :disabled="isLoadingMore" @click="loadSubscribers(false)">
          <Icon v-if="isLoadingMore" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
          {{ isLoadingMore ? 'Loading...' : 'Load more' }}
        </Button>
      </div>
    </div>

    <NewsletterAddSubscriberDialog
      v-if="projectSlug"
      v-model:open="addOpen"
      :project-slug="projectSlug"
      :lists="lists"
      @added="loadSubscribers(true)"
    />
    <NewsletterSubscriberSheet
      v-if="projectSlug"
      :project-slug="projectSlug"
      :subscriber-id="openId"
      :can-delete="isAdmin"
      @close="openId = null"
      @deleted="onDeleted"
    />
  </PageContainer>
</template>

<script>
import { loadActiveProject } from '~/lib/active-project'
import { apiErrorMessage, apiErrorStatus } from '~/lib/api-error'

const ACTIVE_PROJECT_CHANGED_EVENT = 'veerify:active-project-changed'
const SEARCH_DEBOUNCE_MS = 300

export default {
  name: 'NewsletterSubscribersPage',

  data() {
    return {
      projectSlug: '',
      isAdmin: false,
      newsletterOff: false,
      lists: [],
      subscribers: [],
      nextCursor: null,
      isLoading: true,
      isLoadingMore: false,
      error: null,
      search: '',
      listId: '',
      status: '',
      searchTimer: null,
      addOpen: false,
      openId: null,
      selectClasses: 'flex h-9 rounded-lg border border-input bg-transparent px-3 text-sm shadow-sm sm:w-56',
    }
  },

  computed: {
    filtered() {
      return Boolean(this.search || this.listId || this.status)
    },
  },

  created() {
    useHead({ title: 'Subscribers · Newsletter' })
  },

  async mounted() {
    await this.init()
    window.addEventListener(ACTIVE_PROJECT_CHANGED_EVENT, this.init)
  },

  beforeUnmount() {
    window.removeEventListener(ACTIVE_PROJECT_CHANGED_EVENT, this.init)
    if (this.searchTimer) clearTimeout(this.searchTimer)
  },

  methods: {
    async init() {
      // A subscriber from the previous project must not stay open in the new one.
      this.openId = null
      this.isLoading = true
      this.error = null
      this.newsletterOff = false
      try {
        const context = await loadActiveProject()
        if (!context?.project?.slug) {
          this.error = 'No active project found'
          return
        }
        this.projectSlug = context.project.slug
        this.isAdmin = context.project.role === 'admin'
        if (context.modules?.newsletterEnabled === false) {
          this.newsletterOff = true
          return
        }
        const response = await $fetch(`/api/projects/${this.projectSlug}/newsletter/lists`)
        this.lists = response?.data?.lists || []
        if (this.listId && !this.lists.some((list) => list.id === this.listId)) this.listId = ''
        if (this.lists.length) await this.fetchPage(true)
      } catch (err) {
        if (apiErrorStatus(err) === 403 && /off/i.test(apiErrorMessage(err, ''))) {
          this.newsletterOff = true
        } else {
          this.error = apiErrorMessage(err, 'Something went wrong. Please try again.')
        }
      } finally {
        this.isLoading = false
      }
    },

    onSearchInput() {
      if (this.searchTimer) clearTimeout(this.searchTimer)
      this.searchTimer = setTimeout(() => this.loadSubscribers(true), SEARCH_DEBOUNCE_MS)
    },

    async loadSubscribers(reset) {
      if (!this.projectSlug || this.newsletterOff) return
      if (reset) this.isLoading = true
      else this.isLoadingMore = true
      this.error = null
      try {
        await this.fetchPage(reset)
      } catch (err) {
        this.error = apiErrorMessage(err, 'Something went wrong. Please try again.')
      } finally {
        this.isLoading = false
        this.isLoadingMore = false
      }
    },

    async fetchPage(reset) {
      const response = await $fetch(`/api/projects/${this.projectSlug}/newsletter/subscribers`, {
        params: {
          q: this.search.trim() || undefined,
          listId: this.listId || undefined,
          status: this.status || undefined,
          cursor: reset ? undefined : this.nextCursor || undefined,
          limit: 50,
        },
      })
      const page = response?.data?.subscribers || []
      this.subscribers = reset ? page : [...this.subscribers, ...page]
      this.nextCursor = response?.data?.nextCursor || null
    },

    onDeleted(id) {
      this.openId = null
      this.subscribers = this.subscribers.filter((item) => item.id !== id)
    },

    formatDate(value) {
      return value ? new Date(value).toLocaleDateString() : ''
    },
  },
}
</script>
