<template>
  <PageContainer>
    <PageHeader :title="item?.title || 'Feedback'" :back-to="backTo" :back-label="backLabel">
      <template #actions>
        <Button v-if="canEditFeedback" data-testid="feedback-detail-edit" variant="outline" @click="openEditDialog">
          <Icon name="lucide:pencil" class="mr-2 h-4 w-4" />
          Edit feedback
        </Button>
        <Button
          v-if="canDeleteFeedback"
          data-testid="feedback-detail-delete"
          variant="destructive"
          @click="showDeleteDialog = true"
        >
          <Icon name="lucide:trash-2" class="mr-2 h-4 w-4" />
          Delete feedback
        </Button>
      </template>
    </PageHeader>

    <!-- Same two-column shape as the loaded page -->
    <div v-if="isLoading" class="grid gap-6 xl:grid-cols-[minmax(0,1.8fr)_minmax(300px,0.9fr)]">
      <div class="space-y-5">
        <div class="rounded-lg border bg-card p-4">
          <Skeleton class="mb-4 h-5 w-40" />
          <Skeleton class="h-20 w-full" />
          <Skeleton class="mt-3 h-4 w-[88%]" />
        </div>
        <div class="space-y-3">
          <Skeleton class="h-5 w-32" />
          <div class="divide-y rounded-lg border bg-card">
            <div class="flex gap-3 px-4 py-3">
              <Skeleton class="h-8 w-8 rounded-full" />
              <Skeleton class="h-14 flex-1" />
            </div>
            <div class="flex gap-3 px-4 py-3">
              <Skeleton class="h-8 w-8 rounded-full" />
              <Skeleton class="h-14 flex-1" />
            </div>
          </div>
        </div>
      </div>
      <div class="space-y-5">
        <div class="space-y-3">
          <Skeleton class="h-5 w-24" />
          <div class="divide-y rounded-lg border bg-card">
            <div class="px-4 py-3"><Skeleton class="h-8 w-full" /></div>
            <div class="px-4 py-3"><Skeleton class="h-4 w-full" /></div>
            <div class="px-4 py-3"><Skeleton class="h-4 w-full" /></div>
          </div>
        </div>
        <div class="space-y-3">
          <Skeleton class="h-5 w-20" />
          <div class="divide-y rounded-lg border bg-card">
            <div class="px-4 py-3"><Skeleton class="h-4 w-full" /></div>
            <div class="px-4 py-3"><Skeleton class="h-4 w-full" /></div>
          </div>
        </div>
      </div>
    </div>

    <div v-else-if="error" class="flex flex-col items-center rounded-lg border bg-card px-4 py-10 text-center">
      <Icon name="lucide:alert-circle" class="mb-3 h-8 w-8 text-destructive" />
      <h2 class="text-[15px] font-semibold">Failed to load feedback</h2>
      <p class="mt-1 text-[13px] text-muted-foreground">{{ error }}</p>
      <div class="mt-4 flex flex-wrap gap-2">
        <Button variant="outline" @click="$router.back()">Back</Button>
        <Button @click="loadFeedback">Retry</Button>
      </div>
    </div>

    <div v-else-if="item" data-testid="feedback-detail-page" class="space-y-6">
      <div class="grid gap-6 xl:grid-cols-[minmax(0,1.8fr)_minmax(300px,0.9fr)]">
        <div data-testid="feedback-detail-main" class="min-w-0 space-y-6">
          <section class="overflow-hidden rounded-lg border bg-card">
            <div class="p-4">
              <div class="mb-4 flex flex-wrap gap-1.5">
                <Badge class="border-transparent" :style="statusPillStyle(item.status)">
                  {{ formatStatus(item.status) }}
                </Badge>
                <Badge v-if="item.category" variant="outline">{{ item.category.name }}</Badge>
                <Badge v-if="item.tag" variant="muted">{{ feedbackTypeLabel(item.tag) || item.tag }}</Badge>
                <Badge v-if="item.sourceLabel" variant="muted" class="gap-1">
                  <Icon name="lucide:app-window" class="h-3 w-3" />
                  Added from {{ item.sourceLabel }}
                </Badge>
                <Badge v-if="item.isPinned" variant="outline">Pinned</Badge>
                <Badge v-if="item.isHidden" variant="outline">Hidden</Badge>
                <Badge v-if="item.isLocked" variant="outline">Comments locked</Badge>
              </div>

              <div class="flex flex-col gap-4 sm:flex-row sm:items-start">
                <div class="flex shrink-0 items-center gap-2 sm:w-14 sm:flex-col">
                  <button
                    class="flex h-8 w-8 items-center justify-center rounded-md border transition-colors hover:bg-accent"
                    :class="
                      item.voteType === 'upvote'
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border text-muted-foreground'
                    "
                    :disabled="isVoting"
                    @click="toggleVote('upvote')"
                  >
                    <Icon name="lucide:chevron-up" class="h-4 w-4" />
                  </button>
                  <div class="min-w-[3rem] text-center">
                    <div class="text-lg font-semibold tabular-nums">{{ item.voteCount }}</div>
                    <div class="text-[11px] uppercase tracking-wider text-muted-foreground">Votes</div>
                  </div>
                  <button
                    class="flex h-8 w-8 items-center justify-center rounded-md border transition-colors hover:bg-accent"
                    :class="
                      item.voteType === 'downvote'
                        ? 'border-destructive bg-destructive/10 text-destructive'
                        : 'border-border text-muted-foreground'
                    "
                    :disabled="isVoting"
                    @click="toggleVote('downvote')"
                  >
                    <Icon name="lucide:chevron-down" class="h-4 w-4" />
                  </button>
                </div>

                <div class="min-w-0 flex-1 space-y-4">
                  <!-- Safe: html is produced and sanitised by the server (renderMarkdown allowlist) -->
                  <!-- eslint-disable vue/no-v-html -->
                  <div
                    v-if="item.bodyHtml"
                    class="feedback-detail-prose text-sm leading-6 text-foreground/85"
                    data-testid="feedback-detail-body"
                    v-html="item.bodyHtml"
                  />
                  <!-- eslint-enable vue/no-v-html -->
                  <p
                    v-else-if="item.body"
                    class="whitespace-pre-line text-sm leading-6 text-foreground/85"
                    data-testid="feedback-detail-body"
                  >
                    {{ item.body }}
                  </p>
                  <p v-else class="text-sm italic text-muted-foreground">No description provided.</p>

                  <FeedbackAttachmentList :key="item.id" :feedback-id="item.id" />
                </div>
              </div>
            </div>

            <!-- Metadata: hairline-separated strip, no boxes inside the panel -->
            <dl class="grid gap-x-6 gap-y-3 border-t bg-muted/30 px-4 py-3 sm:grid-cols-2 xl:grid-cols-4">
              <div class="min-w-0">
                <dt class="text-xs text-muted-foreground">Author</dt>
                <dd class="mt-1 flex items-center gap-2">
                  <Avatar class="h-6 w-6">
                    <AvatarImage v-if="item.author?.image" :src="item.author.image" />
                    <AvatarFallback class="text-[10px]">{{ authorInitials }}</AvatarFallback>
                  </Avatar>
                  <div class="min-w-0">
                    <div class="truncate text-sm font-medium">{{ displayAuthorName }}</div>
                    <div class="text-xs text-muted-foreground">
                      {{ item.isOwn ? 'Your submission' : 'Submitted feedback' }}
                    </div>
                  </div>
                </dd>
              </div>
              <div v-if="!hasMultipleProducts" class="min-w-0">
                <dt class="text-xs text-muted-foreground">Project</dt>
                <dd class="mt-1 text-sm font-medium">{{ item.project?.name || 'Unknown' }}</dd>
              </div>
              <div v-else class="min-w-0" data-testid="feedback-detail-product">
                <dt class="text-xs text-muted-foreground">Product</dt>
                <dd class="mt-1">
                  <select
                    v-if="canManageFeedback"
                    :value="item.productId"
                    :disabled="isMovingProduct"
                    data-testid="feedback-detail-product-select"
                    aria-label="Move to product"
                    class="h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
                    @change="moveToProduct($event.target.value)"
                  >
                    <option v-for="p in projectProducts" :key="p.id" :value="p.id">{{ p.name }}</option>
                  </select>
                  <span v-else class="text-sm font-medium">{{ item.product?.name || 'Unknown' }}</span>
                </dd>
              </div>
              <div class="min-w-0">
                <dt class="text-xs text-muted-foreground">Created</dt>
                <dd class="mt-1 text-sm font-medium">{{ formatDate(item.createdAt) }}</dd>
              </div>
              <div class="min-w-0">
                <dt class="text-xs text-muted-foreground">Updated</dt>
                <dd class="mt-1 text-sm font-medium">{{ formatDate(item.updatedAt) }}</dd>
              </div>
              <div v-if="appVersionLabel" class="min-w-0">
                <dt class="text-xs text-muted-foreground">App version</dt>
                <dd class="mt-1 text-sm font-medium">{{ appVersionLabel }}</dd>
              </div>
              <div v-if="osLabel" class="min-w-0">
                <dt class="text-xs text-muted-foreground">OS</dt>
                <dd class="mt-1 text-sm font-medium">{{ osLabel }}</dd>
              </div>
              <div v-if="canManageFeedback && item.linkedConversationCount !== null" class="min-w-0">
                <dt class="text-xs text-muted-foreground">Inbox conversations</dt>
                <dd class="mt-1 flex items-center gap-2 text-sm font-medium">
                  <Icon name="lucide:inbox" class="h-4 w-4 text-muted-foreground" />
                  {{ item.linkedConversationCount }} linked
                </dd>
              </div>
            </dl>
          </section>

          <SettingsSection title="Conversation" description="Public comments and internal notes live here.">
            <template #actions>
              <span class="inline-flex items-center gap-1.5 text-[13px]">
                <Icon name="lucide:message-circle" class="h-4 w-4 text-muted-foreground" />
                <span class="font-medium">{{ comments.length }}</span>
                <span class="text-muted-foreground">comments</span>
              </span>
            </template>

            <div v-if="isCommentsLoading" class="divide-y">
              <div v-for="n in 2" :key="n" class="flex gap-3 px-4 py-3">
                <Skeleton class="h-8 w-8 shrink-0 rounded-full" />
                <div class="flex-1 space-y-2">
                  <Skeleton class="h-4 w-32" />
                  <Skeleton class="h-10 w-full" />
                </div>
              </div>
            </div>
            <div v-else-if="commentsError" class="bg-destructive/5 px-4 py-3">
              <p class="text-sm text-destructive">{{ commentsError }}</p>
              <Button class="mt-3" size="sm" variant="outline" @click="loadComments">Retry comments</Button>
            </div>
            <div v-else-if="comments.length === 0" class="px-4 py-8 text-center">
              <p class="text-sm text-muted-foreground">No comments yet.</p>
            </div>
            <div v-else class="divide-y">
              <article
                v-for="comment in comments"
                :key="comment.id"
                :data-testid="`feedback-detail-comment-${comment.id}`"
                class="px-4 py-3"
                :class="comment.isInternal ? 'bg-warning/8' : ''"
              >
                <div class="flex items-start gap-3">
                  <Avatar class="mt-0.5 h-8 w-8 shrink-0">
                    <AvatarImage v-if="comment.author?.image" :src="comment.author.image" />
                    <AvatarFallback class="text-xs">{{ commentAuthorInitials(comment) }}</AvatarFallback>
                  </Avatar>
                  <div class="min-w-0 flex-1">
                    <div class="flex items-start justify-between gap-3">
                      <div class="min-w-0">
                        <div class="flex flex-wrap items-center gap-2">
                          <span class="truncate text-sm font-medium">{{
                            comment.authorName || comment.author?.name || 'Anonymous'
                          }}</span>
                          <Badge v-if="comment.isInternal" variant="warning">Internal</Badge>
                          <span v-if="comment.isEdited" class="text-xs italic text-muted-foreground">(edited)</span>
                        </div>
                        <div class="mt-0.5 text-xs text-muted-foreground">{{ formatDate(comment.createdAt) }}</div>
                      </div>
                      <div v-if="comment.canEdit || comment.canDelete" class="-mr-2 flex items-center gap-1 self-start">
                        <Button
                          v-if="comment.canEdit"
                          :data-testid="`comment-edit-btn-${comment.id}`"
                          size="icon-sm"
                          variant="ghost"
                          @click="startEditComment(comment)"
                        >
                          <Icon name="lucide:pencil" class="h-4 w-4" />
                        </Button>
                        <Button
                          v-if="comment.canDelete"
                          :data-testid="`comment-delete-btn-${comment.id}`"
                          size="icon-sm"
                          variant="ghost"
                          class="text-destructive hover:text-destructive"
                          @click="deleteComment(comment)"
                        >
                          <Icon name="lucide:trash-2" class="h-4 w-4" />
                        </Button>
                      </div>
                    </div>

                    <div v-if="editingCommentId === comment.id" class="mt-3 space-y-2">
                      <Textarea v-model="editingCommentBody" rows="4" :disabled="isSavingComment" />
                      <div class="flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" :disabled="isSavingComment" @click="cancelEditComment"
                          >Cancel</Button
                        >
                        <Button
                          size="sm"
                          :disabled="!editingCommentBody.trim() || isSavingComment"
                          @click="saveEditComment(comment)"
                        >
                          <Icon v-if="isSavingComment" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
                          Save comment
                        </Button>
                      </div>
                    </div>
                    <p v-else class="mt-2 whitespace-pre-line text-sm leading-6 text-foreground/85">
                      {{ comment.body }}
                    </p>
                  </div>
                </div>
              </article>
            </div>

            <!-- Composer: last row of the same panel, set apart by a muted background -->
            <div class="bg-muted/30 p-4">
              <div class="mb-3 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <h3 class="text-sm font-medium">Add a comment</h3>
                  <p class="mt-0.5 text-[13px] text-muted-foreground">
                    {{
                      item.isLocked
                        ? 'Comments are locked for this feedback.'
                        : 'Keep the discussion moving with public updates or internal notes.'
                    }}
                  </p>
                </div>
                <label
                  v-if="canManageFeedback"
                  class="inline-flex shrink-0 items-center gap-2 text-[13px] text-muted-foreground"
                >
                  <input v-model="isInternalComment" type="checkbox" class="rounded border-border" />
                  <Icon name="lucide:lock" class="h-4 w-4" />
                  Internal note
                </label>
              </div>
              <Textarea
                v-model="newComment"
                data-testid="feedback-detail-comment-input"
                rows="4"
                class="bg-background"
                placeholder="Write a comment..."
                :disabled="isSubmittingComment || item.isLocked"
              />
              <div class="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p v-if="detailCommentError" class="text-[13px] text-destructive">{{ detailCommentError }}</p>
                <div v-else-if="item.isLocked" class="text-[13px] text-muted-foreground">
                  Unlock comments from the admin card to continue the thread.
                </div>
                <div v-else class="text-[13px] text-muted-foreground">
                  {{
                    canManageFeedback
                      ? 'Workspace members can post public comments or internal notes.'
                      : 'Your comment will be visible in the thread.'
                  }}
                </div>
                <Button
                  data-testid="feedback-detail-comment-submit"
                  class="shrink-0"
                  :disabled="!newComment.trim() || isSubmittingComment || item.isLocked"
                  @click="submitComment"
                >
                  <Icon v-if="isSubmittingComment" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
                  Post comment
                </Button>
              </div>
            </div>
          </SettingsSection>
        </div>

        <aside data-testid="feedback-detail-sidebar" class="min-w-0 space-y-6 xl:sticky xl:top-6 xl:self-start">
          <SettingsSection title="Workflow" description="Status, notifications, and public-board behavior.">
            <SettingsRow label="Status">
              <template #below>
                <select
                  v-if="canManageFeedback"
                  :value="item.status"
                  data-testid="feedback-detail-status-select"
                  class="mt-2 flex h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none transition focus:border-ring focus:ring-2 focus:ring-ring/30"
                  :disabled="isUpdatingStatus"
                  @change="updateStatus($event.target.value)"
                >
                  <option v-for="status in statusOptions" :key="status.value" :value="status.value">
                    {{ status.name || formatStatus(status.value) }}
                  </option>
                </select>
              </template>
              <Badge v-if="!canManageFeedback" class="border-transparent" :style="statusPillStyle(item.status)">
                {{ formatStatus(item.status) }}
              </Badge>
            </SettingsRow>
            <SettingsRow label="Visibility">
              <Badge variant="outline">{{ visibilityLabel }}</Badge>
            </SettingsRow>
            <SettingsRow label="Comments">
              <Badge variant="outline">{{ item.isLocked ? 'Locked' : 'Open' }}</Badge>
            </SettingsRow>
            <SettingsRow
              label="Subscribe to updates"
              description="Get notified when the status changes or when new comments arrive."
            >
              <template #below>
                <Button
                  class="mt-3 w-full"
                  :variant="item.isSubscribed ? 'default' : 'outline'"
                  :disabled="detailSubscribeLoading"
                  @click="toggleSubscription"
                >
                  <Icon
                    :name="
                      detailSubscribeLoading ? 'lucide:loader-2' : item.isSubscribed ? 'lucide:bell-off' : 'lucide:bell'
                    "
                    class="mr-2 h-4 w-4"
                    :class="detailSubscribeLoading ? 'animate-spin' : ''"
                  />
                  {{ item.isSubscribed ? 'Unsubscribe' : 'Get notified' }}
                </Button>
              </template>
            </SettingsRow>
          </SettingsSection>

          <SettingsSection title="Details" description="Keep useful context visible while you work the item.">
            <SettingsRow label="Votes">
              <span class="text-sm font-semibold tabular-nums">{{ item.voteCount }}</span>
            </SettingsRow>
            <SettingsRow label="Comments">
              <span class="text-sm font-semibold tabular-nums">{{ item.commentCount }}</span>
            </SettingsRow>
            <SettingsRow label="Category">
              <span class="block max-w-48 text-right text-sm break-words text-muted-foreground">
                {{ item.category?.name || 'Uncategorized' }}
              </span>
            </SettingsRow>
            <SettingsRow label="Type">
              <span class="block max-w-48 text-right text-sm break-words text-muted-foreground">
                {{ feedbackTypeLabel(item.tag) || item.tag || 'Unspecified' }}
              </span>
            </SettingsRow>
            <SettingsRow v-if="showGithubRow" label="GitHub" data-testid="feedback-detail-github">
              <div v-if="item.githubIssue?.issueUrl" class="flex items-center gap-2">
                <a
                  :href="item.githubIssue.issueUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="inline-flex items-center gap-1 text-sm hover:underline"
                  data-testid="feedback-detail-github-issue"
                >
                  <Icon name="lucide:github" class="h-3.5 w-3.5" />
                  #{{ item.githubIssue.issueNumber }}
                </a>
                <Badge
                  :variant="item.githubIssue.issueState === 'open' ? 'success' : 'muted'"
                  data-testid="feedback-detail-github-state"
                >
                  {{ item.githubIssue.issueState === 'open' ? 'Open' : 'Closed' }}
                </Badge>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Unlink GitHub issue"
                  title="Unlink GitHub issue"
                  data-testid="feedback-detail-github-unlink"
                  @click="showUnlinkDialog = true"
                >
                  <Icon name="lucide:unlink" class="h-3.5 w-3.5" />
                </Button>
              </div>
              <div v-else-if="canFileOnGithub || canLinkGithub" class="flex flex-wrap justify-end gap-2">
                <Button
                  v-if="canFileOnGithub"
                  variant="outline"
                  size="sm"
                  :disabled="isFilingGithub"
                  :title="item.githubPending?.error || undefined"
                  data-testid="feedback-detail-github-create"
                  @click="fileOnGithub"
                >
                  <Icon v-if="isFilingGithub" name="lucide:loader-2" class="mr-2 h-3.5 w-3.5 animate-spin" />
                  {{ githubActionLabel }}
                </Button>
                <Button
                  v-if="canLinkGithub"
                  variant="outline"
                  size="sm"
                  :disabled="isFilingGithub"
                  data-testid="feedback-detail-github-link"
                  @click="showLinkDialog = true"
                >
                  Link existing issue
                </Button>
              </div>
              <span
                v-else-if="item.githubPending"
                :class="['text-xs', item.githubPending.error ? 'text-destructive' : 'text-muted-foreground']"
                :title="item.githubPending.error || undefined"
                data-testid="feedback-detail-github-pending"
              >
                {{ item.githubPending.error ? 'GitHub issue failed' : 'Creating on GitHub…' }}
              </span>
            </SettingsRow>
          </SettingsSection>

          <SettingsSection
            v-if="canManageFeedback && statusHistory.length > 0"
            title="Status history"
            data-testid="feedback-status-history"
          >
            <ol class="divide-y">
              <li v-for="change in statusHistory" :key="change.id" class="px-4 py-2.5 text-[13px]">
                <p>
                  {{ resolveStatusMeta(change.from).name }}
                  <Icon name="lucide:arrow-right" class="inline h-3 w-3 text-muted-foreground" aria-label="to" />
                  <span class="font-medium">{{ resolveStatusMeta(change.to).name }}</span>
                </p>
                <p class="text-xs text-muted-foreground">
                  {{ historyActor(change) }} ·
                  <time :datetime="change.createdAt" :title="new Date(change.createdAt).toLocaleString()">{{
                    formatDate(change.createdAt)
                  }}</time>
                </p>
              </li>
            </ol>
          </SettingsSection>

          <FeedbackLinkedTasks
            v-if="canManageFeedback && item.project?.id"
            :key="linkedTasksKey"
            :project-id="item.project.id"
            :feedback-id="item.id"
            :feedback-title="item.title"
          />

          <SettingsSection
            v-if="canManageFeedback"
            data-testid="feedback-detail-admin-card"
            title="Admin Controls"
            description="Same moderation options as the public detail view, plus workspace controls."
          >
            <button
              data-testid="feedback-detail-pin"
              class="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50 disabled:opacity-60"
              :disabled="adminAction === 'pin'"
              @click="togglePin"
            >
              <Icon
                :name="adminAction === 'pin' ? 'lucide:loader-2' : item.isPinned ? 'lucide:pin-off' : 'lucide:pin'"
                class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                :class="adminAction === 'pin' ? 'animate-spin' : ''"
              />
              <span class="min-w-0 flex-1">
                <span class="block text-sm font-medium">{{ item.isPinned ? 'Unpin feedback' : 'Pin feedback' }}</span>
                <span class="mt-0.5 block text-[13px] leading-snug text-muted-foreground">
                  {{
                    item.isPinned
                      ? 'Remove this item from the top of lists.'
                      : 'Keep this item at the top of boards and lists.'
                  }}
                </span>
              </span>
            </button>
            <button
              data-testid="feedback-detail-visibility"
              class="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50 disabled:opacity-60"
              :disabled="adminAction === 'visibility'"
              @click="toggleVisibility"
            >
              <Icon
                :name="
                  adminAction === 'visibility' ? 'lucide:loader-2' : item.isHidden ? 'lucide:eye' : 'lucide:eye-off'
                "
                class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                :class="adminAction === 'visibility' ? 'animate-spin' : ''"
              />
              <span class="min-w-0 flex-1">
                <span class="block text-sm font-medium">
                  {{ item.isHidden ? 'Make feedback visible' : 'Hide from public board' }}
                </span>
                <span class="mt-0.5 block text-[13px] leading-snug text-muted-foreground">
                  {{
                    item.isHidden
                      ? 'Return this item to the public board.'
                      : 'Keep handling private while preserving the record.'
                  }}
                </span>
              </span>
            </button>
            <button
              data-testid="feedback-detail-lock"
              class="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50 disabled:opacity-60"
              :disabled="adminAction === 'lock'"
              @click="toggleLock"
            >
              <Icon
                :name="adminAction === 'lock' ? 'lucide:loader-2' : item.isLocked ? 'lucide:unlock' : 'lucide:lock'"
                class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                :class="adminAction === 'lock' ? 'animate-spin' : ''"
              />
              <span class="min-w-0 flex-1">
                <span class="block text-sm font-medium">{{ item.isLocked ? 'Unlock comments' : 'Lock comments' }}</span>
                <span class="mt-0.5 block text-[13px] leading-snug text-muted-foreground">
                  {{
                    item.isLocked
                      ? 'Allow the thread to continue.'
                      : 'Freeze new replies while the item is being resolved.'
                  }}
                </span>
              </span>
            </button>
          </SettingsSection>
        </aside>
      </div>

      <Dialog :open="showEditDialog" @update:open="showEditDialog = $event">
        <DialogContent class="sm:max-w-[640px]">
          <DialogHeader>
            <DialogTitle>Edit Feedback</DialogTitle>
            <DialogDescription>Update the content and metadata for this feedback item.</DialogDescription>
          </DialogHeader>
          <div class="space-y-5 py-2">
            <div class="space-y-2">
              <Label for="feedback-title">Title</Label>
              <Input id="feedback-title" v-model="editForm.title" data-testid="feedback-detail-edit-title" />
            </div>
            <div class="space-y-2">
              <Label for="feedback-body">Description</Label>
              <Textarea id="feedback-body" v-model="editForm.body" data-testid="feedback-detail-edit-body" rows="6" />
            </div>
            <div class="grid gap-5 sm:grid-cols-2">
              <div v-if="canManageFeedback" class="space-y-2">
                <Label for="feedback-category">Category</Label>
                <select
                  id="feedback-category"
                  v-model="editForm.categoryId"
                  class="flex h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none transition focus:border-ring focus:ring-2 focus:ring-ring/30"
                >
                  <option value="">Uncategorized</option>
                  <option v-for="category in categories" :key="category.id" :value="category.id">
                    {{ category.name }}
                  </option>
                </select>
              </div>
              <div class="space-y-2">
                <Label for="feedback-type">Type</Label>
                <select
                  id="feedback-type"
                  v-model="editForm.feedbackType"
                  class="flex h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none transition focus:border-ring focus:ring-2 focus:ring-ring/30"
                >
                  <option value="">Unspecified</option>
                  <option v-for="option in feedbackTypeOptions" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </option>
                </select>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" :disabled="isSavingFeedback" @click="showEditDialog = false">Cancel</Button>
            <Button
              data-testid="feedback-detail-save"
              :disabled="!editForm.title.trim() || !editForm.body.trim() || isSavingFeedback"
              @click="saveFeedback"
            >
              <Icon v-if="isSavingFeedback" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
              Save changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <FeedbackGithubLinkDialog
        v-if="canManageFeedback"
        v-model:open="showLinkDialog"
        :feedback-id="item.id"
        :repository-name="githubApp?.connection?.repoFullName"
        @linked="onGithubLinkChanged"
      />

      <Dialog :open="showUnlinkDialog" @update:open="showUnlinkDialog = $event">
        <DialogContent class="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>Unlink GitHub issue</DialogTitle>
            <DialogDescription>
              Issue #{{ item.githubIssue?.issueNumber }} stays on GitHub, but its changes no longer update this post. If
              a task has the same issue, the post is disconnected from that task too.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" :disabled="isUnlinkingGithub" @click="showUnlinkDialog = false">Cancel</Button>
            <Button
              variant="destructive"
              :disabled="isUnlinkingGithub"
              data-testid="feedback-detail-github-unlink-confirm"
              @click="unlinkGithub"
            >
              <Icon v-if="isUnlinkingGithub" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
              Unlink
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog :open="showDeleteDialog" @update:open="showDeleteDialog = $event">
        <DialogContent class="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>Delete Feedback</DialogTitle>
            <DialogDescription>
              This permanently deletes "{{ item?.title }}". The feedback thread and comments cannot be recovered.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" :disabled="isDeleting" @click="showDeleteDialog = false">Cancel</Button>
            <Button variant="destructive" :disabled="isDeleting" @click="deleteFeedback">
              <Icon v-if="isDeleting" name="lucide:loader-2" class="mr-2 h-4 w-4 animate-spin" />
              Delete feedback
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  </PageContainer>
</template>

