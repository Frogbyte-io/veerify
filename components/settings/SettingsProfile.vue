<template>
  <div class="space-y-6">
    <SettingsSection
      title="Profile Information"
      description="Update your account profile information and email address."
      padded
    >
      <!-- Loading state -->
      <div v-if="isLoading" class="space-y-4">
        <div class="flex items-center gap-3">
          <Skeleton class="h-12 w-12 rounded-full" />
          <Skeleton class="h-8 w-40" />
        </div>
        <div class="space-y-2">
          <Skeleton class="h-4 w-20" />
          <Skeleton class="h-8 w-full" />
        </div>
        <div class="space-y-2">
          <Skeleton class="h-4 w-24" />
          <Skeleton class="h-8 w-full" />
        </div>
      </div>

      <!-- Error state -->
      <div v-else-if="!user" class="py-6 text-center">
        <p class="text-sm text-muted-foreground">Unable to load profile information</p>
        <Button variant="outline" class="mt-3" @click="loadProfile"> Try Again </Button>
      </div>

      <!-- Profile form -->
      <form v-else id="settings-profile-form" @submit.prevent="handleSubmit">
        <FieldGroup>
          <Field>
            <FieldLabel for="avatar-file"> Avatar </FieldLabel>
            <div class="flex flex-wrap items-center gap-3" data-testid="settings-avatar">
              <Avatar class="h-12 w-12">
                <AvatarImage v-if="avatarUrl" :src="avatarUrl" :alt="user.name" />
                <AvatarFallback>{{ initials }}</AvatarFallback>
              </Avatar>
              <input
                id="avatar-file"
                ref="avatarInput"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                class="hidden"
                data-testid="settings-avatar-input"
                @change="onAvatarFile"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                :disabled="avatarControlsDisabled"
                data-testid="settings-avatar-upload"
                @click="$refs.avatarInput.click()"
              >
                <Icon
                  :name="avatarBusy === 'upload' ? 'lucide:loader-2' : 'lucide:upload'"
                  :class="['h-4 w-4', avatarBusy === 'upload' && 'animate-spin']"
                />
                {{ hasPhoto ? 'Change photo' : 'Upload photo' }}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                :disabled="avatarControlsDisabled"
                data-testid="settings-avatar-critter"
                @click="critterPickerOpen = true"
              >
                <Icon name="lucide:shuffle" class="h-4 w-4" />
                Pick a critter
              </Button>
              <Button
                v-if="hasPhoto"
                type="button"
                variant="ghost"
                size="sm"
                :disabled="avatarControlsDisabled"
                data-testid="settings-avatar-remove"
                @click="removeAvatar"
              >
                <Icon
                  :name="avatarBusy === 'remove' ? 'lucide:loader-2' : 'lucide:trash-2'"
                  :class="['h-4 w-4', avatarBusy === 'remove' && 'animate-spin']"
                />
                Remove photo
              </Button>
            </div>
            <SettingsCritterPicker
              v-model:open="critterPickerOpen"
              :current-image="avatarUrl"
              @saved="onAvatarChanged"
            />
            <FieldDescription>
              A critter, or a JPEG, PNG or WebP photo up to 2 MB. Shown to people in your workspaces.
            </FieldDescription>
          </Field>

          <Field :data-invalid="fieldErrors.name ? 'true' : undefined">
            <FieldLabel for="name"> Full Name </FieldLabel>
            <Input
              id="name"
              v-model="formData.name"
              type="text"
              placeholder="Enter your full name"
              required
              :disabled="isSaving"
              :aria-invalid="fieldErrors.name ? 'true' : undefined"
              @input="clearFieldError('name')"
            />
            <FieldError v-if="fieldErrors.name">
              {{ fieldErrors.name }}
            </FieldError>
          </Field>

          <Field :data-invalid="fieldErrors.email ? 'true' : undefined">
            <FieldLabel for="email"> Email Address </FieldLabel>
            <Input
              id="email"
              v-model="formData.email"
              type="email"
              placeholder="Enter your email address"
              required
              :disabled="isSaving"
              :aria-invalid="fieldErrors.email ? 'true' : undefined"
              @input="clearFieldError('email')"
            />
            <FieldError v-if="fieldErrors.email">
              {{ fieldErrors.email }}
            </FieldError>
            <div
              v-else-if="verificationNotice"
              role="status"
              class="flex items-start gap-2 rounded-md bg-muted px-3 py-2 text-[13px]"
            >
              <Icon name="lucide:mail-check" class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <span>{{ verificationNotice }}</span>
            </div>
          </Field>
        </FieldGroup>
      </form>

      <template v-if="!isLoading && user" #footer>
        <Button type="button" variant="outline" :disabled="isSaving || !hasChanges" @click="resetForm"> Reset </Button>
        <Button type="submit" form="settings-profile-form" :disabled="isSaving || !hasChanges">
          <template v-if="isSaving">
            <Icon name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            Saving...
          </template>
          <template v-else> Save Changes </template>
        </Button>
      </template>
    </SettingsSection>

    <SettingsSection v-if="hasLegalPages" title="Delete account">
      <SettingsRow
        label="Delete your account"
        description="See what is deleted and what stays, and send us the request."
        stack
      >
        <Button as-child variant="outline" size="sm" data-testid="settings-delete-account">
          <NuxtLink to="/delete-account">Delete account</NuxtLink>
        </Button>
      </SettingsRow>
    </SettingsSection>
  </div>
