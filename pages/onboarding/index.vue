<template>
  <NuxtLayout name="clean">
    <AuthCard wide :loading="isLoadingContext" :title="stepTitle" :description="stepDescription">
      <!-- Step Indicator -->
      <div
        v-if="!isLoadingContext && !showJoinCard && !showJoinLookupError"
        class="mb-6 flex items-center justify-center"
      >
        <div v-for="(step, index) in steps" :key="step.key" class="flex items-center">
          <div
            class="flex h-7 w-7 items-center justify-center rounded-full text-[13px] font-medium transition-colors"
            :class="{
              'bg-primary text-primary-foreground': currentStep >= index,
              'bg-muted text-muted-foreground': currentStep < index,
            }"
          >
            <Icon v-if="currentStep > index" name="lucide:check" class="w-4 h-4" />
            <span v-else>{{ index + 1 }}</span>
          </div>
          <div
            v-if="index < steps.length - 1"
            class="mx-2 h-px w-10 transition-colors"
            :class="currentStep > index ? 'bg-primary' : 'bg-muted'"
          />
        </div>
      </div>

      <!-- Neutral until we know whether to offer joining or creating a workspace -->
      <div v-if="currentStep === 0 && isLoadingContext" data-testid="onboarding-loading" class="space-y-4">
        <div class="flex items-center gap-3 rounded-md border px-3 py-2.5">
          <Skeleton class="h-9 w-9 rounded-md" />
          <div class="flex-1 space-y-1.5">
            <Skeleton class="h-4 w-1/2" />
            <Skeleton class="h-3 w-1/4" />
          </div>
        </div>
        <Skeleton class="h-8 w-full" />
      </div>

      <!-- Could not check for a workspace to join: retry, or create one only as an explicit choice -->
      <div v-else-if="showJoinLookupError" data-testid="onboarding-join-lookup-error" class="space-y-4">
        <div
          class="flex items-center justify-between gap-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          <span>Could not check whether your team already uses Veerify.</span>
          <Button variant="outline" size="sm" :disabled="isCheckingJoinable" @click="lookupJoinableWorkspace">
            <Icon v-if="isCheckingJoinable" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            Retry
          </Button>
        </div>
        <Button
          variant="link"
          class="w-full"
          data-testid="onboarding-create-instead"
          :disabled="isCheckingJoinable"
          @click="createInstead = true"
        >
          Create a new workspace instead
        </Button>
      </div>

      <!-- Join the workspace that claims the user's email domain -->
      <div
        v-else-if="showJoinCard"
        data-testid="onboarding-join-card"
        :data-hydrated="isHydrated ? 'true' : 'false'"
        class="space-y-4"
      >
        <div class="flex items-center gap-3 rounded-md border px-3 py-2.5">
          <Avatar class="h-9 w-9 rounded-md">
            <AvatarImage v-if="joinableWorkspace.logo" :src="joinableWorkspace.logo" :alt="joinableWorkspace.name" />
            <AvatarFallback class="rounded-md text-sm font-medium">{{ workspaceInitial }}</AvatarFallback>
          </Avatar>
          <div class="min-w-0">
            <p class="truncate text-sm font-medium" data-testid="onboarding-join-name">
              {{ joinableWorkspace.name }}
            </p>
            <p class="text-[13px] text-muted-foreground">{{ memberCountLabel }}</p>
          </div>
        </div>

        <p v-if="userEmailDomain" class="text-center text-[13px] text-muted-foreground">
          You signed up with @{{ userEmailDomain }}
        </p>

        <p
          v-if="joinableWorkspace.isFull"
          class="rounded-md bg-muted/60 px-3 py-2.5 text-sm text-muted-foreground"
          data-testid="onboarding-join-full"
        >
          {{ joinableWorkspace.name }} has reached its member limit. Ask an admin to make room.
        </p>

        <p
          v-else-if="joinableWorkspace.requiresVerification"
          class="rounded-md bg-muted/60 px-3 py-2.5 text-sm text-muted-foreground"
          data-testid="onboarding-join-verify"
        >
          Verify your email to join {{ joinableWorkspace.name }}.
          <template v-if="userEmail">
            Open the link we sent to <span class="font-medium text-foreground">{{ userEmail }}</span
            >.
          </template>
        </p>

        <div
          v-if="userEmailError"
          class="flex items-center justify-between gap-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
          data-testid="onboarding-email-error"
        >
          <span>Could not load your email address.</span>
          <Button variant="outline" size="sm" :disabled="isLoadingEmail" @click="loadUserEmail">
            <Icon v-if="isLoadingEmail" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            Retry
          </Button>
        </div>

        <div
          v-if="joinError"
          class="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
          data-testid="onboarding-join-error"
        >
          {{ joinError }}
        </div>

        <div class="flex flex-col gap-2">
          <Button
            v-if="joinableWorkspace.requiresVerification && !joinableWorkspace.isFull"
            class="w-full"
            data-testid="onboarding-join-resend"
            :disabled="isResending || !userEmail"
            @click="resendVerification"
          >
            <Icon v-if="isResending" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            {{ isResending ? 'Sending...' : 'Resend verification email' }}
          </Button>
          <Button
            v-else
            class="w-full"
            data-testid="onboarding-join-button"
            :disabled="isJoining || joinableWorkspace.isFull"
            @click="joinWorkspace"
          >
            <Icon v-if="isJoining" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            {{ isJoining ? 'Joining...' : `Join ${joinableWorkspace.name}` }}
          </Button>
          <Button
            variant="link"
            class="w-full"
            data-testid="onboarding-create-instead"
            :disabled="isJoining"
            @click="createInstead = true"
          >
            Create a new workspace instead
          </Button>
        </div>
      </div>

      <!-- Step 1: Create Workspace -->
      <div v-else-if="currentStep === 0">
        <form
          data-testid="onboarding-form"
          :data-hydrated="isHydrated ? 'true' : 'false'"
          class="space-y-4"
          @submit.prevent="createWorkspace"
        >
          <div v-if="!projectOnly" class="space-y-2">
            <Label for="org-name">Workspace name</Label>
            <Input id="org-name" v-model="orgName" placeholder="Acme Inc." :disabled="isCreatingOrg" />
          </div>
          <div v-if="!projectOnly" class="space-y-2">
            <Label for="org-slug">URL</Label>
            <div class="flex items-center gap-2">
              <Input id="org-slug" v-model="orgSlug" placeholder="acme-inc" :disabled="isCreatingOrg" class="flex-1" />
              <span class="text-sm text-muted-foreground whitespace-nowrap">.{{ appDomain }}</span>
            </div>
            <p class="text-[13px] text-muted-foreground">
              This will be your public workspace URL. You can change it later.
            </p>
          </div>

          <div class="space-y-2">
            <Label for="project-name">First project name</Label>
            <Input
              id="project-name"
              v-model="projectName"
              data-testid="onboarding-project-name"
              placeholder="Acme"
              :disabled="isCreatingOrg"
              @input="projectNameEdited = true"
            />
            <p class="text-[13px] text-muted-foreground">
              A brand or product line. You pick its tools next, and you can add more projects later.
            </p>
          </div>

          <div v-if="createOrgError" class="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {{ createOrgError }}
          </div>

          <Button type="submit" class="w-full" :disabled="isCreatingOrg || !canSubmitStepOne">
            <Icon v-if="isCreatingOrg" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            {{ isCreatingOrg ? 'Creating...' : projectOnly ? 'Next' : 'Create workspace' }}
          </Button>
        </form>
      </div>

      <!-- Step 2: Tools for the first project -->
      <form
        v-if="currentStep === 1"
        class="space-y-4"
        data-testid="onboarding-tools"
        @submit.prevent="createFirstProject"
      >
        <ProjectToolSetup
          v-model="projectTools"
          v-model:is-public="projectIsPublic"
          :public-url="projectPublicUrl"
          :disabled="isCreatingProject"
        />
        <div v-if="createProjectError" class="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {{ createProjectError }}
        </div>
        <div class="flex gap-2">
          <Button
            type="button"
            variant="outline"
            data-testid="onboarding-tools-back"
            :disabled="isCreatingProject"
            @click="backToProjectName"
          >
            <Icon name="lucide:arrow-left" class="h-4 w-4" />
            Back
          </Button>
          <Button type="submit" class="flex-1" data-testid="onboarding-create-project" :disabled="isCreatingProject">
            <Icon v-if="isCreatingProject" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            {{ projectTools.length ? 'Create project' : 'Create project without tools' }}
          </Button>
        </div>
      </form>

      <!-- Step 3: Invite Members -->
      <div v-if="currentStep === 2">
        <div class="space-y-3">
          <div v-for="(invite, index) in inviteEmails" :key="index" class="flex items-center gap-2">
            <Input
              v-model="inviteEmails[index]"
              type="email"
              :placeholder="index === 0 ? 'teammate@company.com' : 'Another teammate'"
              :disabled="isInviting"
            />
            <Button
              v-if="inviteEmails.length > 1"
              variant="ghost"
              size="icon"
              class="shrink-0"
              :disabled="isInviting"
              @click="removeInviteField(index)"
            >
              <Icon name="lucide:x" class="w-4 h-4" />
            </Button>
          </div>

          <Button
            v-if="inviteEmails.length < 5"
            variant="outline"
            size="sm"
            class="w-full"
            :disabled="isInviting"
            @click="addInviteField"
          >
            <Icon name="lucide:plus" class="h-4 w-4" />
            Add another
          </Button>

          <div v-if="inviteError" class="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {{ inviteError }}
          </div>

          <div v-if="inviteSuccess" class="rounded-md bg-success/10 px-3 py-2 text-sm text-success">
            {{ inviteSuccess }}
          </div>

          <div class="flex flex-col gap-2 pt-2">
            <Button :disabled="isInviting || !hasValidEmails" @click="sendInvitations">
              <Icon v-if="isInviting" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
              {{ isInviting ? 'Sending invitations...' : 'Send invitations' }}
            </Button>
            <Button variant="ghost" :disabled="isInviting" @click="skipInvitations"> Skip for now </Button>
          </div>
        </div>
      </div>

      <!-- Step 4: How it Works -->
      <div v-if="currentStep === 3">
        <div class="space-y-4">
          <!-- Quick overview -->
          <div class="divide-y">
            <div class="flex items-start gap-3 py-3 first:pt-0">
              <Icon name="lucide:layout-grid" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <p class="text-sm font-medium">
                  {{ pickedToolsLabel ? `Your tools: ${pickedToolsLabel}` : 'Add tools' }}
                </p>
                <p class="text-[13px] text-muted-foreground">
                  {{
                    pickedToolsLabel
                      ? 'Find them in the sidebar. Switch tools on or off anytime in Project settings → Tools.'
                      : 'Your project has no tools yet. Switch them on anytime in Project settings → Tools.'
                  }}
                </p>
              </div>
            </div>
            <div class="flex items-start gap-3 py-3 first:pt-0">
              <Icon name="lucide:package" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <p class="text-sm font-medium">Organize with projects</p>
                <p class="text-[13px] text-muted-foreground">
                  Add a project per brand. Each one has its own tools, people and public site, and can hold several
                  products.
                </p>
              </div>
            </div>
            <div class="flex items-start gap-3 py-3 first:pt-0">
              <Icon name="lucide:users" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <p class="text-sm font-medium">Collaborate with others</p>
                <p class="text-[13px] text-muted-foreground">
                  New projects are open to everyone in your workspace. Invite more people anytime from Workspace
                  settings.
                </p>
              </div>
            </div>
          </div>

          <Button class="w-full" @click="goToDashboard">
            Go to dashboard
            <Icon name="lucide:arrow-right" class="h-4 w-4" />
          </Button>
        </div>
      </div>
    </AuthCard>
  </NuxtLayout>
