<template>
  <SidebarMenu>
    <SidebarMenuItem>
      <!-- Show loading state while checking auth -->
      <div v-if="isLoading" data-testid="nav-user-loading" class="flex items-center gap-2 p-2">
        <Skeleton class="h-8 w-8 rounded-md" />
        <div class="space-y-1">
          <Skeleton class="h-3.5 w-20" />
          <Skeleton class="h-3 w-16" />
        </div>
      </div>

      <!-- Show user dropdown when authenticated -->
      <DropdownMenu v-else-if="user" @update:open="handleMenuOpen">
        <DropdownMenuTrigger as-child>
          <SidebarMenuButton
            data-testid="nav-user-trigger"
            size="lg"
            class="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
          >
            <Avatar class="h-8 w-8 rounded-md">
              <AvatarImage :src="user.avatar" :alt="user.name" />
              <AvatarFallback class="rounded-md">
                {{ getInitials(user.name) }}
              </AvatarFallback>
            </Avatar>
            <div class="grid flex-1 text-left text-sm leading-tight">
              <span data-testid="nav-user-name" class="truncate font-medium">{{ user.name }}</span>
              <span data-testid="nav-user-email" class="truncate text-xs text-muted-foreground">{{ user.email }}</span>
            </div>
            <Icon name="lucide:chevrons-up-down" class="ml-auto size-4 text-muted-foreground" />
          </SidebarMenuButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          class="w-[--reka-dropdown-menu-trigger-width] min-w-56 rounded-lg"
          :side="isMobile ? 'bottom' : 'right'"
          align="end"
          :side-offset="4"
        >
          <DropdownMenuLabel class="p-0 font-normal">
            <div class="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
              <Avatar class="h-8 w-8 rounded-md">
                <AvatarImage :src="user.avatar" :alt="user.name" />
                <AvatarFallback class="rounded-md">
                  {{ getInitials(user.name) }}
                </AvatarFallback>
              </Avatar>
              <div class="grid flex-1 text-left text-sm leading-tight">
                <span class="truncate font-medium">{{ user.name }}</span>
                <span class="truncate text-xs text-muted-foreground">{{ user.email }}</span>
              </div>
            </div>
          </DropdownMenuLabel>
          <template v-if="otherAccounts.length > 0">
            <DropdownMenuSeparator />
            <DropdownMenuLabel class="text-xs text-muted-foreground">Switch account</DropdownMenuLabel>
            <DropdownMenuItem
              v-for="account in otherAccounts"
              :key="account.session.id"
              class="gap-2 py-1.5"
              @click="switchAccount(account.session.token)"
            >
              <Avatar class="h-6 w-6 rounded-md">
                <AvatarImage :src="account.user.image" :alt="account.user.name" />
                <AvatarFallback class="rounded-md text-xs">
                  {{ getInitials(account.user.name) }}
                </AvatarFallback>
              </Avatar>
              <div class="grid flex-1 text-left text-sm leading-tight">
                <span class="truncate text-sm">{{ account.user.name || 'User' }}</span>
                <span class="truncate text-xs text-muted-foreground">{{ account.user.email }}</span>
              </div>
            </DropdownMenuItem>
          </template>
          <DropdownMenuSeparator />
          <DropdownMenuItem @click="navigateTo('/login?addAccount=true')">
            <Icon name="lucide:plus" />
            Add account
          </DropdownMenuItem>
          <DropdownMenuGroup>
            <DropdownMenuItem @click="navigateTo('/settings?tab=profile')">
              <Icon name="lucide:badge-check" />
              Profile
            </DropdownMenuItem>
            <DropdownMenuItem @click="navigateTo('/settings?tab=notifications')">
              <Icon name="lucide:bell" />
              Notifications
            </DropdownMenuItem>
            <DropdownMenuItem data-testid="nav-user-customize-menu" @click="customizeMenu">
              <Icon name="lucide:panel-left" />
              Customize menu
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem @click="handleLogout">
            <Icon name="lucide:log-out" />
            Log out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <!-- Show sign in prompt when not authenticated -->
      <div v-else class="p-2 text-sm text-muted-foreground">
        <NuxtLink to="/auth" class="hover:underline"> Sign in to continue </NuxtLink>
      </div>
    </SidebarMenuItem>
  </SidebarMenu>
</template>

<script>
import { mobileShell } from '~/lib/mobile-shell'
import { authClient } from '~/lib/auth-client'
import { forgetPushDevice } from '~/lib/push-client'
import { forgetReminderTimeZone } from '~/lib/task-time-zone'
import { forgetNavPreferences } from '~/lib/nav-preferences-client'
import { USER_IMAGE_EVENT } from '~/lib/user-avatar'
import {
  clearDashboardBootstrapCache,
  fetchDashboardBootstrap,
  getCachedDashboardBootstrap,
} from '~/lib/dashboard-bootstrap-client'

const NAV_USER_CACHE_MAX_AGE_MS = 5 * 60 * 1000

const navUserCache = {
  session: null,
  loadedAt: 0,
  initialized: false,
  pendingRequest: null,
}

function hasCachedNavUserSession() {
  return import.meta.client && navUserCache.initialized
}

function isNavUserSessionCacheFresh() {
  return hasCachedNavUserSession() && Date.now() - navUserCache.loadedAt < NAV_USER_CACHE_MAX_AGE_MS
}

