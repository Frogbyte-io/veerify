<template>
  <SettingsSection title="Security" description="Manage your account security and authentication settings.">
    <p class="px-4 pt-4 text-sm text-muted-foreground" data-testid="security-connected-accounts-moved">
      Connected accounts moved to
      <NuxtLink to="/settings?tab=integrations" class="underline underline-offset-4">Integrations</NuxtLink>.
    </p>

    <!-- No password yet (signed up with GitHub): reset-password creates one -->
    <div v-if="hasPassword === false" class="p-4" data-testid="security-set-password">
      <h3 class="mb-1 text-sm font-medium">Password</h3>
      <p class="mb-3 text-sm text-muted-foreground">
        You sign in with GitHub and have no password yet. We email {{ user?.email }} a link to set one.
      </p>
      <Button variant="outline" :disabled="isSendingPasswordLink || passwordLinkSent" @click="sendSetPasswordLink">
        <Icon v-if="isSendingPasswordLink" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
        {{ passwordLinkSent ? 'Link sent' : 'Email me a link to set a password' }}
      </Button>
    </div>

    <!-- Password Change Section -->
    <div v-else class="p-4">
      <h3 class="mb-3 text-sm font-medium">Change Password</h3>
      <form class="space-y-4" @submit.prevent="handlePasswordChange">
        <FieldGroup>
          <Field>
            <FieldLabel for="currentPassword">Current Password</FieldLabel>
            <Input
              id="currentPassword"
              v-model="passwordForm.currentPassword"
              type="password"
              :disabled="isChangingPassword"
              placeholder="Enter your current password"
              required
            />
          </Field>
          <Field>
            <FieldLabel for="newPassword">New Password</FieldLabel>
            <Input
              id="newPassword"
              v-model="passwordForm.newPassword"
              type="password"
              :disabled="isChangingPassword"
              placeholder="Enter your new password"
              required
            />
          </Field>
          <Field>
            <FieldLabel for="confirmPassword">Confirm New Password</FieldLabel>
            <Input
              id="confirmPassword"
              v-model="passwordForm.confirmPassword"
              type="password"
              :disabled="isChangingPassword"
              placeholder="Confirm your new password"
              required
            />
          </Field>
        </FieldGroup>

        <!-- Password Error Display -->
        <div
          v-if="passwordError"
          class="flex items-center gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive"
        >
          <Icon name="lucide:alert-circle" class="h-4 w-4 shrink-0" />
          <span>{{ passwordError }}</span>
        </div>

        <Button type="submit" :disabled="isChangingPassword || !isPasswordFormValid">
          <Icon v-if="isChangingPassword" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
          <Icon v-else name="lucide:key" class="h-4 w-4" />
          {{ isChangingPassword ? 'Updating Password...' : 'Update Password' }}
        </Button>
      </form>
    </div>

    <!-- Two-Factor Authentication Section -->
    <div class="divide-y">
      <div class="px-4 pt-4 pb-3">
        <h3 class="mb-3 text-sm font-medium">Two-Factor Authentication</h3>

        <!-- 2FA Status -->
        <div data-testid="security-2fa-status-card" class="flex items-center justify-between gap-3">
          <div class="flex items-start gap-3">
            <Icon
              data-testid="security-2fa-status-icon"
              :name="user?.twoFactorEnabled ? 'lucide:shield-check' : 'lucide:shield'"
              class="mt-0.5 h-4 w-4 shrink-0"
              :class="user?.twoFactorEnabled ? 'text-success' : 'text-muted-foreground'"
            />
            <div class="space-y-0.5">
              <p class="text-sm font-medium">
                Two-Factor Authentication {{ user?.twoFactorEnabled ? 'Enabled' : 'Disabled' }}
              </p>
              <p class="text-[13px] text-muted-foreground">
                {{
                  user?.twoFactorEnabled
                    ? 'Your account is secured with 2FA'
                    : 'Add an extra layer of security to your account'
                }}
              </p>
            </div>
          </div>
          <Badge :variant="user?.twoFactorEnabled ? 'success' : 'muted'">
            {{ user?.twoFactorEnabled ? 'Active' : 'Inactive' }}
          </Badge>
        </div>
      </div>

      <!-- 2FA Actions -->
      <template v-if="!user?.twoFactorEnabled">
        <!-- Tinted row: its divider takes the primary tint too -->
        <div
          data-testid="security-2fa-enable-callout"
          class="flex items-start gap-3 border-primary/20 bg-primary/10 px-4 py-3"
        >
          <Icon
            data-testid="security-2fa-enable-callout-icon"
            name="lucide:shield-plus"
            class="mt-0.5 h-4 w-4 shrink-0 text-primary"
          />
          <div class="space-y-0.5">
            <h4 class="text-sm font-medium text-foreground">Enable Two-Factor Authentication</h4>
            <p class="text-[13px] text-muted-foreground">
              Use an authenticator app like Google Authenticator or Authy to generate time-based codes for enhanced
              security.
            </p>
          </div>
        </div>

        <!-- Enable 2FA Form -->
        <form class="space-y-4 p-4" @submit.prevent="handleEnable2FA">
          <Field>
            <FieldLabel for="enable2faPassword">Confirm Password</FieldLabel>
            <Input
              id="enable2faPassword"
              v-model="twoFactorForm.password"
              type="password"
              :disabled="isEnabling2FA"
              placeholder="Enter your password to enable 2FA"
              required
            />
          </Field>

          <!-- 2FA Error Display -->
          <div
            v-if="twoFactorError"
            class="flex items-center gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive"
          >
            <Icon name="lucide:alert-circle" class="h-4 w-4 shrink-0" />
            <span>{{ twoFactorError }}</span>
          </div>

          <Button type="submit" :disabled="isEnabling2FA || !twoFactorForm.password">
            <Icon v-if="isEnabling2FA" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
            <Icon v-else name="lucide:shield-plus" class="h-4 w-4" />
            {{ isEnabling2FA ? 'Setting up 2FA...' : 'Enable 2FA' }}
          </Button>
        </form>
      </template>

      <!-- 2FA QR Code Setup -->
      <div v-if="showQRSetup" class="space-y-4 bg-muted/30 p-4">
        <h4 class="text-sm font-medium">Set up your authenticator app</h4>
        <ol class="space-y-1.5 text-sm text-muted-foreground">
          <li class="flex gap-2">
            <span class="font-medium text-primary">1.</span>
            Download an authenticator app like Google Authenticator or Authy
          </li>
          <li class="flex gap-2">
            <span class="font-medium text-primary">2.</span>
            Scan the QR code below with your authenticator app
          </li>
          <li class="flex gap-2">
            <span class="font-medium text-primary">3.</span>
            Enter the 6-digit code from your app to complete setup
          </li>
        </ol>

        <!-- QR Code Display -->
        <div v-if="qrCodeData" class="flex flex-col items-center gap-2">
          <!-- QR codes need a white quiet zone in both themes -->
          <div class="rounded-md border bg-white p-3">
            <canvas ref="qrCanvas" class="h-48 w-48" />
          </div>
          <p class="max-w-sm text-center text-xs text-muted-foreground">
            Scan this QR code with your authenticator app
          </p>
        </div>

        <!-- TOTP Verification -->
        <form class="space-y-4" @submit.prevent="handleVerifyTOTP">
          <Field>
            <FieldLabel for="totpCode">Enter verification code</FieldLabel>
            <Input
              id="totpCode"
              v-model="totpVerificationCode"
              type="text"
              :disabled="isVerifyingTOTP"
              placeholder="000000"
              maxlength="6"
              pattern="[0-9]{6}"
              required
              class="bg-background"
            />
          </Field>

          <div class="flex gap-2">
            <Button type="submit" :disabled="isVerifyingTOTP || !totpVerificationCode">
              <Icon v-if="isVerifyingTOTP" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
              <Icon v-else name="lucide:check" class="h-4 w-4" />
              {{ isVerifyingTOTP ? 'Verifying...' : 'Verify & Complete Setup' }}
            </Button>
            <Button type="button" variant="outline" :disabled="isVerifyingTOTP" @click="cancelQRSetup"> Cancel </Button>
          </div>
        </form>
      </div>

      <!-- 2FA Management (when enabled) -->
      <div v-if="user?.twoFactorEnabled && !showQRSetup" class="flex flex-wrap gap-2 px-4 py-3">
        <Button variant="outline" :disabled="isLoadingBackupCodes" @click="handleViewBackupCodes">
          <Icon v-if="isLoadingBackupCodes" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
          <Icon v-else name="lucide:download" class="h-4 w-4" />
          View Backup Codes
        </Button>
        <Button variant="destructive" :disabled="isDisabling2FA" @click="handleDisable2FA">
          <Icon v-if="isDisabling2FA" name="lucide:loader-2" class="h-4 w-4 animate-spin" />
          <Icon v-else name="lucide:shield-off" class="h-4 w-4" />
          Disable 2FA
        </Button>
      </div>
    </div>

    <!-- Backup Codes Dialog -->
    <Dialog v-model:open="showBackupCodesDialog">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle class="flex items-center gap-2">
            <Icon name="lucide:shield-check" class="h-5 w-5" />
            Backup Recovery Codes
          </DialogTitle>
          <DialogDescription>
            Save these codes securely. Each code can only be used once to recover your account if you lose access to
            your authenticator app.
          </DialogDescription>
        </DialogHeader>

        <div class="space-y-4">
          <div class="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-md bg-muted p-3 font-mono text-sm">
            <div v-for="(code, index) in displayBackupCodes" :key="index" class="px-1">
              {{ code }}
            </div>
          </div>

          <div class="flex items-start gap-2 rounded-md bg-warning/10 px-3 py-2.5 text-warning">
            <Icon name="lucide:triangle-alert" class="mt-0.5 h-4 w-4 shrink-0" />
            <div class="text-sm">
              <p class="font-medium">Important:</p>
              <ul class="mt-1 space-y-1 text-xs">
                <li>• Store these codes in a secure location</li>
                <li>• Each code can only be used once</li>
                <li>• Generate new codes if you lose these</li>
              </ul>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" @click="copyBackupCodes">
            <Icon name="lucide:copy" class="h-4 w-4" />
            Copy Codes
          </Button>
          <Button @click="showBackupCodesDialog = false">
            <Icon name="lucide:check" class="h-4 w-4" />
            I've Saved Them
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </SettingsSection>
</template>