</template>

<script>
import { authClient } from '~/lib/auth-client'
import { clearDashboardBootstrapCache } from '~/lib/dashboard-bootstrap-client'
import { toast } from 'vue-sonner'
import { MODULES, hasPublicSiteTool, projectModulesFromTools } from '~/lib/modules'

export default {
  name: 'OnboardingPage',
  layout: 'clean',

  data() {
    return {
      currentStep: 0,
      steps: [
        { key: 'workspace', label: 'Create workspace' },
        { key: 'tools', label: 'Pick tools' },
        { key: 'invite', label: 'Invite colleagues' },
        { key: 'done', label: 'All set' },
      ],

      // Step 1: Create workspace
      orgName: '',
      orgSlug: '',
      isHydrated: false,
      isCreatingOrg: false,
      createOrgError: '',
      createdOrgId: null,
      createdOrgName: '',
      projectName: '',
      projectNameEdited: false,
      createdProjectId: null,
      projectOnly: false,
      createdOrgSlug: '',

      // Step 2: Tools for the first project
      projectTools: [],
      projectIsPublic: true,
      isCreatingProject: false,
      createProjectError: '',
      isLoadingContext: true,

      // Join by email domain: the workspace that claims the user's domain, if any
      joinableWorkspace: null,
      joinLookupError: false,
      isCheckingJoinable: false,
      userEmail: '',
      userEmailError: false,
      isLoadingEmail: false,
      createInstead: false,
      isJoining: false,
      joinError: '',
      isResending: false,

      // Step 2: Invite members
      inviteEmails: [''],
      isInviting: false,
      inviteError: '',
      inviteSuccess: '',
    }
  },

  computed: {
    showJoinCard() {
      return this.currentStep === 0 && !this.projectOnly && !this.createInstead && Boolean(this.joinableWorkspace)
    },

    // Whether there is a workspace to join is unknown, so do not fall back to creating one on our own.
    showJoinLookupError() {
      return this.currentStep === 0 && !this.projectOnly && !this.createInstead && this.joinLookupError
    },

    workspaceInitial() {
      return (this.joinableWorkspace?.name || '?').trim().charAt(0).toUpperCase()
    },

    memberCountLabel() {
      const count = Number(this.joinableWorkspace?.memberCount) || 0
      return `${count} ${count === 1 ? 'member' : 'members'}`
    },

    userEmailDomain() {
      const at = this.userEmail.lastIndexOf('@')
      return at < 0 ? '' : this.userEmail.slice(at + 1).toLowerCase()
    },

    stepTitle() {
      if (this.showJoinCard) return 'Join your team on Veerify'
      if (this.showJoinLookupError) return 'Welcome to Veerify'
      if (this.currentStep === 0) {
        return this.projectOnly ? 'Create your first project' : 'Create your workspace'
      }
      if (this.currentStep === 1) return `What will you use ${this.projectName.trim() || 'your project'} for?`
      if (this.currentStep === 2) return 'Invite your colleagues'
      return "You're all set!"
    },

    stepDescription() {
      if (this.showJoinCard || this.showJoinLookupError) return ''
      if (this.currentStep === 0) {
        return this.projectOnly
          ? `Your workspace ${this.createdOrgName} has no project yet. A project is a brand or product line with its own tools, people and public site.`
          : 'A workspace is where you and your colleagues work together. It holds your projects, for example one per brand. Think of it as your company or organization.'
      }
      if (this.currentStep === 1) {
        return 'Pick the tools this project needs. Nothing is on until you pick it.'
      }
      if (this.currentStep === 2) {
        return 'Veerify works best with your colleagues. Add members now or invite them later from settings.'
      }
      return `Your workspace ${this.createdOrgName} is ready to go.`
    },

    appDomain() {
      return useRuntimeConfig().public.appDomain || 'veerify.io'
    },

    pickedToolsLabel() {
      return MODULES.filter((m) => this.projectTools.includes(m.key))
        .map((m) => m.label)
        .join(', ')
    },

    projectPublicUrl() {
      const orgSlug = this.createdOrgSlug || this.orgSlug.trim() || 'workspace'
      const projectSlug = this.slugify(this.projectName.trim()) || '…'
      return `${orgSlug}.${this.appDomain}/${projectSlug}`
    },

    canSubmitStepOne() {
      if (!this.projectName.trim()) return false
      return this.projectOnly || Boolean(this.orgName.trim() && this.orgSlug.trim())
    },

    hasValidEmails() {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
      return this.inviteEmails.some((email) => emailRegex.test(email.trim()))
    },
  },

  watch: {
    orgName(newName) {
      this.orgSlug = this.slugify(newName)
      if (!this.projectNameEdited) this.projectName = newName
    },
  },

  created() {
    useHead({ title: 'Get set up' })
  },
  async mounted() {
    this.isHydrated = true
    await this.detectExistingWorkspace()
  },

  methods: {
    slugify(value) {
      return value
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, '')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
    },

    // A workspace that exists but has no project (e.g. the switcher sent us here): only ask for the project.
    // Otherwise a colleague's workspace may claim the user's email domain: offer to join it.
    async detectExistingWorkspace() {
      try {
        const activeOrg = await $fetch('/api/auth/organization/get-full-organization').catch(() => null)
        if (activeOrg?.id) {
          const projectsResponse = await $fetch('/api/projects').catch(() => null)
          const projects = projectsResponse?.data
          if (Array.isArray(projects) && projects.length === 0) {
            this.projectOnly = true
            this.createdOrgId = activeOrg.id
            this.createdOrgName = activeOrg.name || ''
            this.createdOrgSlug = activeOrg.slug || ''
            this.projectName = activeOrg.name || ''
            return
          }
        }

        await this.lookupJoinableWorkspace()
      } finally {
        this.isLoadingContext = false
      }
    },

    // A failed lookup (network, 429, 5xx) is not "nothing to join": it shows a retryable error instead.
    async lookupJoinableWorkspace() {
      if (this.isCheckingJoinable) return
      this.isCheckingJoinable = true
      try {
        const joinable = await $fetch('/api/onboarding/joinable-workspace')
        const workspace = joinable?.data?.workspace || null
        // The card names the user's address (domain line, verification prompt), so load it before showing the card.
        if (workspace) await this.loadUserEmail()
        this.joinableWorkspace = workspace
        this.joinLookupError = false
      } catch (error) {
        console.error('Error looking up a workspace to join:', error)
        this.joinLookupError = true
      } finally {
        this.isCheckingJoinable = false
      }
    },

    // The signed-in user's current email, fresh from the session: the dashboard bootstrap can be stale after an
    // email change, while the lookup and the verification email use the server's current address.
    async loadUserEmail() {
      this.isLoadingEmail = true
      try {
        const result = await authClient.getSession()
        const email = result?.data?.user?.email || ''
        this.userEmail = email
        this.userEmailError = !email
      } catch {
        this.userEmailError = true
      } finally {
        this.isLoadingEmail = false
      }
    },

    async createWorkspace() {
      if (!this.canSubmitStepOne) return

      this.isCreatingOrg = true
      this.createOrgError = ''

      try {
        // Retrying after a failed project step must not create the workspace twice.
        if (!this.createdOrgId) {
          const result = await authClient.organization.create({
            name: this.orgName.trim(),
            slug: this.orgSlug.trim(),
          })

          if (result.error) {
            this.createOrgError = result.error.message || 'Failed to create workspace'
            return
          }

          this.createdOrgId = result.data?.id || null
          this.createdOrgName = this.orgName.trim()
          this.createdOrgSlug = this.orgSlug.trim()

          // Set the new org as active
          if (this.createdOrgId) {
            await authClient.organization.setActive({
              organizationId: this.createdOrgId,
            })
            clearDashboardBootstrapCache()
          }
        }

        this.currentStep = 1
      } catch (error) {
        const detail = error?.statusMessage || error?.data?.statusMessage || error?.message
        this.createOrgError = detail || 'An unexpected error occurred'
        console.error('Error creating workspace:', error)
      } finally {
        this.isCreatingOrg = false
      }
    },

    // The workspace exists by now, so going back only edits the project name (the first step's project-only form).
    backToProjectName() {
      this.projectOnly = true
      this.currentStep = 0
    },

    async createFirstProject() {
      if (this.isCreatingProject) return
      this.isCreatingProject = true
      this.createProjectError = ''
      try {
        // Retrying after a failed activation must not create the project twice.
        if (!this.createdProjectId) {
          const projectResponse = await $fetch('/api/projects', {
            method: 'POST',
            body: {
              name: this.projectName.trim(),
              tools: this.projectTools,
              // Without a public-site tool there is nothing public yet: start private, and ask again when one is on.
              isPublic: hasPublicSiteTool(projectModulesFromTools(this.projectTools)) && this.projectIsPublic,
            },
          })
          this.createdProjectId = projectResponse?.data?.project?.id || null
        }
        if (this.createdProjectId) {
          await $fetch('/api/projects/active', { method: 'POST', body: { projectId: this.createdProjectId } })
        }
        clearDashboardBootstrapCache()
        if (import.meta.client) {
          window.dispatchEvent(
            new CustomEvent('veerify:active-project-changed', { detail: { projectId: this.createdProjectId } })
          )
        }
        this.currentStep = 2
      } catch (error) {
        const detail = error?.data?.statusMessage || error?.statusMessage || error?.message
        this.createProjectError = `Your workspace is ready, but the project could not be created: ${detail || 'unexpected error'}. Try again.`
        console.error('Error creating project:', error)
      } finally {
        this.isCreatingProject = false
      }
    },

    async joinWorkspace() {
      if (!this.joinableWorkspace || this.joinableWorkspace.isFull || this.isJoining) return
      this.isJoining = true
      this.joinError = ''
      try {
        const response = await $fetch('/api/onboarding/join', {
          method: 'POST',
          body: { slug: this.joinableWorkspace.slug },
        })
        // The join is committed; switching again covers an activation that failed on the server.
        const organizationId = response?.data?.organization?.id || this.joinableWorkspace.id
        await $fetch('/api/organizations/active', { method: 'POST', body: { organizationId } }).catch(() => null)
        clearDashboardBootstrapCache()
        await navigateTo('/dashboard')
      } catch (error) {
        this.joinError =
          error?.data?.statusMessage || error?.statusMessage || error?.data?.message || 'Could not join this workspace'
        console.error('Error joining workspace:', error)
      } finally {
        this.isJoining = false
      }
    },

    async resendVerification() {
      if (!this.userEmail || this.isResending) return
      this.isResending = true
      try {
        const result = await authClient.sendVerificationEmail({ email: this.userEmail, callbackURL: '/onboarding' })
        if (result?.error) throw result.error
        toast.success('Verification email sent')
      } catch (error) {
        toast.error(error?.message || 'Could not send the verification email')
      } finally {
        this.isResending = false
      }
    },

    addInviteField() {
      if (this.inviteEmails.length < 5) {
        this.inviteEmails.push('')
      }
    },

    removeInviteField(index) {
      this.inviteEmails.splice(index, 1)
    },

    async sendInvitations() {
      if (!this.createdOrgId) return

      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
      const validEmails = this.inviteEmails.map((e) => e.trim()).filter((e) => emailRegex.test(e))

      if (validEmails.length === 0) return

      this.isInviting = true
      this.inviteError = ''
      this.inviteSuccess = ''

      try {
        let successCount = 0
        const errors = []

        for (const email of validEmails) {
          try {
            await $fetch('/api/organizations/invite', {
              method: 'POST',
              body: {
                organizationId: this.createdOrgId,
                email,
                role: 'member',
              },
            })
            successCount++
          } catch (error) {
            const statusMessage =
              error?.statusMessage || error?.data?.statusMessage || error?.message || 'Failed to send'
            const steps = error?.data?.data?.recommendedSteps
            const detail = steps ? ` — ${steps[0]}` : ''
            errors.push(`${email}: ${statusMessage}${detail}`)
          }
        }

        if (successCount > 0) {
          this.inviteSuccess = `${successCount} invitation${successCount > 1 ? 's' : ''} sent successfully!`
        }

        if (errors.length > 0) {
          this.inviteError = errors.join(', ')
        }

        // Move to next step after a brief delay to show success
        if (successCount > 0) {
          setTimeout(() => {
            this.currentStep = 3
          }, 1500)
        }
      } catch (error) {
        this.inviteError = error?.statusMessage || error?.message || 'Failed to send invitations'
        console.error('Error sending invitations:', error)
      } finally {
        this.isInviting = false
      }
    },

    skipInvitations() {
      this.currentStep = 3
    },

    async goToDashboard() {
      await navigateTo('/dashboard')
    },
  },
}
</script>