<script>
import { toast } from 'vue-sonner'

/** Whether timestamp `a` is later than `b` (either may be missing). */
function isNewer(a, b) {
  const at = a ? Date.parse(a) : NaN
  const bt = b ? Date.parse(b) : NaN
  return Number.isFinite(at) && (!Number.isFinite(bt) || at > bt)
}

export default {
  name: 'FeedbackDetailPage',

  data() {
    return {
      // The project's feedback → GitHub on the App (07C2): `{ mode, connection, appConfigured }`, members only.
      githubApp: null,
      isFilingGithub: false,
      showLinkDialog: false,
      showUnlinkDialog: false,
      isUnlinkingGithub: false,
      linkedTasksKey: 0,
      githubPendingTimer: null,
      // Bumped to stop a running watch (unmount, or a new watch); a poll in flight then schedules nothing
      githubPendingRun: 0,
      githubPendingWatching: false,
      // False before mount and after unmount: responses that arrive then change nothing and start no polling
      pageActive: false,
      // Bumped when a full load applies; a GitHub check that started before it is older and is dropped
      itemLoadGeneration: 0,
      item: null,
      comments: [],
      categories: [],
      availableStatuses: [],
      projectProducts: [],
      statusHistory: [],
      historyRequestId: 0,
      isMovingProduct: false,
      isLoading: true,
      error: null,
      isCommentsLoading: false,
      commentsError: null,
      isVoting: false,
      isUpdatingStatus: false,
      // Bumped when a status save starts and when it ends: a GitHub check that overlapped one says nothing about the status
      statusSaveGeneration: 0,
      statusCheckMissed: false,
      isSubmittingComment: false,
      isSavingComment: false,
      isSavingFeedback: false,
      isDeleting: false,
      detailSubscribeLoading: false,
      newComment: '',
      isInternalComment: false,
      detailCommentError: null,
      editingCommentId: null,
      editingCommentBody: '',
      showEditDialog: false,
      showDeleteDialog: false,
      adminAction: null,
      editForm: {
        title: '',
        body: '',
        categoryId: '',
        feedbackType: '',
      },
      feedbackTypeOptions: [
        { value: 'feature_request', label: 'Feature request' },
        { value: 'bug_report', label: 'Bug report' },
        { value: 'improvement', label: 'Improvement' },
        { value: 'question', label: 'Question' },
        { value: 'other', label: 'Other' },
      ],
      fallbackStatuses: [
        { value: 'open', name: 'Open', color: '#3b82f6' },
        { value: 'planned', name: 'Planned', color: '#8b5cf6' },
        { value: 'in_progress', name: 'In Progress', color: '#f59e0b' },
        { value: 'completed', name: 'Completed', color: '#10b981' },
        { value: 'closed', name: 'Closed', color: '#6b7280' },
        { value: 'declined', name: 'Declined', color: '#ef4444' },
      ],
    }
  },

  computed: {
    showGithubRow() {
      return Boolean(
        this.canManageFeedback && (this.item?.githubIssue || this.item?.githubPending || this.canLinkGithub)
      )
    },
    /** Only through the GitHub App (07C2); on its way: nothing to do; stopped with a reason: filing again resumes it. */
    canFileOnGithub() {
      if (this.item?.githubIssue || (this.item?.githubPending && !this.item.githubPending.error)) return false
      return this.githubAppReady()
    },
    /**
     * An existing issue can be linked (#17): nothing is written to GitHub, so a repository that syncs GitHub → Veerify
     * only works too.
     */
    canLinkGithub() {
      if (this.item?.githubIssue || (this.item?.githubPending && !this.item.githubPending.error)) return false
      const app = this.githubApp
      if (!app?.appConfigured || app.mode === 'off' || !app.connection) return false
      return !app.connection.problem || app.connection.problem === 'one_way'
    },
    githubActionLabel() {
      if (this.item?.githubPending?.error) return 'Retry GitHub issue'
      return this.githubApp?.mode === 'task_and_issue' ? 'Create task + issue' : 'Create GitHub issue'
    },
    backTo() {
      return this.showProductBreadcrumb ? `/feedback?product=${this.item.product.slug}` : '/feedback'
    },
    backLabel() {
      return this.showProductBreadcrumb ? this.item.product.name : 'Feedback'
    },
    feedbackId() {
      return this.$route.params.id
    },
    appVersionLabel() {
      return this.item?.metadata?.client?.appVersion || ''
    },
    osLabel() {
      const client = this.item?.metadata?.client
      return [client?.os, client?.osVersion].filter(Boolean).join(' ')
    },
    canEditFeedback() {
      return Boolean(this.item?.canEdit)
    },
    canDeleteFeedback() {
      return Boolean(this.item?.canDelete)
    },
    canManageFeedback() {
      return Boolean(this.item?.canManage)
    },
    // The product layer only exists for projects with more than one product
    hasMultipleProducts() {
      return this.projectProducts.length > 1
    },
    showProductBreadcrumb() {
      return this.hasMultipleProducts && Boolean(this.item?.product?.slug)
    },
    displayAuthorName() {
      return this.item?.authorName || this.item?.author?.name || 'Anonymous'
    },
    authorInitials() {
      return this.initialsFromName(this.displayAuthorName)
    },
    visibilityLabel() {
      if (this.item?.isHidden) return 'Hidden'
      return this.resolveStatusMeta(this.item?.status).isPublic === false ? 'Private status' : 'Visible'
    },
    statusOptions() {
      return this.ensureCurrentStatus(this.availableStatuses, this.item?.status)
    },
  },

  created() {
    useHead({ title: () => this.item?.title || 'Feedback' })
  },
  async mounted() {
    this.pageActive = true
    await this.loadFeedback()
  },

  beforeUnmount() {
    this.pageActive = false
    if (this.githubPendingTimer) clearTimeout(this.githubPendingTimer)
    this.githubPendingRun++
  },

  methods: {
    /** The App files posts for the project, and its repository can take issues now (as on the feedback list). */
    githubAppReady() {
      const app = this.githubApp
      return Boolean(app && app.appConfigured && app.mode !== 'off' && app.connection && !app.connection.problem)
    },

    async loadGithubApp() {
      this.githubApp = null
      if (!this.canManageFeedback || !this.item?.project?.slug) return
      const response = await $fetch(`/api/projects/${this.item.project.slug}/feedback-github`).catch(() => null)
      this.githubApp = response?.data || null
    },

    async fileOnGithub() {
      if (!this.canFileOnGithub || this.isFilingGithub) return
      this.isFilingGithub = true
      try {
        const response = await $fetch(`/api/feedback/${this.item.id}/github-issue`, { method: 'POST', body: {} })
        if (!this.pageActive) return
        this.item = { ...this.item, githubPending: { error: null } }
        toast.success(
          response?.data?.kind === 'task'
            ? `Created ${response.data.key}; its GitHub issue follows`
            : 'Creating the GitHub issue'
        )
        this.watchGithubPending()
      } catch (err) {
        toast.error(err?.data?.error?.message || 'Could not send the post to GitHub')
      } finally {
        this.isFilingGithub = false
      }
    },

    /** Linking and unlinking may go through a task that has the issue, so the linked tasks load again too. */
    async onGithubLinkChanged() {
      this.linkedTasksKey++
      await this.refreshGithubState()
    },

    async unlinkGithub() {
      if (this.isUnlinkingGithub) return
      this.isUnlinkingGithub = true
      try {
        await $fetch(`/api/feedback/${this.item.id}/github-issue`, { method: 'DELETE' })
        this.showUnlinkDialog = false
        toast.success('GitHub issue unlinked')
        await this.onGithubLinkChanged()
      } catch (err) {
        toast.error(err?.data?.error?.message || 'Could not unlink the GitHub issue')
      } finally {
        this.isUnlinkingGithub = false
      }
    },

    /** Checks every 5 s, for up to a minute, while the post's GitHub issue is on its way. */
    watchGithubPending() {
      if (!this.pageActive) return
      if (this.githubPendingTimer) clearTimeout(this.githubPendingTimer)
      this.githubPendingTimer = null
      const run = ++this.githubPendingRun
      let checks = 0
      const check = () => {
        if (checks >= 12) {
          this.githubPendingWatching = false
          return
        }
        this.githubPendingTimer = setTimeout(async () => {
          this.githubPendingTimer = null
          checks++
          await this.refreshGithubState()
          if (run !== this.githubPendingRun) return
          if (this.item?.githubPending && !this.item.githubPending.error) check()
          else this.githubPendingWatching = false
        }, 5_000)
      }
      this.githubPendingWatching = true
      check()
    },

    /**
     * Updates the post's GitHub issue state, plus its status when the server's copy is newer (the worker moves an open
     * post to In Progress as it links the issue). A failed check, or one a full load overtook, changes nothing. One that
     * overlapped a status save keeps the page's status and checks again once no save is running (#237).
     */
    async refreshGithubState() {
      const generation = this.itemLoadGeneration
      const saves = this.statusSaveGeneration
      const response = await $fetch(`/api/feedback/${this.feedbackId}`).catch(() => null)
      const fresh = response?.data
      if (!this.pageActive || generation !== this.itemLoadGeneration) return
      if (!fresh || !this.item || fresh.id !== this.item.id) return
      const next = { ...this.item, githubIssue: fresh.githubIssue ?? null, githubPending: fresh.githubPending ?? null }
      const overlappedSave = this.isUpdatingStatus || saves !== this.statusSaveGeneration
      if (!overlappedSave && isNewer(fresh.updatedAt, this.item.updatedAt)) {
        next.status = fresh.status
        next.updatedAt = fresh.updatedAt
      }
      const statusChanged = next.status !== this.item.status
      this.item = next
      if (statusChanged) void this.loadStatusHistory()
      if (!overlappedSave) return
      if (this.isUpdatingStatus) this.statusCheckMissed = true
      else await this.refreshGithubState()
    },

    async loadFeedback() {
      // Re-loads after an action keep the page on screen; only the first load shows the skeleton
      if (!this.item) this.isLoading = true
      this.error = null
      try {
        const response = await $fetch(`/api/feedback/${this.feedbackId}`)
        if (!this.pageActive) return
        this.itemLoadGeneration++
        this.item = response?.data || null
        if (!this.item) {
          this.error = 'Feedback not found'
          return
        }
        await Promise.all([
          this.loadComments(),
          this.loadProjectControls(),
          this.loadGithubApp(),
          this.loadStatusHistory(),
        ])
        if (!this.pageActive) return
        // Opened (or reloaded) while its GitHub issue is still being created: follow it until it lands
        if (this.item.githubPending && !this.item.githubPending.error && !this.githubPendingWatching) {
          this.watchGithubPending()
        }
      } catch (err) {
        console.error('Error loading feedback:', err)
        if (err?.statusCode === 404) this.error = 'Feedback not found'
        else if (err?.statusCode === 403) this.error = 'You do not have access to this feedback'
        else this.error = err?.data?.error?.message || 'Failed to load feedback'
      } finally {
        this.isLoading = false
      }
    },

    async loadProjectControls() {
      this.availableStatuses = []
      this.categories = []
      this.projectProducts = []
      if (!this.item?.project?.slug) return

      // Products drive the breadcrumb and the product badge; readable by every project member
      const productsResult = await $fetch(`/api/projects/${this.item.project.slug}/products`).catch(() => null)
      this.projectProducts = Array.isArray(productsResult?.data) ? productsResult.data : []

      if (!this.canManageFeedback) return

      const [statusesResult, categoriesResult] = await Promise.allSettled([
        $fetch(`/api/projects/${this.item.project.slug}/statuses`),
        $fetch(`/api/projects/${this.item.project.slug}/categories`),
      ])

      if (statusesResult.status === 'fulfilled') {
        this.availableStatuses = Array.isArray(statusesResult.value?.data) ? statusesResult.value.data : []
      }
      if (categoriesResult.status === 'fulfilled') {
        this.categories = Array.isArray(categoriesResult.value?.data) ? categoriesResult.value.data : []
      }
    },

    /** Extra context: when it cannot be read the page works without it. Only the latest answer counts. */
    async loadStatusHistory() {
      if (!this.canManageFeedback) return
      const requestId = ++this.historyRequestId
      const response = await $fetch(`/api/feedback/${this.feedbackId}/status-history`).catch(() => null)
      if (requestId !== this.historyRequestId || !Array.isArray(response?.data)) return
      this.statusHistory = response.data
    },

    historyActor(change) {
      if (change.source === 'github') return 'GitHub'
      if (change.source === 'import') return 'Import'
      return change.actor?.name || 'Deleted user'
    },

    async loadComments() {
      this.isCommentsLoading = true
      this.commentsError = null
      try {
        const response = await $fetch(`/api/feedback/${this.feedbackId}/comments`)
        this.comments = Array.isArray(response?.data) ? response.data : []
      } catch (err) {
        console.error('Error loading comments:', err)
        this.commentsError = err?.data?.error?.message || 'Failed to load comments'
      } finally {
        this.isCommentsLoading = false
      }
    },

    async toggleVote(type) {
      if (!this.item || this.isVoting) return
      this.isVoting = true
      try {
        const response = await $fetch(`/api/feedback/${this.feedbackId}/vote`, {
          method: 'POST',
          body: { type },
        })
        const data = response?.data
        if (data) {
          this.item = {
            ...this.item,
            voteCount: data.voteCount,
            voteType: data.voteType,
            hasVoted: data.voted,
          }
        }
      } catch (err) {
        console.error('Error toggling vote:', err)
        alert(err?.data?.error?.message || 'Failed to update vote')
      } finally {
        this.isVoting = false
      }
    },

    async moveToProduct(productId) {
      if (!this.item || !this.canManageFeedback || !productId || productId === this.item.productId) return
      this.isMovingProduct = true
      try {
        await $fetch(`/api/feedback/${this.feedbackId}`, { method: 'PATCH', body: { productId } })
        const product = this.projectProducts.find((p) => p.id === productId)
        this.item = {
          ...this.item,
          productId,
          product: product ? { id: product.id, name: product.name, slug: product.slug } : this.item.product,
        }
      } catch (err) {
        console.error('Error moving feedback:', err)
        alert(err?.data?.error?.message || 'Failed to move the feedback item')
      } finally {
        this.isMovingProduct = false
      }
    },

    async updateStatus(newStatus) {
      if (!this.item || !this.canManageFeedback || this.item.status === newStatus) return
      const previousStatus = this.item.status
      const loads = this.itemLoadGeneration
      this.isUpdatingStatus = true
      this.statusSaveGeneration++
      // Shown at once; put back when the save fails, unless a full load brought the saved status meanwhile
      this.item = { ...this.item, status: newStatus }
      try {
        const response = await $fetch(`/api/feedback/${this.feedbackId}/status`, {
          method: 'PATCH',
          body: { status: newStatus },
        })
        const updated = response?.data
        if (updated) {
          this.item = {
            ...this.item,
            status: updated.status,
            updatedAt: updated.updatedAt,
          }
        }
        void this.loadStatusHistory()
      } catch (err) {
        if (loads === this.itemLoadGeneration) this.item = { ...this.item, status: previousStatus }
        console.error('Error updating status:', err)
        alert(err?.data?.error?.message || 'Failed to update status')
      } finally {
        this.isUpdatingStatus = false
        this.statusSaveGeneration++
        if (this.statusCheckMissed) {
          this.statusCheckMissed = false
          void this.refreshGithubState()
        }
      }
    },

    openEditDialog() {
      if (!this.item) return
      this.editForm = {
        title: this.item.title || '',
        body: this.item.body || '',
        categoryId: this.item.category?.id || '',
        feedbackType: this.item.tag || '',
      }
      this.showEditDialog = true
    },

    async saveFeedback() {
      if (!this.item || !this.canEditFeedback) return
      this.isSavingFeedback = true
      try {
        await $fetch(`/api/feedback/${this.feedbackId}`, {
          method: 'PATCH',
          body: {
            title: this.editForm.title.trim(),
            body: this.editForm.body.trim(),
            feedbackType: this.editForm.feedbackType || null,
            ...(this.canManageFeedback ? { categoryId: this.editForm.categoryId || null } : {}),
          },
        })
        this.showEditDialog = false
        await this.loadFeedback()
      } catch (err) {
        console.error('Error saving feedback:', err)
        alert(err?.data?.error?.message || 'Failed to save feedback')
      } finally {
        this.isSavingFeedback = false
      }
    },

    async submitComment() {
      if (!this.item || !this.newComment.trim() || this.item.isLocked) return
      this.isSubmittingComment = true
      this.detailCommentError = null
      try {
        const response = await $fetch(`/api/feedback/${this.feedbackId}/comments`, {
          method: 'POST',
          body: {
            body: this.newComment.trim(),
            ...(this.canManageFeedback ? { isInternal: this.isInternalComment } : {}),
          },
        })
        const comment = response?.data
        if (comment) {
          this.comments.push(comment)
          this.item.commentCount = (this.item.commentCount || 0) + 1
        }
        this.newComment = ''
        this.isInternalComment = false
      } catch (err) {
        console.error('Error posting comment:', err)
        this.detailCommentError = err?.data?.error?.message || 'Failed to post comment'
      } finally {
        this.isSubmittingComment = false
      }
    },

    startEditComment(comment) {
      this.editingCommentId = comment.id
      this.editingCommentBody = comment.body
    },

    cancelEditComment() {
      this.editingCommentId = null
      this.editingCommentBody = ''
    },

    async saveEditComment(comment) {
      if (!this.editingCommentBody.trim()) return
      this.isSavingComment = true
      try {
        const response = await $fetch(`/api/feedback/${this.feedbackId}/comments/${comment.id}`, {
          method: 'PATCH',
          body: { body: this.editingCommentBody.trim() },
        })
        const updated = response?.data
        if (updated) {
          const index = this.comments.findIndex((item) => item.id === comment.id)
          if (index !== -1) {
            this.comments[index] = {
              ...this.comments[index],
              body: updated.body,
              updatedAt: updated.updatedAt,
              isEdited: true,
            }
          }
        }
        this.cancelEditComment()
      } catch (err) {
        console.error('Error editing comment:', err)
        alert(err?.data?.error?.message || 'Failed to edit comment')
      } finally {
        this.isSavingComment = false
      }
    },

    async deleteComment(comment) {
      if (!confirm('Delete this comment? This cannot be undone.')) return
      try {
        await $fetch(`/api/feedback/${this.feedbackId}/comments/${comment.id}`, { method: 'DELETE' })
        this.comments = this.comments.filter((item) => item.id !== comment.id)
        if (this.item) {
          this.item.commentCount = Math.max((this.item.commentCount || 0) - 1, 0)
        }
      } catch (err) {
        console.error('Error deleting comment:', err)
        alert(err?.data?.error?.message || 'Failed to delete comment')
      }
    },

    async toggleSubscription() {
      if (!this.item || this.detailSubscribeLoading) return
      this.detailSubscribeLoading = true
      try {
        if (this.item.isSubscribed) {
          await $fetch(`/api/feedback/${this.feedbackId}/subscribe`, { method: 'DELETE' })
          this.item.isSubscribed = false
        } else {
          await $fetch(`/api/feedback/${this.feedbackId}/subscribe`, { method: 'POST' })
          this.item.isSubscribed = true
        }
      } catch (err) {
        console.error('Subscription toggle failed:', err)
        alert(err?.data?.error?.message || 'Failed to update subscription')
      } finally {
        this.detailSubscribeLoading = false
      }
    },

    async togglePin() {
      if (!this.canManageFeedback || this.adminAction) return
      this.adminAction = 'pin'
      try {
        const response = await $fetch(`/api/feedback/${this.feedbackId}/pin`, { method: 'PATCH' })
        const updated = response?.data
        if (updated && this.item) {
          this.item.isPinned = updated.isPinned
          this.item.updatedAt = updated.updatedAt
        }
      } catch (err) {
        console.error('Error toggling pin:', err)
        alert(err?.data?.error?.message || 'Failed to update pin state')
      } finally {
        this.adminAction = null
      }
    },

    async toggleVisibility() {
      if (!this.canManageFeedback || this.adminAction) return
      this.adminAction = 'visibility'
      try {
        const response = await $fetch(`/api/feedback/${this.feedbackId}/visibility`, { method: 'PATCH' })
        const updated = response?.data
        if (updated && this.item) {
          this.item.isHidden = updated.isHidden
          this.item.updatedAt = updated.updatedAt
        }
      } catch (err) {
        console.error('Error toggling visibility:', err)
        alert(err?.data?.error?.message || 'Failed to update visibility')
      } finally {
        this.adminAction = null
      }
    },

    async toggleLock() {
      if (!this.canManageFeedback || this.adminAction) return
      this.adminAction = 'lock'
      try {
        const response = await $fetch(`/api/feedback/${this.feedbackId}/lock`, { method: 'PATCH' })
        const updated = response?.data
        if (updated && this.item) {
          this.item.isLocked = updated.isLocked
          this.item.updatedAt = updated.updatedAt
        }
      } catch (err) {
        console.error('Error toggling comment lock:', err)
        alert(err?.data?.error?.message || 'Failed to update comment lock')
      } finally {
        this.adminAction = null
      }
    },

    async deleteFeedback() {
      if (!this.item) return
      this.isDeleting = true
      try {
        await $fetch(`/api/feedback/${this.feedbackId}`, { method: 'DELETE' })
        this.showDeleteDialog = false
        await navigateTo('/feedback')
      } catch (err) {
        console.error('Error deleting feedback:', err)
        alert(err?.data?.error?.message || 'Failed to delete feedback')
      } finally {
        this.isDeleting = false
      }
    },

    ensureCurrentStatus(statuses, currentValue) {
      const list = Array.isArray(statuses) && statuses.length > 0 ? statuses : this.fallbackStatuses
      if (!currentValue || list.some((status) => status.value === currentValue)) return list
      return [...list, this.resolveStatusMeta(currentValue)]
    },

    resolveStatusMeta(status) {
      return (
        this.availableStatuses.find((item) => item.value === status) ||
        this.fallbackStatuses.find((item) => item.value === status) || {
          value: status,
          name: this.formatStatus(status),
          color: '#6b7280',
        }
      )
    },

    statusPillStyle(status) {
      const meta = this.resolveStatusMeta(status)
      const color = meta?.color || '#6b7280'
      return {
        backgroundColor: `${color}1a`,
        color,
      }
    },

    feedbackTypeLabel(value) {
      const option = this.feedbackTypeOptions.find((item) => item.value === value)
      return option?.label || ''
    },

    formatStatus(status) {
      const labels = {
        open: 'Open',
        in_progress: 'In Progress',
        planned: 'Planned',
        completed: 'Completed',
        closed: 'Closed',
        declined: 'Declined',
      }
      return labels[status] || status
    },

    formatDate(dateStr) {
      if (!dateStr) return ''
      const date = new Date(dateStr)
      const now = new Date()
      const diffMs = now.getTime() - date.getTime()
      const diffDays = Math.floor(diffMs / 86400000)
      if (diffDays <= 0) return 'Today'
      if (diffDays === 1) return 'Yesterday'
      if (diffDays < 7) return `${diffDays} days ago`
      if (diffDays < 30) return `${Math.floor(diffDays / 7)} weeks ago`
      return date.toLocaleDateString()
    },

    commentAuthorInitials(comment) {
      return this.initialsFromName(comment.authorName || comment.author?.name || 'Anonymous')
    },

    initialsFromName(name) {
      return String(name || '?')
        .split(' ')
        .map((part) => part[0])
        .join('')
        .toUpperCase()
        .slice(0, 2)
    },
  },
}
</script>