<script>
import { authClient } from '~/lib/auth-client'
import { toast } from 'vue-sonner'
import QRCode from 'qrcode'

export default {
  name: 'SettingsSecurity',
  data() {
    return {
      // Session and user data
      user: null,

      // Password change form
      passwordForm: {
        currentPassword: '',
        newPassword: '',
        confirmPassword: '',
      },
      isChangingPassword: false,
      passwordError: null,
      // false when the user has no password login (signed up with GitHub); null until known
      hasPassword: null,
      isSendingPasswordLink: false,
      passwordLinkSent: false,

      // Two-factor authentication
      twoFactorForm: {
        password: '',
      },
      isEnabling2FA: false,
      isDisabling2FA: false,
      isVerifyingTOTP: false,
      isLoadingBackupCodes: false,
      twoFactorError: null,

      // QR Code setup
      showQRSetup: false,
      qrCodeData: null,
      totpVerificationCode: '',

      // Backup codes
      backupCodes: [],
      displayBackupCodes: [],
      showBackupCodesDialog: false,
    }
  },

  computed: {
    isPasswordFormValid() {
      return (
        this.passwordForm.currentPassword &&
        this.passwordForm.newPassword &&
        this.passwordForm.confirmPassword &&
        this.passwordForm.newPassword === this.passwordForm.confirmPassword &&
        this.passwordForm.newPassword.length >= 8
      )
    },
  },

  async mounted() {
    await Promise.all([this.loadUserSession(), this.loadSignInMethods()])
  },

  methods: {
    async loadSignInMethods() {
      try {
        const { data } = await authClient.listAccounts()
        if (data) this.hasPassword = data.some((item) => item.providerId === 'credential')
      } catch {
        // Keep the change-password form; it reports its own errors.
      }
    },

    async sendSetPasswordLink() {
      if (!this.user?.email) return
      this.isSendingPasswordLink = true
      try {
        const result = await authClient.requestPasswordReset({ email: this.user.email, redirectTo: '/reset-password' })
        if (result?.error) throw new Error(result.error.message || 'Could not send the link')
        this.passwordLinkSent = true
        toast.success(`We sent a link to ${this.user.email}.`)
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Could not send the link')
      } finally {
        this.isSendingPasswordLink = false
      }
    },

    async loadUserSession() {
      try {
        const { data: session } = await authClient.useSession(useFetch)
        this.user = session.value?.user || null
      } catch (error) {
        console.error('Failed to load user session:', error)
        toast.error('Failed to load user information')
      }
    },

    async handlePasswordChange() {
      if (!this.isPasswordFormValid) return

      this.isChangingPassword = true
      this.passwordError = null

      try {
        await authClient.changePassword({
          currentPassword: this.passwordForm.currentPassword,
          newPassword: this.passwordForm.newPassword,
          revokeOtherSessions: true,
        })

        // Reset form
        this.passwordForm = {
          currentPassword: '',
          newPassword: '',
          confirmPassword: '',
        }

        toast.success('Password updated successfully! You have been signed out of other devices.')
      } catch (error) {
        this.passwordError = error.message || 'Failed to update password. Please try again.'
        toast.error('Failed to update password')
      } finally {
        this.isChangingPassword = false
      }
    },

    async handleEnable2FA() {
      if (!this.twoFactorForm.password) return

      this.isEnabling2FA = true
      this.twoFactorError = null

      try {
        const { data } = await authClient.twoFactor.enable({
          password: this.twoFactorForm.password,
        })

        if (data?.totpURI) {
          this.qrCodeData = data.totpURI
          this.backupCodes = data.backupCodes || []
          this.showQRSetup = true
          await this.generateQRCode(data.totpURI)
          toast.success('2FA setup initiated. Please scan the QR code with your authenticator app.')
        }
      } catch (error) {
        this.twoFactorError = error.message || 'Failed to enable 2FA. Please try again.'
        toast.error('Failed to enable 2FA')
      } finally {
        this.isEnabling2FA = false
      }
    },

    async handleVerifyTOTP() {
      if (!this.totpVerificationCode) return

      this.isVerifyingTOTP = true
      this.twoFactorError = null

      try {
        await authClient.twoFactor.verifyTotp({
          code: this.totpVerificationCode,
        })

        // Refresh user data
        await this.loadUserSession()

        // Reset form and hide QR setup
        this.totpVerificationCode = ''
        this.showQRSetup = false
        this.twoFactorForm.password = ''

        // Show backup codes if available
        if (this.backupCodes.length > 0) {
          this.displayBackupCodes = this.backupCodes
          this.showBackupCodesDialog = true
        }

        toast.success('Two-factor authentication enabled successfully!')
      } catch (error) {
        this.twoFactorError = error.message || 'Invalid verification code. Please try again.'
        toast.error('Invalid verification code')
      } finally {
        this.isVerifyingTOTP = false
      }
    },

    async handleDisable2FA() {
      const password = prompt('Please enter your password to disable 2FA:')
      if (!password) return

      this.isDisabling2FA = true

      try {
        await authClient.twoFactor.disable({
          password,
        })

        // Refresh user data
        await this.loadUserSession()

        toast.success('Two-factor authentication disabled successfully')
      } catch (error) {
        const errorMessage = error.message || 'Failed to disable 2FA. Please try again.'
        toast.error(errorMessage)
      } finally {
        this.isDisabling2FA = false
      }
    },

    async handleViewBackupCodes() {
      this.isLoadingBackupCodes = true

      try {
        const password = prompt('Please enter your password to view backup codes:')
        if (!password) {
          this.isLoadingBackupCodes = false
          return
        }

        const { data } = await authClient.twoFactor.generateBackupCodes({
          password,
        })

        if (data?.backupCodes) {
          this.displayBackupCodes = data.backupCodes
          this.showBackupCodesDialog = true
        }
      } catch (error) {
        toast.error(error.message || 'Failed to generate backup codes')
      } finally {
        this.isLoadingBackupCodes = false
      }
    },

    async copyBackupCodes() {
      if (!import.meta.client || !this.displayBackupCodes.length) return

      try {
        const codesText = this.displayBackupCodes.join('\n')
        await navigator.clipboard.writeText(codesText)
        toast.success('Backup codes copied to clipboard')
      } catch (_error) {
        toast.error('Failed to copy backup codes')
      }
    },

    cancelQRSetup() {
      this.showQRSetup = false
      this.qrCodeData = null
      this.totpVerificationCode = ''
      this.twoFactorForm.password = ''
      toast.info('2FA setup cancelled')
    },

    async generateQRCode(uri) {
      if (!import.meta.client || !this.$refs.qrCanvas) return

      try {
        const canvas = this.$refs.qrCanvas
        await QRCode.toCanvas(canvas, uri, {
          width: 192,
          margin: 2,
          color: {
            dark: '#000000',
            light: '#FFFFFF',
          },
        })
      } catch (error) {
        console.error('Failed to generate QR code:', error)
        toast.error('Failed to generate QR code')
      }
    },
  },
}
</script>