function clearNavUserSessionCache() {
  navUserCache.session = null
  navUserCache.loadedAt = 0
  navUserCache.initialized = false
  navUserCache.pendingRequest = null
}

export default {
  name: 'NavUser',

  data() {
    const hasCachedSession = hasCachedNavUserSession()
    return {
      session: hasCachedSession ? navUserCache.session : null,
      isPending: !hasCachedSession,
      stopSessionWatcher: null,
      otherAccounts: [],
      switchingAccount: false,
    }
  },

  computed: {
    user() {
      if (this.session?.user) {
        return {
          name: this.session.user.name || 'User',
          email: this.session.user.email || '',
          avatar: this.session.user.image || '',
        }
      }
      return null
    },

    isLoading() {
      return this.isPending && !this.session
    },

    // In the compact shell (phones, tablets) the account menu sits at the bottom of the More sheet.
    isMobile() {
      return mobileShell.isCompact === true
    },
  },

  async mounted() {
    if (import.meta.client) window.addEventListener(USER_IMAGE_EVENT, this.onUserImage)
    await this.initializeSession()
  },

  beforeUnmount() {
    if (import.meta.client) window.removeEventListener(USER_IMAGE_EVENT, this.onUserImage)
    this.stopSessionWatcher?.()
    this.stopSessionWatcher = null
  },

  methods: {
    /** The avatar changed in Settings → Profile. */
    onUserImage(event) {
      const image = event?.detail?.image ?? null
      for (const session of [navUserCache.session, this.session]) {
        if (session?.user) session.user = { ...session.user, image }
      }
      if (this.session) this.session = { ...this.session }
    },
    /** Eye buttons in the sidebar (desktop) or the More sheet (phones); see lib/nav-preferences.ts. */
    customizeMenu() {
      mobileShell.navEditing = true
      if (mobileShell.isCompact) mobileShell.moreOpen = true
    },
    applySessionFromCache() {
      this.session = navUserCache.session
      this.isPending = false
    },

    async fetchSessionState() {
      const bootstrap = getCachedDashboardBootstrap() || (await fetchDashboardBootstrap().catch(() => null))
      if (bootstrap?.session) {
        return {
          session: bootstrap.session,
          sessionRef: null,
        }
      }

      const { data: session } = await authClient.useSession(useFetch)
      return {
        session: session.value || null,
        sessionRef: session,
      }
    },

    async fetchAndCacheSession() {
      if (!navUserCache.pendingRequest) {
        navUserCache.pendingRequest = this.fetchSessionState()
          .then((sessionState) => {
            navUserCache.session = sessionState.session
            navUserCache.loadedAt = Date.now()
            navUserCache.initialized = true
            return sessionState
          })
          .finally(() => {
            navUserCache.pendingRequest = null
          })
      }

      return navUserCache.pendingRequest
    },

    startSessionWatcher(sessionRef) {
      if (!sessionRef) return
      this.stopSessionWatcher?.()
      this.stopSessionWatcher = watch(sessionRef, (nextSession) => {
        navUserCache.session = nextSession || null
        navUserCache.loadedAt = Date.now()
        navUserCache.initialized = true
        this.session = navUserCache.session
      })
    },

    async initializeSession(options = {}) {
      const { force = false, silent = false } = options
      const hasCachedSession = hasCachedNavUserSession()

      if (!force && hasCachedSession) {
        this.applySessionFromCache()

        if (!isNavUserSessionCacheFresh() && !navUserCache.pendingRequest) {
          void this.initializeSession({ force: true, silent: true })
        }
        return
      }

      try {
        if (!silent || !hasCachedSession) {
          this.isPending = true
        }

        const sessionState = await this.fetchAndCacheSession()
        this.session = sessionState.session
        this.isPending = false
        this.startSessionWatcher(sessionState.sessionRef)
      } catch (error) {
        if (!hasCachedSession) {
          clearNavUserSessionCache()
          this.session = null
        }
        this.isPending = false
        console.error('Error fetching session:', error)
      }
    },

    async loadOtherAccounts() {
      try {
        const { data } = await authClient.multiSession.listDeviceSessions()
        if (!data || !this.session?.user) return
        this.otherAccounts = data.filter((entry) => entry.user.id !== this.session.user.id)
      } catch (error) {
        console.error('Error loading device sessions:', error)
      }
    },

    handleMenuOpen(open) {
      if (open && this.otherAccounts.length === 0) {
        this.loadOtherAccounts()
      }
    },

    async switchAccount(sessionToken) {
      if (this.switchingAccount) return
      this.switchingAccount = true
      try {
        // This device's pushes belong to the account being left; the next one opts in itself.
        await forgetPushDevice()
        await authClient.multiSession.setActive({ sessionToken })
        clearNavUserSessionCache()
        window.location.reload()
      } catch (error) {
        console.error('Error switching account:', error)
        this.switchingAccount = false
      }
    },

    getInitials(name) {
      if (!name) return ''
      return name
        .split(' ')
        .map((n) => n[0])
        .join('')
        .toUpperCase()
    },

    async handleLogout() {
      try {
        await forgetPushDevice()
        await authClient.signOut()
        clearNavUserSessionCache()
        clearDashboardBootstrapCache()
        forgetReminderTimeZone()
        forgetNavPreferences()
        this.session = null
        this.isPending = false
        await navigateTo('/login')
      } catch (error) {
        console.error('Error signing out:', error)
      }
    },
  },
}
</script>