<style scoped>
.feedback-detail-prose :deep(p) {
  margin: 0 0 0.75rem;
}
.feedback-detail-prose :deep(p:last-child) {
  margin-bottom: 0;
}
.feedback-detail-prose :deep(h2),
.feedback-detail-prose :deep(h3),
.feedback-detail-prose :deep(h4) {
  margin: 1rem 0 0.5rem;
  font-weight: 600;
  color: var(--foreground);
}
.feedback-detail-prose :deep(ul),
.feedback-detail-prose :deep(ol) {
  margin: 0 0 0.75rem;
  padding-left: 1.25rem;
}
.feedback-detail-prose :deep(ul) {
  list-style: disc;
}
.feedback-detail-prose :deep(ol) {
  list-style: decimal;
}
.feedback-detail-prose :deep(a) {
  color: var(--primary);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.feedback-detail-prose :deep(code) {
  border-radius: 0.25rem;
  background: var(--muted);
  padding: 0.1rem 0.3rem;
  font-size: 0.85em;
}
.feedback-detail-prose :deep(pre) {
  margin: 0 0 0.75rem;
  overflow-x: auto;
  border-radius: 0.375rem;
  background: var(--muted);
  padding: 0.75rem;
}
.feedback-detail-prose :deep(pre code) {
  background: transparent;
  padding: 0;
}
.feedback-detail-prose :deep(blockquote) {
  margin: 0 0 0.75rem;
  border-left: 2px solid var(--border);
  padding-left: 0.75rem;
  color: var(--muted-foreground);
}
.feedback-detail-prose :deep(img) {
  max-width: 100%;
  border-radius: 0.375rem;
}
</style>
