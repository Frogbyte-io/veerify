<template>
  <Dialog :open="Boolean(macro)" @update:open="(open) => !open && $emit('close')">
    <DialogContent class="max-h-[90svh] overflow-y-auto sm:max-w-lg" data-testid="support-macro-send-dialog">
      <DialogHeader>
        <DialogTitle>{{ title }}</DialogTitle>
        <DialogDescription>
          {{ macro?.name }}: this reply is emailed in {{ countLabel }}, each to its own customer.
        </DialogDescription>
      </DialogHeader>
      <p
        class="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-md bg-muted/50 px-3 py-2.5 text-sm"
        data-testid="support-macro-send-text"
      >
        {{ preview }}
      </p>
      <p v-if="unnamed" class="text-[13px] text-warning" data-testid="support-macro-send-unnamed">
        {{ unnamed === 1 ? '1 customer has' : `${unnamed} customers have` }} no name: it is left out of their email.
      </p>
      <p v-if="summary" class="text-[13px] text-muted-foreground" data-testid="support-macro-send-changes">
        When the emails go out: {{ summary }}
      </p>
      <DialogFooter>
        <Button variant="outline" @click="$emit('close')">Cancel</Button>
        <Button data-testid="support-macro-send-confirm" @click="$emit('confirm')">
          <Icon name="lucide:send" class="h-4 w-4" />
          Send {{ conversations.length === 1 ? '1 email' : `${conversations.length} emails` }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script>
import { conversationCount } from '~/lib/support-bulk'
import { substituteCannedResponse } from '~/lib/support-canned-responses'
import { supportMacroSummary } from '~/lib/support-macros'

/** Asked before a macro emails several customers at once (#41). */
export default {
  name: 'SupportMacroSendDialog',

  props: {
    macro: { type: Object, default: null },
    conversations: { type: Array, default: () => [] },
    currentUserName: { type: String, default: '' },
  },

  emits: ['confirm', 'close'],

  computed: {
    customers() {
      return new Set(this.conversations.map((item) => item.contactId)).size
    },
    title() {
      return `Send this reply to ${this.customers === 1 ? '1 customer' : `${this.customers} customers`}?`
    },
    countLabel() {
      return conversationCount(this.conversations.length)
    },
    preview() {
      return substituteCannedResponse(this.macro?.reply || '', {
        contact: { name: '[customer name]' },
        agent: { name: this.currentUserName },
      })
    },
    /** Customers the text cannot greet by name; only those whose contact has loaded are known. */
    unnamed() {
      if (!this.macro?.reply?.includes('{{contact.name}}')) return 0
      const known = this.conversations.filter((item) => item.contact && !item.contact.name)
      return new Set(known.map((item) => item.contactId)).size
    },
    summary() {
      return this.macro ? supportMacroSummary(this.macro) : ''
    },
  },
}
</script>