</template>

<script>
import { authClient } from '~/lib/auth-client'
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'
import { hasLegalPages } from '~/lib/legal'
import { parseCritterAvatarUrl } from '~/lib/critter-avatar'
import { announceUserImage, avatarFileProblem, deleteUserAvatar, uploadUserAvatar } from '~/lib/user-avatar'

export default {
  name: 'SettingsProfile',

  data() {
    return {
      session: null,
      isPending: true,
      formData: {
        name: '',
        email: '',
      },
      originalData: {
        name: '',
        email: '',
      },
      fieldErrors: {
        name: '',
        email: '',
      },
      isSaving: false,
      /** `upload` or `remove` while the avatar changes, else null; saved by itself, not with Save Changes. */
      avatarBusy: null,
      /** The avatar after a change here, until the session reports it (`undefined`: the session's). */
      avatarOverride: undefined,
      critterPickerOpen: false,
      // Shown after an email change until the page is reloaded: the new address needs verifying.
      verificationNotice: '',
    }
  },

  computed: {
    hasLegalPages() {
      return hasLegalPages(useRuntimeConfig().public.dashboardDomain)
    },
    user() {
      return this.session?.user || null
    },

    avatarUrl() {
      return this.avatarOverride !== undefined ? this.avatarOverride : this.user?.image || null
    },

    /**
     * The avatar buttons are off only while an upload or removal runs. Always a boolean: an empty
     * string would count as `disabled` (#297).
     */
    avatarControlsDisabled() {
      return Boolean(this.avatarBusy)
    },

    /** A photo (uploaded or from GitHub) rather than a critter: only a photo can be removed. */
    hasPhoto() {
      return Boolean(this.avatarUrl) && !parseCritterAvatarUrl(this.avatarUrl)
    },

    initials() {
      return (this.user?.name || this.user?.email || '?')
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0])
        .join('')
        .toUpperCase()
    },

    isLoading() {
      return this.isPending
    },

    hasChanges() {
      return this.formData.name !== this.originalData.name || this.formData.email !== this.originalData.email
    },
  },

  async mounted() {
    await this.loadProfile()
  },

  methods: {
    async loadProfile() {
      try {
        this.isPending = true

        const { data: session, isPending } = await authClient.useSession(useFetch)
        this.session = session.value
        this.isPending = isPending.value

        if (this.session?.user) {
          this.formData = {
            name: this.session.user.name || '',
            email: this.session.user.email || '',
          }
          this.originalData = { ...this.formData }
        }

        // Watch for changes
        watch(session, (newSession) => {
          this.session = newSession
          // The session now reports the avatar itself (also a change made in another tab).
          this.avatarOverride = undefined
          if (newSession?.user) {
            this.formData = {
              name: newSession.user.name || '',
              email: newSession.user.email || '',
            }
            this.originalData = { ...this.formData }
          }
        })

        watch(isPending, (newPending) => {
          this.isPending = newPending
        })
      } catch (error) {
        console.error('Error loading profile:', error)
        toast.error('Failed to load profile information')
        this.isPending = false
      }
    },

    validateForm() {
      let isValid = true
      this.fieldErrors = { name: '', email: '' }

      // Validate name
      if (!this.formData.name.trim()) {
        this.fieldErrors.name = 'Name is required'
        isValid = false
      }

      // Validate email
      if (!this.formData.email.trim()) {
        this.fieldErrors.email = 'Email is required'
        isValid = false
      } else {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
        if (!emailRegex.test(this.formData.email)) {
          this.fieldErrors.email = 'Please enter a valid email address'
          isValid = false
        }
      }

      return isValid
    },

    clearFieldError(field) {
      this.fieldErrors[field] = ''
    },

    clearAllErrors() {
      this.fieldErrors = { name: '', email: '' }
    },

    async handleSubmit() {
      try {
        this.isSaving = true
        this.clearAllErrors()

        // Validate form
        if (!this.validateForm()) {
          // Show toast for first error found
          const firstError = this.fieldErrors.name || this.fieldErrors.email
          if (firstError) {
            toast.error(firstError)
          }
          return
        }

        // Submit update
        const response = await $fetch('/api/user/profile', {
          method: 'PUT',
          body: {
            name: this.formData.name.trim(),
            email: this.formData.email.trim(),
          },
        })

        if (response.success) {
          const newEmail = this.formData.email.trim()
          const emailChanged = newEmail.toLowerCase() !== this.originalData.email.trim().toLowerCase()
          if (emailChanged && response.user?.emailVerified === false) {
            this.verificationNotice = `We sent a verification link to ${newEmail}. Check your inbox and follow the link to verify your new email address.`
            toast.success('Profile updated. Check your inbox to verify your new email address.')
          } else {
            toast.success('Profile updated successfully')
          }
          this.originalData = { ...this.formData }
        }
      } catch (error) {
        console.error('Error updating profile:', error)

        let errorMessage = 'Failed to update profile. Please try again.'

        if (error.data?.statusMessage) {
          errorMessage = error.data.statusMessage

          // Handle specific field errors from server
          if (errorMessage.includes('email')) {
            this.fieldErrors.email = errorMessage
          } else if (errorMessage.includes('name')) {
            this.fieldErrors.name = errorMessage
          }
        } else if (error.statusMessage) {
          errorMessage = error.statusMessage
        }

        toast.error(errorMessage)
      } finally {
        this.isSaving = false
      }
    },

    async onAvatarFile(event) {
      const file = event?.target?.files?.[0]
      if (event?.target) event.target.value = ''
      // The Avatar label opens the picker too, past the disabled buttons.
      if (!file || this.avatarBusy) return
      const problem = avatarFileProblem(file)
      if (problem) {
        toast.error(problem)
        return
      }
      this.avatarBusy = 'upload'
      try {
        this.onAvatarChanged(await uploadUserAvatar(file))
        toast.success('Avatar updated')
      } catch (error) {
        toast.error(apiErrorMessage(error, 'Could not update your avatar'))
      } finally {
        this.avatarBusy = null
      }
    },

    onAvatarChanged(image) {
      this.avatarOverride = image
      announceUserImage(image)
    },

    async removeAvatar() {
      this.avatarBusy = 'remove'
      try {
        this.onAvatarChanged(await deleteUserAvatar())
        toast.success('Photo removed')
      } catch (error) {
        toast.error(apiErrorMessage(error, 'Could not remove your avatar'))
      } finally {
        this.avatarBusy = null
      }
    },

    resetForm() {
      this.formData = { ...this.originalData }
      this.clearAllErrors()
    },
  },
}
</script>
