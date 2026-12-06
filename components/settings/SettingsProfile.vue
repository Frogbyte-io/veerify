<template>
  <SettingsSection
    title="Profile Information"
    description="Update your account profile information and email address."
    padded
  >
    <!-- Loading state -->
    <div v-if="isLoading" class="space-y-4">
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
</template>

<script>
import { authClient } from '~/lib/auth-client'
import { toast } from 'vue-sonner'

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
      // Shown after an email change until the page is reloaded: the new address needs verifying.
      verificationNotice: '',
    }
  },

  computed: {
    user() {
      return this.session?.user || null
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

    resetForm() {
      this.formData = { ...this.originalData }
      this.clearAllErrors()
    },
  },
}
</script>
