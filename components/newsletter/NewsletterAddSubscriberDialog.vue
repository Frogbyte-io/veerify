<template>
  <Dialog :open="open" @update:open="(value) => !value && close()">
    <DialogContent class="sm:max-w-[480px]" data-testid="newsletter-add-subscriber">
      <DialogHeader>
        <DialogTitle>Add a subscriber</DialogTitle>
        <DialogDescription>
          They get an email asking them to confirm. Nothing else is sent until they do.
        </DialogDescription>
      </DialogHeader>

      <form class="space-y-4" @submit.prevent="submit">
        <div class="space-y-2">
          <Label for="newsletter-add-email">Email</Label>
          <Input id="newsletter-add-email" v-model="email" type="email" autocomplete="off" required />
        </div>
        <div class="space-y-2">
          <Label for="newsletter-add-name">Name (optional)</Label>
          <Input id="newsletter-add-name" v-model="name" autocomplete="off" />
        </div>
        <fieldset class="space-y-2">
          <legend class="text-sm font-medium">Lists</legend>
          <label v-for="list in lists" :key="list.id" class="flex items-center gap-2 text-sm">
            <input v-model="listIds" type="checkbox" :value="list.id" class="h-4 w-4 rounded border-input" />
            {{ list.name }}
          </label>
        </fieldset>
        <p v-if="error" class="text-sm text-destructive" role="alert">{{ error }}</p>
        <DialogFooter>
          <Button type="button" variant="outline" :disabled="isSaving" @click="close">Cancel</Button>
          <Button type="submit" :disabled="isSaving || !email.trim() || listIds.length === 0">
            <Icon v-if="isSaving" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
            Send confirmation email
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>

<script>
import { toast } from 'vue-sonner'
import { apiErrorMessage } from '~/lib/api-error'

export default {
  name: 'NewsletterAddSubscriberDialog',
  props: {
    open: { type: Boolean, default: false },
    projectSlug: { type: String, required: true },
    lists: { type: Array, default: () => [] },
  },
  emits: ['update:open', 'added'],
  data() {
    return { email: '', name: '', listIds: [], isSaving: false, error: '' }
  },
  watch: {
    open(value) {
      if (!value) return
      this.email = ''
      this.name = ''
      this.error = ''
      this.listIds = this.lists.length === 1 ? [this.lists[0].id] : []
    },
  },
  methods: {
    close() {
      this.$emit('update:open', false)
    },
    async submit() {
      this.isSaving = true
      this.error = ''
      try {
        const response = await $fetch(`/api/projects/${this.projectSlug}/newsletter/subscribers`, {
          method: 'POST',
          body: { email: this.email.trim(), name: this.name.trim() || null, listIds: this.listIds },
        })
        const data = response?.data || {}
        if (data.suppressed) {
          toast.info('This address has opted out of all email from this workspace, so it was not added.')
        } else if (data.confirmationRequired && data.confirmationSent) {
          toast.success('Confirmation email sent')
        } else if (data.confirmationRequired) {
          toast.error('Added, but the confirmation email could not be sent. Try again in 10 minutes.')
        } else if ((data.lists || []).some((list) => list.status === 'pending')) {
          toast.info('Already waiting for confirmation. A new email can be sent after 10 minutes.')
        } else {
          toast.success('Already subscribed')
        }
        this.$emit('added')
        this.close()
      } catch (err) {
        this.error = apiErrorMessage(err, 'Could not add the subscriber. Try again.')
      } finally {
        this.isSaving = false
      }
    },
  },
}
</script>
