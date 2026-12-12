/**
 * Lets a task list ask why and until when tasks wait before they move to Waiting (Stage 12A): `taskActionsMixin` calls
 * `askTaskWaiting(count)` on a bulk change or a board drop into Waiting. The host renders
 * `<TaskWaitingDialog :open="waitingAsk.open" :count="waitingAsk.count" @update:open="onWaitingAskOpen"
 * @confirm="onWaitingAskConfirm" />`.
 */

type WaitingAnswer = { waitingReason: string | null; waitingUntil: string | null }

// Options API mixins have no useful `this` type outside a component.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Host = any

const taskWaitingAskMixin = {
  data() {
    return {
      waitingAsk: { open: false, count: 1 },
      waitingAskResolve: null as ((answer: WaitingAnswer | null) => void) | null,
    }
  },
  beforeUnmount(this: Host) {
    this.settleWaitingAsk(null)
  },
  methods: {
    /** Opens the dialog; resolves with the answer, or null when it is cancelled. */
    askTaskWaiting(this: Host, count: number): Promise<WaitingAnswer | null> {
      this.settleWaitingAsk(null)
      this.waitingAsk = { open: true, count }
      return new Promise((resolve) => {
        this.waitingAskResolve = resolve
      })
    },
    onWaitingAskConfirm(this: Host, answer: WaitingAnswer) {
      this.settleWaitingAsk(answer)
    },
    onWaitingAskOpen(this: Host, open: boolean) {
      this.waitingAsk = { ...this.waitingAsk, open }
      if (!open) this.settleWaitingAsk(null)
    },
    settleWaitingAsk(this: Host, answer: WaitingAnswer | null) {
      const resolve = this.waitingAskResolve
      this.waitingAskResolve = null
      resolve?.(answer)
    },
  },
}

export default taskWaitingAskMixin
