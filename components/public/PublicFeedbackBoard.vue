<template>
  <div data-testid="public-feedback">
    <PublicStateMessage
      v-if="productMissing"
      icon="lucide:alert-circle"
      kind="error"
      title="Feedback board not found"
      message="This feedback board could not be found."
    >
      <NuxtLink :to="paths.feedback" class="text-sm text-primary hover:underline">All feedback boards</NuxtLink>
    </PublicStateMessage>

    <!-- Product tabs (only with more than one public product) -->
    <div
      v-if="!productMissing && hasMultipleProducts"
      data-testid="public-product-tabs"
      class="flex flex-wrap items-center gap-2 mb-4"
    >
      <NuxtLink
        v-for="product in products"
        :key="product.id"
        :to="paths.product(product.slug)"
        class="rounded-full border px-3 py-1 text-sm transition-colors"
        :class="
          currentProduct?.id === product.id
            ? 'bg-primary text-primary-foreground border-primary'
            : 'text-muted-foreground hover:bg-accent'
        "
      >
        {{ product.name }}
      </NuxtLink>
    </div>

    <template v-if="currentProduct">
      <!-- Stats -->
      <div v-if="projectData.stats" class="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
        <div class="rounded-lg border bg-card p-4">
          <p class="text-sm text-muted-foreground">Total</p>
          <p class="text-2xl font-bold">{{ projectData.stats.total }}</p>
        </div>
        <div v-for="tile in statusTiles" :key="tile.value" class="rounded-lg border bg-card p-4">
          <p class="text-sm text-muted-foreground">{{ tile.label }}</p>
          <p class="text-2xl font-bold" :class="tile.class">{{ tile.count }}</p>
        </div>
      </div>

      <!-- Actions Bar -->
      <div class="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div class="flex flex-wrap items-center gap-2">
          <select
            v-model="filters.status"
            data-testid="public-feedback-filter-status"
            aria-label="Filter by status"
            class="px-3 py-2 rounded-md border bg-background text-sm"
            @change="onFiltersChange"
          >
            <option value="">All Status</option>
            <option v-for="status in statuses" :key="status.value" :value="status.value">
              {{ status.name }}
            </option>
          </select>

          <select
            v-model="filters.categoryId"
            data-testid="public-feedback-filter-category"
            aria-label="Filter by category"
            class="px-3 py-2 rounded-md border bg-background text-sm"
            @change="onFiltersChange"
          >
            <option value="">All Categories</option>
            <option v-for="cat in projectData.categories" :key="cat.id" :value="cat.id">
              {{ cat.name }}
            </option>
          </select>

          <select
            v-model="filters.tag"
            data-testid="public-feedback-filter-tag"
            aria-label="Filter by tag"
            class="px-3 py-2 rounded-md border bg-background text-sm"
            @change="onFiltersChange"
          >
            <option value="">All Tags</option>
            <option v-for="tag in feedbackTypeOptions" :key="tag.value" :value="tag.value">
              {{ tag.label }}
            </option>
          </select>

          <select
            v-model="filters.sortBy"
            data-testid="public-feedback-filter-sort"
            aria-label="Sort feedback"
            class="px-3 py-2 rounded-md border bg-background text-sm"
            @change="onFiltersChange"
          >
            <option value="voteCount">Most Voted</option>
            <option value="createdAt">Newest</option>
          </select>
        </div>

        <Button @click="showSubmitDialog = true">
          <Icon name="lucide:plus" class="w-4 h-4 mr-2" />
          Submit Feedback
        </Button>
      </div>

      <!-- Feedback List -->
      <div v-if="feedbackLoading && feedbackItems.length === 0" class="space-y-3">
        <Skeleton v-for="n in 4" :key="n" class="h-28" />
      </div>

      <PublicStateMessage
        v-else-if="feedbackError && feedbackItems.length === 0"
        icon="lucide:alert-circle"
        kind="error"
        :title="feedbackError"
        retryable
        @retry="loadFeedback()"
      />

      <PublicStateMessage
        v-else-if="!feedbackLoading && feedbackItems.length === 0"
        icon="lucide:message-square"
        title="No feedback yet"
        message="Be the first to submit feedback!"
      >
        <Button @click="showSubmitDialog = true">
          <Icon name="lucide:plus" class="w-4 h-4 mr-2" />
          Submit Feedback
        </Button>
      </PublicStateMessage>

      <div v-else class="space-y-3">
        <div
          v-for="item in feedbackItems"
          :key="item.id"
          class="rounded-lg border bg-card transition-colors hover:bg-accent/50 cursor-pointer"
          :class="item.isOwn ? 'ring-2 ring-primary/30' : ''"
          :data-testid="`public-feedback-item-${item.id}`"
          role="button"
          tabindex="0"
          @click="openFeedbackDetails(item)"
          @pointerenter="warmFeedbackDetails(item.id)"
          @focus="warmFeedbackDetails(item.id)"
          @keydown.enter.prevent="openFeedbackDetails(item)"
          @keydown.space.prevent="openFeedbackDetails(item)"
        >
          <div class="flex items-start gap-4 p-4">
            <div
              class="flex flex-col items-center min-w-[48px] gap-0.5"
              :class="votingIds.has(item.id) ? 'opacity-50' : ''"
            >
              <button
                class="flex items-center justify-center w-8 h-8 rounded-md hover:bg-accent transition-colors disabled:pointer-events-none"
                :class="item.voteType === 'upvote' ? 'text-primary' : 'text-muted-foreground hover:text-foreground'"
                :title="item.voteType === 'upvote' ? 'Remove upvote' : 'Upvote'"
                :aria-label="`${item.voteType === 'upvote' ? 'Remove upvote from' : 'Upvote'}: ${item.title}`"
                :disabled="votingIds.has(item.id)"
                @click.stop="handleVote(item, 'upvote')"
              >
                <Icon :name="voteIcons.up" class="w-5 h-5" />
              </button>
              <span class="text-sm font-semibold leading-none">{{ item.voteCount }}</span>
              <button
                class="flex items-center justify-center w-8 h-8 rounded-md hover:bg-accent transition-colors disabled:pointer-events-none"
                :class="
                  item.voteType === 'downvote' ? 'text-destructive' : 'text-muted-foreground hover:text-foreground'
                "
                :title="item.voteType === 'downvote' ? 'Remove downvote' : 'Downvote'"
                :aria-label="`${item.voteType === 'downvote' ? 'Remove downvote from' : 'Downvote'}: ${item.title}`"
                :disabled="votingIds.has(item.id)"
                @click.stop="handleVote(item, 'downvote')"
              >
                <Icon :name="voteIcons.down" class="w-5 h-5" />
              </button>
            </div>
            <div class="flex-1 min-w-0">
              <div class="flex items-start justify-between gap-2 mb-1">
                <h3 class="font-medium flex items-center gap-1.5">
                  <Icon
                    v-if="item.isPinned"
                    name="lucide:pin"
                    class="w-3.5 h-3.5 text-primary shrink-0"
                    data-testid="public-feedback-pinned-icon"
                  />
                  <a :href="paths.post(item)" class="hover:underline" @click="handleFeedbackLinkClick($event, item)">{{
                    item.title
                  }}</a>
                </h3>
                <div class="flex items-center gap-2 shrink-0">
                  <span
                    class="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium"
                    :class="
                      statusClasses[item.status] || 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-200'
                    "
                  >
                    {{ formatStatus(item.status) }}
                  </span>
                  <span
                    v-if="item.category"
                    class="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium"
                    :style="{ backgroundColor: item.category.color + '20', color: item.category.color }"
                  >
                    <span
                      v-if="item.category.icon"
                      :data-testid="`public-feedback-category-icon-${item.id}`"
                      class="mr-1"
                    >
                      {{ item.category.icon }}
                    </span>
                    {{ item.category.name }}
                  </span>
                  <span
                    v-if="item.tag && feedbackTypeLabel(item.tag)"
                    class="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-muted text-muted-foreground"
                  >
                    {{ feedbackTypeLabel(item.tag) }}
                  </span>
                  <Badge
                    v-if="item.sourceLabel"
                    variant="secondary"
                    class="gap-1 font-normal"
                    :data-testid="`public-feedback-source-${item.id}`"
                  >
                    <Icon name="lucide:app-window" class="w-3 h-3" />
                    Added from {{ item.sourceLabel }}
                  </Badge>
                </div>
              </div>
              <p v-if="item.body" class="text-sm text-muted-foreground line-clamp-2 mb-2">
                {{ item.body }}
              </p>
              <div class="flex items-center gap-4 text-xs text-muted-foreground">
                <span v-if="item.isOwn" class="text-primary font-medium">
                  <Icon name="lucide:star" class="w-3 h-3 inline" />
                  Your submission
                </span>
                <span v-else-if="item.authorName">
                  <Icon name="lucide:user" class="w-3 h-3 inline" />
                  {{ item.authorName }}
                </span>
                <span>
                  <Icon name="lucide:calendar" class="w-3 h-3 inline" />
                  {{ formatDate(item.createdAt) }}
                </span>
                <span v-if="item.commentCount > 0">
                  <Icon name="lucide:message-circle" class="w-3 h-3 inline" />
                  {{ item.commentCount }}
                </span>
                <span class="ml-auto text-primary">View details</span>
              </div>
            </div>
          </div>
        </div>

        <!-- Infinite scroll sentinel -->
        <div ref="scrollSentinel" class="h-4" />
        <!-- Loading more indicator -->
        <div v-if="feedbackLoading && feedbackItems.length > 0" class="flex justify-center py-6">
          <Icon name="lucide:loader-2" class="w-5 h-5 animate-spin text-muted-foreground" />
        </div>
      </div>
    </template>

    <!-- Product list: several public products and none chosen yet -->
    <div v-else-if="!productMissing" data-testid="public-product-list" class="grid gap-3 sm:grid-cols-2">
      <NuxtLink
        v-for="product in products"
        :key="product.id"
        :to="paths.product(product.slug)"
        class="rounded-lg border bg-card p-5 transition-colors hover:bg-accent/50"
      >
        <h2 class="font-semibold">{{ product.name }}</h2>
        <p v-if="product.description" class="text-sm text-muted-foreground mt-1">{{ product.description }}</p>
        <span class="mt-3 inline-flex items-center text-sm text-primary">
          Open feedback board
          <Icon name="lucide:arrow-right" class="w-4 h-4 ml-1" />
        </span>
      </NuxtLink>
    </div>

    <!-- Submit Feedback Dialog -->
    <Dialog :open="showSubmitDialog" @update:open="showSubmitDialog = $event">
      <DialogContent class="sm:max-w-[500px]">
        <DialogHeader>
          <h2 class="text-lg font-semibold">Submit Feedback</h2>
          <p class="text-sm text-muted-foreground">Share your ideas, report bugs, or suggest improvements.</p>
        </DialogHeader>
        <div class="space-y-4 py-4">
          <div class="space-y-2">
            <Label for="fb-title">Title</Label>
            <Input id="fb-title" v-model="submitForm.title" placeholder="Brief summary of your feedback" />
          </div>
          <div class="space-y-2">
            <Label for="fb-body">Description</Label>
            <textarea
              id="fb-body"
              v-model="submitForm.body"
              rows="4"
              placeholder="Describe your feedback in detail..."
              class="flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            />
          </div>
          <div class="space-y-2">
            <Label for="fb-category">Category</Label>
            <select
              id="fb-category"
              v-model="submitForm.categoryId"
              class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            >
              <option value="">Select a category</option>
              <option v-for="cat in projectData.categories" :key="cat.id" :value="cat.id">{{ cat.name }}</option>
            </select>
          </div>
          <FeedbackAttachmentPicker
            ref="attachmentPicker"
            :project-id="projectData.project.id"
            :disabled="isSubmitting"
            @change="attachmentState = $event"
          />
          <div
            v-if="currentUser"
            class="flex items-center gap-2 rounded-md bg-muted/50 px-3 py-2 text-sm text-muted-foreground"
          >
            <Icon name="lucide:user-check" class="w-3.5 h-3.5 shrink-0" />
            Submitting as {{ currentUser.name }}
          </div>
          <template v-else>
            <div class="space-y-2">
              <Label for="fb-name">Your Name</Label>
              <Input id="fb-name" v-model="submitForm.authorName" placeholder="John Doe" />
            </div>
            <div class="space-y-2">
              <Label for="fb-email">Email (optional)</Label>
              <Input id="fb-email" v-model="submitForm.authorEmail" type="email" placeholder="you@example.com" />
              <p class="text-xs text-muted-foreground">
                Provide your email to receive updates on comments and status changes.
              </p>
            </div>
          </template>
        </div>
        <DialogFooter>
          <Button variant="outline" @click="showSubmitDialog = false">Cancel</Button>
          <Button
            :disabled="
              isSubmitting ||
              attachmentState.busy ||
              !submitForm.title ||
              !submitForm.body ||
              (!currentUser && !submitForm.authorName)
            "
            @click="submitFeedback"
          >
            <Icon v-if="isSubmitting" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
            Submit
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog :open="showDetailsDialog" @update:open="handleDetailsDialogChange">
      <DialogContent class="sm:max-w-[900px] p-0 gap-0 overflow-hidden max-h-[90vh] flex flex-col">
        <DialogTitle class="sr-only">Feedback details</DialogTitle>

        <!-- Loading -->
        <div v-if="detailsLoading" class="p-6 space-y-4">
          <Skeleton class="h-7 w-3/4" />
          <Skeleton class="h-24 w-full" />
          <Skeleton class="h-5 w-1/2" />
          <Skeleton class="h-16 w-full" />
        </div>

        <!-- Error -->
        <div v-else-if="detailsError" class="p-6">
          <div class="rounded-md border border-destructive/30 bg-destructive/5 p-4">
            <p class="text-sm text-destructive">{{ detailsError }}</p>
            <Button class="mt-3" size="sm" variant="outline" @click="retryLoadDetails">Retry</Button>
          </div>
        </div>

        <!-- Two-column layout -->
        <div v-else-if="selectedFeedback" class="flex flex-col sm:flex-row min-h-0 flex-1 overflow-hidden">
          <!-- Left: main content + comments -->
          <div class="flex-1 overflow-y-auto p-6 space-y-5">
            <!-- Title + vote -->
            <div>
              <div class="flex items-start justify-between gap-2 mb-3">
                <h2 class="text-xl font-bold flex-1">{{ selectedFeedback.title }}</h2>
                <div class="flex items-center gap-2 shrink-0">
                  <button
                    class="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                    :title="linkCopied ? 'Link copied' : 'Copy link'"
                    :aria-label="linkCopied ? 'Link copied' : 'Copy link to this feedback'"
                    data-testid="public-feedback-copy-link"
                    @click="copyFeedbackLink"
                  >
                    <Icon :name="linkCopied ? 'lucide:check' : 'lucide:link'" class="w-4 h-4" />
                  </button>
                  <DropdownMenu v-if="isAdmin">
                    <DropdownMenuTrigger as-child>
                      <button
                        class="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                      >
                        <Icon name="lucide:more-horizontal" class="w-4 h-4" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem @click="adminTogglePin">
                        <Icon
                          :name="selectedFeedback.isPinned ? 'lucide:pin-off' : 'lucide:pin'"
                          class="w-4 h-4 mr-2"
                        />
                        {{ selectedFeedback.isPinned ? 'Unpin' : 'Pin' }}
                      </DropdownMenuItem>
                      <DropdownMenuItem @click="adminToggleHide">
                        <Icon
                          :name="selectedFeedback.isHidden ? 'lucide:eye' : 'lucide:eye-off'"
                          class="w-4 h-4 mr-2"
                        />
                        {{ selectedFeedback.isHidden ? 'Make visible' : 'Hide from public' }}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem class="text-destructive focus:text-destructive" @click="adminDeleteFeedback">
                        <Icon name="lucide:trash-2" class="w-4 h-4 mr-2" />
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <div
                    class="flex flex-col items-center gap-0.5"
                    :class="votingIds.has(selectedFeedbackId) ? 'opacity-50' : ''"
                  >
                    <button
                      class="flex items-center justify-center w-8 h-8 rounded-md hover:bg-accent transition-colors disabled:pointer-events-none"
                      :class="
                        selectedFeedback.voteType === 'upvote'
                          ? 'text-primary'
                          : 'text-muted-foreground hover:text-foreground'
                      "
                      :title="selectedFeedback.voteType === 'upvote' ? 'Remove upvote' : 'Upvote'"
                      :disabled="votingIds.has(selectedFeedbackId)"
                      @click="voteFromDetails('upvote')"
                    >
                      <Icon :name="voteIcons.up" class="w-5 h-5" />
                    </button>
                    <span class="text-sm font-semibold leading-none">{{ selectedFeedback.voteCount }}</span>
                    <button
                      class="flex items-center justify-center w-8 h-8 rounded-md hover:bg-accent transition-colors disabled:pointer-events-none"
                      :class="
                        selectedFeedback.voteType === 'downvote'
                          ? 'text-destructive'
                          : 'text-muted-foreground hover:text-foreground'
                      "
                      :title="selectedFeedback.voteType === 'downvote' ? 'Remove downvote' : 'Downvote'"
                      :disabled="votingIds.has(selectedFeedbackId)"
                      @click="voteFromDetails('downvote')"
                    >
                      <Icon :name="voteIcons.down" class="w-5 h-5" />
                    </button>
                  </div>
                </div>
              </div>
              <p v-if="selectedFeedback.body" class="text-sm text-muted-foreground whitespace-pre-line">
                {{ selectedFeedback.body }}
              </p>
              <p v-else class="text-sm text-muted-foreground italic">No description provided.</p>
              <FeedbackAttachmentList :key="selectedFeedback.id" :feedback-id="selectedFeedback.id" />
            </div>

            <Separator />

            <!-- Comments section -->
            <div class="pt-1">
              <div class="flex items-center border-b pb-2 mb-4">
                <span class="text-sm font-semibold">
                  Comments
                  <span class="text-muted-foreground font-normal ml-1">{{ selectedFeedbackComments.length }}</span>
                </span>
              </div>

              <div v-if="selectedFeedbackComments.length === 0" class="py-6 text-center text-sm text-muted-foreground">
                No comments yet. Be the first to share your thoughts.
              </div>
              <div v-else class="space-y-5">
                <div v-for="comment in selectedFeedbackComments" :key="comment.id" class="flex items-start gap-3">
                  <Avatar class="h-8 w-8 shrink-0">
                    <AvatarImage v-if="comment.author?.image" :src="comment.author.image" />
                    <AvatarFallback class="text-xs">{{ commentAuthorInitialsStr(comment) }}</AvatarFallback>
                  </Avatar>
                  <div class="flex-1 min-w-0">
                    <div class="flex items-center gap-2 mb-1">
                      <span class="text-sm font-medium">{{ formatCommentAuthor(comment) }}</span>
                      <span class="text-xs text-muted-foreground">{{ formatDate(comment.createdAt) }}</span>
                      <span v-if="comment.isEdited" class="text-xs text-muted-foreground italic">(edited)</span>
                      <div v-if="comment.canEdit" class="ml-auto flex items-center gap-1">
                        <button
                          class="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                          :data-testid="`comment-edit-btn-${comment.id}`"
                          @click="startEditComment(comment)"
                        >
                          <Icon name="lucide:pencil" class="w-3.5 h-3.5" />
                        </button>
                        <button
                          class="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors"
                          :data-testid="`comment-delete-btn-${comment.id}`"
                          @click="deleteComment(comment)"
                        >
                          <Icon name="lucide:trash-2" class="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <template v-if="editingCommentId === comment.id">
                      <textarea
                        v-model="editingCommentBody"
                        rows="3"
                        :disabled="isSavingComment"
                        class="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50"
                      />
                      <div class="flex items-center gap-2 mt-2">
                        <Button size="sm" variant="outline" :disabled="isSavingComment" @click="cancelEditComment">
                          Cancel
                        </Button>
                        <Button
                          size="sm"
                          :disabled="!editingCommentBody.trim() || isSavingComment"
                          @click="saveEditComment(comment)"
                        >
                          <Icon v-if="isSavingComment" name="lucide:loader-2" class="w-3.5 h-3.5 mr-1.5 animate-spin" />
                          Save
                        </Button>
                      </div>
                    </template>
                    <p v-else class="text-sm whitespace-pre-line">{{ comment.body }}</p>
                  </div>
                </div>
              </div>

              <!-- Comment form -->
              <div class="mt-6 space-y-3 border-t pt-4">
                <textarea
                  v-model="detailCommentBody"
                  placeholder="Write a comment..."
                  rows="3"
                  :disabled="isSubmittingDetailComment"
                  class="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50"
                />
                <div class="flex items-center justify-between gap-2">
                  <p v-if="detailCommentError" class="text-xs text-destructive">{{ detailCommentError }}</p>
                  <div v-else />
                  <Button
                    size="sm"
                    :disabled="!detailCommentBody.trim() || isSubmittingDetailComment"
                    @click="openCommentOptions"
                  >
                    <Icon v-if="isSubmittingDetailComment" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
                    Post Comment
                  </Button>
                </div>
              </div>
            </div>
          </div>

          <!-- Right: metadata sidebar -->
          <div
            class="sm:w-[220px] shrink-0 overflow-y-auto border-t sm:border-t-0 sm:border-l bg-muted/20 px-5 pb-5 pt-10 space-y-4"
          >
            <!-- Status -->
            <div class="space-y-1.5">
              <p class="text-sm text-muted-foreground">Status</p>
              <span
                class="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium"
                :class="
                  statusClasses[selectedFeedback.status] ||
                  'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-200'
                "
              >
                {{ formatStatus(selectedFeedback.status) }}
              </span>
            </div>

            <!-- Board (Category) -->
            <div v-if="selectedFeedback.category" class="space-y-1.5">
              <p class="text-sm text-muted-foreground">Board</p>
              <div class="flex items-center gap-1.5 text-sm">
                <span v-if="selectedFeedback.category.icon">{{ selectedFeedback.category.icon }}</span>
                <Icon v-else name="lucide:layout-list" class="w-3.5 h-3.5 text-muted-foreground" />
                <span>{{ selectedFeedback.category.name }}</span>
              </div>
            </div>

            <!-- Tag -->
            <div v-if="selectedFeedback.tag" class="space-y-1.5">
              <p class="text-sm text-muted-foreground">Tag</p>
              <Badge variant="secondary">
                {{ feedbackTypeLabel(selectedFeedback.tag) || selectedFeedback.tag }}
              </Badge>
            </div>

            <!-- Source -->
            <div v-if="selectedFeedback.sourceLabel" class="space-y-1.5">
              <p class="text-sm text-muted-foreground">Source</p>
              <Badge variant="secondary" class="gap-1">
                <Icon name="lucide:app-window" class="w-3 h-3" />
                Added from {{ selectedFeedback.sourceLabel }}
              </Badge>
            </div>

            <!-- Date -->
            <div class="space-y-1.5">
              <p class="text-sm text-muted-foreground">Date</p>
              <p class="text-sm">{{ formatDate(selectedFeedback.createdAt) }}</p>
            </div>

            <!-- Author -->
            <div class="space-y-1.5">
              <p class="text-sm text-muted-foreground">Author</p>
              <div class="flex items-center gap-2">
                <Avatar class="h-6 w-6">
                  <AvatarImage v-if="selectedFeedback.author?.image" :src="selectedFeedback.author.image" />
                  <AvatarFallback class="text-[10px]">{{ selectedFeedbackAuthorInitials }}</AvatarFallback>
                </Avatar>
                <span class="text-sm">{{
                  selectedFeedback.authorName || selectedFeedback.author?.name || 'Anonymous'
                }}</span>
              </div>
            </div>

            <Separator />

            <!-- Subscribe to post -->
            <div class="space-y-2">
              <p class="text-sm font-semibold">Subscribe to post</p>
              <p class="text-xs text-muted-foreground">
                Get notified when the status changes or new comments are posted.
              </p>

              <!-- Logged-in: channel selection + toggle -->
              <template v-if="currentUser">
                <div v-if="!detailIsSubscribed" class="space-y-2">
                  <div class="flex gap-1 rounded-md border p-0.5">
                    <button
                      v-for="opt in [
                        { value: 'both', label: 'Both', icon: 'lucide:bell-ring' },
                        { value: 'app', label: 'App', icon: 'lucide:smartphone' },
                        { value: 'email', label: 'Email', icon: 'lucide:mail' },
                      ]"
                      :key="opt.value"
                      class="flex-1 flex items-center justify-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors"
                      :class="
                        detailSubscribeChannel === opt.value
                          ? 'bg-primary text-primary-foreground'
                          : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                      "
                      @click="detailSubscribeChannel = opt.value"
                    >
                      <Icon :name="opt.icon" class="w-3 h-3" />
                      {{ opt.label }}
                    </button>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    class="w-full"
                    :disabled="detailSubscribeLoading"
                    @click="toggleSubscription"
                  >
                    <Icon
                      :name="detailSubscribeLoading ? 'lucide:loader-2' : 'lucide:bell'"
                      class="w-4 h-4 mr-2"
                      :class="detailSubscribeLoading ? 'animate-spin' : ''"
                    />
                    Get notified
                  </Button>
                </div>
                <div v-else class="space-y-2">
                  <div class="flex items-center gap-2 text-xs text-muted-foreground">
                    <Icon name="lucide:check-circle" class="w-3.5 h-3.5 text-green-500" />
                    <span>
                      Subscribed via
                      {{ detailSubscribeChannel === 'both' ? 'app & email' : detailSubscribeChannel }}
                    </span>
                  </div>
                  <div class="flex gap-1 rounded-md border p-0.5">
                    <button
                      v-for="opt in [
                        { value: 'both', label: 'Both', icon: 'lucide:bell-ring' },
                        { value: 'app', label: 'App', icon: 'lucide:smartphone' },
                        { value: 'email', label: 'Email', icon: 'lucide:mail' },
                      ]"
                      :key="opt.value"
                      class="flex-1 flex items-center justify-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors"
                      :class="
                        detailSubscribeChannel === opt.value
                          ? 'bg-primary text-primary-foreground'
                          : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                      "
                      @click="updateSubscriptionChannel(opt.value)"
                    >
                      <Icon :name="opt.icon" class="w-3 h-3" />
                      {{ opt.label }}
                    </button>
                  </div>
                  <Button
                    size="sm"
                    variant="default"
                    class="w-full"
                    :disabled="detailSubscribeLoading"
                    @click="toggleSubscription"
                  >
                    <Icon
                      :name="detailSubscribeLoading ? 'lucide:loader-2' : 'lucide:bell-off'"
                      class="w-4 h-4 mr-2"
                      :class="detailSubscribeLoading ? 'animate-spin' : ''"
                    />
                    Unsubscribe
                  </Button>
                </div>
              </template>

              <!-- Anonymous: email prompt inline (email channel only) -->
              <template v-else>
                <div v-if="!detailSubscribeSuccess" class="space-y-2">
                  <Input
                    v-model="detailSubscribeEmail"
                    type="email"
                    placeholder="your@email.com"
                    class="h-8 text-sm"
                    :disabled="detailSubscribeLoading"
                    @keydown.enter="subscribeAnonymous"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    class="w-full"
                    :disabled="detailSubscribeLoading || !detailSubscribeEmail"
                    @click="subscribeAnonymous"
                  >
                    <Icon
                      :name="detailSubscribeLoading ? 'lucide:loader-2' : 'lucide:bell'"
                      class="w-4 h-4 mr-2"
                      :class="detailSubscribeLoading ? 'animate-spin' : ''"
                    />
                    Notify me
                  </Button>
                </div>
                <div v-else class="flex items-center gap-2 text-sm text-green-600 dark:text-green-400">
                  <Icon name="lucide:check-circle" class="w-4 h-4 shrink-0" />
                  <span>Subscribed! Check your inbox for a confirmation.</span>
                </div>
              </template>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>

    <!-- Comment Options Dialog -->
    <Dialog :open="showCommentOptionsModal" @update:open="showCommentOptionsModal = $event">
      <DialogContent class="sm:max-w-[400px]">
        <DialogHeader>
          <h2 class="text-lg font-semibold">How would you like to post?</h2>
          <p class="text-sm text-muted-foreground">Choose how to submit your comment.</p>
        </DialogHeader>

        <!-- Option selection -->
        <div v-if="!commentOptionSelected" class="space-y-3 py-2">
          <a
            v-if="!currentUser"
            :href="mainAppUrl + '/login?redirect=' + authRedirectTarget"
            class="flex items-center gap-3 w-full rounded-md border px-4 py-3 text-sm font-medium hover:bg-accent transition-colors"
          >
            <Icon name="lucide:log-in" class="w-4 h-4 shrink-0" />
            <div class="text-left">
              <p class="font-medium">Log in</p>
              <p class="text-xs text-muted-foreground font-normal">Comment with your account</p>
            </div>
          </a>
          <button
            class="flex items-center gap-3 w-full rounded-md border px-4 py-3 text-sm font-medium hover:bg-accent transition-colors text-left"
            @click="submitAsAnon"
          >
            <Icon name="lucide:user-x" class="w-4 h-4 shrink-0" />
            <div>
              <p class="font-medium">Continue as guest</p>
              <p class="text-xs text-muted-foreground font-normal">Post anonymously without notifications</p>
            </div>
          </button>
          <button
            class="flex items-center gap-3 w-full rounded-md border px-4 py-3 text-sm font-medium hover:bg-accent transition-colors text-left"
            @click="commentOptionSelected = 'notify'"
          >
            <Icon name="lucide:bell" class="w-4 h-4 shrink-0" />
            <div>
              <p class="font-medium">Get notified</p>
              <p class="text-xs text-muted-foreground font-normal">Enter your name and email for updates</p>
            </div>
          </button>
        </div>

        <!-- Notify form -->
        <div v-else-if="commentOptionSelected === 'notify'" class="space-y-4 py-2">
          <div class="space-y-2">
            <Label>Your name <span class="text-destructive">*</span></Label>
            <Input v-model="commentOptionName" placeholder="John Doe" :disabled="isSubmittingDetailComment" />
          </div>
          <div class="space-y-2">
            <Label>Email <span class="text-muted-foreground text-xs font-normal">(optional)</span></Label>
            <Input
              v-model="commentOptionEmail"
              type="email"
              placeholder="you@example.com"
              :disabled="isSubmittingDetailComment"
            />
            <p class="text-xs text-muted-foreground">Receive email updates on replies and status changes.</p>
          </div>
          <div class="flex justify-end gap-2 pt-1">
            <Button variant="outline" :disabled="isSubmittingDetailComment" @click="commentOptionSelected = null">
              Back
            </Button>
            <Button :disabled="!commentOptionName.trim() || isSubmittingDetailComment" @click="submitWithNotify">
              <Icon v-if="isSubmittingDetailComment" name="lucide:loader-2" class="w-4 h-4 mr-2 animate-spin" />
              Post Comment
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script>
import { toast } from 'vue-sonner'
import { feedbackBoardQuery, publicApiBase, publicCache, publicCacheKey, publicCacheScope } from '~/lib/public-cache'
import { publicBoardFiltersQuery, readPublicBoardFilters } from '~/lib/feedback-filters'
import { feedbackIdFromRef } from '~/lib/public-site-path'

const FEEDBACK_DETAILS_PREFETCH_CACHE_TTL_MS = 30_000
const FEEDBACK_DETAILS_PREFETCH_LIMIT = 3

const FEEDBACK_TYPE_OPTIONS = [
  { value: 'feature_request', label: 'Feature Request' },
  { value: 'bug_report', label: 'Bug Report' },
  { value: 'improvement', label: 'Improvement' },
  { value: 'question', label: 'Question' },
  { value: 'other', label: 'Other' },
]

export default {
  name: 'PublicFeedbackBoard',
  props: {
    orgSlug: { type: String, required: true },
    projectSlug: { type: String, required: true },
    productSlug: { type: String, default: null },
    // Everything below comes from PublicProjectShell
    projectData: { type: Object, required: true },
    paths: { type: Object, required: true },
    currentUser: { type: Object, default: null },
    mainAppUrl: { type: String, default: '' },
    authRedirectTarget: { type: String, default: '' },
    // Silently re-fetches the project (stats change after a submit)
    reloadProject: { type: Function, default: () => Promise.resolve() },
    /** `p/<post>` segment: open this feedback item's details (its own page) */
    feedbackRef: { type: String, default: null },
  },
  data() {
    return {
      feedbackItems: [],
      feedbackLoading: true,
      feedbackError: null,
      feedbackSeq: 0,
      showSubmitDialog: false,
      showDetailsDialog: false,
      isSubmitting: false,
      detailsLoading: false,
      detailsError: null,
      selectedFeedbackId: null,
      // Address to restore when the details close; null when the visitor landed on the item's own URL
      detailsReturnPath: null,
      linkCopied: false,
      selectedFeedback: null,
      selectedFeedbackComments: [],
      detailCommentBody: '',
      isSubmittingDetailComment: false,
      detailCommentError: null,
      showCommentOptionsModal: false,
      commentOptionSelected: null,
      commentOptionName: '',
      commentOptionEmail: '',
      isAdmin: false,
      // Kept in the address, so a filtered board can be shared (lib/feedback-filters.ts)
      filters: readPublicBoardFilters(this.$route.query, {
        statuses: (this.projectData.statuses || []).map((status) => status.value),
        categoryIds: (this.projectData.categories || []).map((category) => category.id),
        tags: FEEDBACK_TYPE_OPTIONS.map((tag) => tag.value),
      }),
      pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
      submitForm: { title: '', body: '', categoryId: '', authorName: '', authorEmail: '' },
      attachmentState: { ids: [], busy: false },
      feedbackDetailsPrefetchCache: {},
      feedbackDetailsRequests: {},
      votingIds: new Set(),
      detailIsSubscribed: false,
      detailSubscribeChannel: 'both',
      detailSubscribeLoading: false,
      detailSubscribeEmail: '',
      detailSubscribeSuccess: false,
      editingCommentId: null,
      editingCommentBody: '',
      isSavingComment: false,
      statusClasses: {
        open: 'bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200',
        in_progress: 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200',
        planned: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200',
        completed: 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200',
        closed: 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-200',
        declined: 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200',
      },
      feedbackTypeOptions: FEEDBACK_TYPE_OPTIONS,
    }
  },
  computed: {
    voteIcons() {
      const style = this.projectData?.project?.settings?.voteStyle || 'arrows'
      const map = {
        arrows: { up: 'lucide:chevron-up', down: 'lucide:chevron-down' },
        thumbs: { up: 'lucide:thumbs-up', down: 'lucide:thumbs-down' },
        rockets: { up: 'lucide:rocket', down: 'lucide:thumbs-down' },
        hearts: { up: 'lucide:heart', down: 'lucide:heart-off' },
        stars: { up: 'lucide:star', down: 'lucide:star-off' },
        zap: { up: 'lucide:zap', down: 'lucide:zap-off' },
        plusminus: { up: 'lucide:plus', down: 'lucide:minus' },
      }
      return map[style] || map.arrows
    },
    projectApiBase() {
      return publicApiBase(this.orgSlug, this.projectSlug)
    },
    cacheScope() {
      return publicCacheScope(this.orgSlug, this.projectSlug)
    },
    products() {
      return this.projectData.products || []
    },
    // The project's statuses that are shown publicly
    statuses() {
      return this.projectData.statuses || []
    },
    statusTiles() {
      const { stats } = this.projectData
      return [
        { value: 'open', label: 'Open', count: stats.open, class: 'text-orange-600' },
        { value: 'in_progress', label: 'In Progress', count: stats.inProgress, class: 'text-blue-600' },
        { value: 'completed', label: 'Completed', count: stats.completed, class: 'text-green-600' },
      ].filter((tile) => this.statuses.some((status) => status.value === tile.value))
    },
    // A board URL that names a product which does not exist (or is not public)
    productMissing() {
      return Boolean(this.productSlug) && !this.currentProduct
    },
    hasMultipleProducts() {
      return this.products.length > 1
    },
    // The product whose board is shown. A single public product is the board
    // itself; with several, a slug in the URL picks one and without it the
    // visitor chooses from the product list.
    currentProduct() {
      if (this.productSlug) return this.products.find((p) => p.slug === this.productSlug) || null
      return this.products.length === 1 ? this.products[0] : null
    },
    feedbackApiPath() {
      return `${this.projectApiBase}/products/${encodeURIComponent(this.currentProduct?.slug || '')}/feedback`
    },
    selectedFeedbackAuthorInitials() {
      const name = this.selectedFeedback?.authorName || this.selectedFeedback?.author?.name || '?'
      return name
        .split(' ')
        .map((n) => n[0])
        .join('')
        .toUpperCase()
        .slice(0, 2)
    },
  },
  watch: {
    // The board stays mounted across routes; an item URL reached by history navigation opens it too
    feedbackRef(ref) {
      if (ref && !(this.showDetailsDialog && this.selectedFeedbackId === feedbackIdFromRef(ref))) {
        this.openFeedbackFromUrl()
      }
    },
    showSubmitDialog(isOpen) {
      // The picker discards unsubmitted uploads when the dialog closes.
      if (!isOpen) this.attachmentState = { ids: [], busy: false }
    },
    currentUser: {
      immediate: true,
      handler(user) {
        if (user) {
          this.submitForm.authorName = user.name || ''
          this.submitForm.authorEmail = user.email || ''
        }
        this.checkAdminStatus()
      },
    },
  },
  beforeUnmount() {
    if (import.meta.client && this.scrollObserver) {
      this.scrollObserver.disconnect()
    }
  },

  async mounted() {
    // The item's own URL opens its details right away, over whichever board is shown
    this.openFeedbackFromUrl()
    if (this.currentProduct) await this.loadFeedback()
  },
  methods: {
    applyFeedbackPage(data, isFirstPage) {
      // Copies: items are mutated in place (votes), the cache keeps pristine data
      const newItems = this.mergeWithLocalVotes((data?.items || []).map((item) => ({ ...item })))
      if (isFirstPage) {
        this.feedbackItems = newItems
        this.warmVisibleFeedbackDetails()
        this.$nextTick(() => this.setupScrollObserver())
      } else {
        this.feedbackItems = [...this.feedbackItems, ...newItems]
      }
      this.pagination = data?.pagination ? { ...data.pagination } : this.pagination
    },
    // First page is served from the shared cache (instantly after a tab prefetch or revisit, then revalidated)
    async loadFeedback({ force = false } = {}) {
      if (!this.currentProduct) return
      const seq = ++this.feedbackSeq
      const page = this.pagination.page
      const isFirstPage = page === 1
      const query = feedbackBoardQuery({
        page,
        limit: this.pagination.limit,
        sortBy: this.filters.sortBy,
        status: this.filters.status,
        categoryId: this.filters.categoryId,
        tag: this.filters.tag,
      })
      const key = publicCacheKey(this.cacheScope, 'feedback', `${this.currentProduct.slug}?${query}`)
      const fetcher = () => $fetch(`${this.feedbackApiPath}?${query}`)
      this.feedbackError = null
      const hit = isFirstPage && !force ? publicCache.peek(key) : null
      if (hit) {
        this.applyFeedbackPage(hit.data?.data, true)
        this.feedbackLoading = false
        if (!hit.stale) return
      } else {
        this.feedbackLoading = true
      }
      try {
        const response = isFirstPage
          ? await publicCache.load(key, fetcher, { force: force || Boolean(hit) })
          : await fetcher()
        if (seq !== this.feedbackSeq) return
        this.applyFeedbackPage(response?.data, isFirstPage)
      } catch (err) {
        if (seq !== this.feedbackSeq) return
        console.error('Error loading feedback:', err)
        if (!isFirstPage) this.pagination.page = page - 1
        else if (!hit) this.feedbackError = 'Failed to load feedback.'
      } finally {
        if (seq === this.feedbackSeq) this.feedbackLoading = false
      }
    },
    // Votes, comments and moderation change what the cached boards and roadmap show
    invalidateBoardCache() {
      publicCache.clear(`${this.cacheScope}/feedback/`)
      publicCache.clear(`${this.cacheScope}/roadmap/`)
    },
    onFiltersChange() {
      this.$router.replace({ query: publicBoardFiltersQuery(this.$route.query, this.filters) }).catch(() => {})
      this.resetFeedback()
    },
    resetFeedback() {
      this.pagination.page = 1
      this.feedbackItems = []
      this.loadFeedback()
    },
    loadMore() {
      if (this.feedbackLoading || this.pagination.page >= this.pagination.totalPages) return
      this.pagination.page++
      this.loadFeedback()
    },
    setupScrollObserver() {
      if (!import.meta.client || !this.$refs.scrollSentinel) return
      if (this.scrollObserver) this.scrollObserver.disconnect()
      this.scrollObserver = new IntersectionObserver(
        (entries) => {
          if (entries[0].isIntersecting) {
            this.loadMore()
          }
        },
        { rootMargin: '200px' }
      )
      this.scrollObserver.observe(this.$refs.scrollSentinel)
    },
    async submitFeedback() {
      const authorName = this.submitForm.authorName.trim()
      const authorEmail = this.submitForm.authorEmail.trim()
      if (!this.submitForm.title || !this.submitForm.body || (!this.currentUser && !authorName)) return

      const payload = {
        title: this.submitForm.title,
        body: this.submitForm.body,
        categoryId: this.submitForm.categoryId || null,
        ...(this.attachmentState.ids.length ? { attachmentIds: this.attachmentState.ids } : {}),
        ...(!this.currentUser && authorName ? { authorName } : {}),
        ...(!this.currentUser && authorEmail ? { authorEmail } : {}),
      }

      this.isSubmitting = true
      try {
        const response = await $fetch(this.feedbackApiPath, {
          method: 'POST',
          body: payload,
        })
        if (response?.data?.isPublic === false) {
          toast.success('Thanks! Your feedback will appear here once the team has reviewed it.')
        }
        this.$refs.attachmentPicker?.clear()
        this.attachmentState = { ids: [], busy: false }
        this.showSubmitDialog = false
        this.submitForm = { title: '', body: '', categoryId: '', authorName: '', authorEmail: '' }
        this.pagination.page = 1
        this.filters.sortBy = 'createdAt'
        this.invalidateBoardCache()
        await this.loadFeedback({ force: true })
        await this.reloadProject()
      } catch (err) {
        console.error('Error submitting feedback:', err)
        alert(err?.data?.error?.message || 'Failed to submit feedback. Please try again.')
      } finally {
        this.isSubmitting = false
      }
    },
    async openFeedbackDetails(item) {
      if (!item?.id) return
      this.showDetailsDialog = true
      this.selectedFeedbackId = item.id
      // Give the open item its own address (shareable, survives reload) without leaving the board
      if (import.meta.client) {
        this.detailsReturnPath = window.location.pathname + window.location.search
        this.replaceAddress(this.paths.post(item))
      }
      await this.loadFeedbackDetails(item.id)
    },
    async openFeedbackFromUrl() {
      if (!this.feedbackRef) return
      this.detailsReturnPath = null
      this.showDetailsDialog = true
      this.selectedFeedbackId = feedbackIdFromRef(this.feedbackRef)
      await this.loadFeedbackDetails(this.selectedFeedbackId)
    },
    // The title is a real link (crawlers, new tabs); a plain click opens the details in place
    handleFeedbackLinkClick(event, item) {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
        event.stopPropagation()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      this.openFeedbackDetails(item)
    },
    replaceAddress(path) {
      // Keeps the router's history state; only the visible URL changes
      if (window.location.pathname + window.location.search !== path) {
        window.history.replaceState(window.history.state, '', path)
      }
    },
    async copyFeedbackLink() {
      if (!this.selectedFeedback || !import.meta.client) return
      try {
        await navigator.clipboard.writeText(window.location.origin + this.paths.post(this.selectedFeedback))
        this.linkCopied = true
        setTimeout(() => (this.linkCopied = false), 2000)
      } catch (err) {
        console.error('Could not copy link:', err)
      }
    },
    restoreAddressAfterDetails() {
      if (!import.meta.client) return
      if (this.detailsReturnPath) {
        this.replaceAddress(this.detailsReturnPath)
        this.detailsReturnPath = null
        return
      }
      if (!this.feedbackRef) return
      // Landed on the item's own URL: continue on the board it belongs to
      const product = this.selectedFeedback?.product
      const path = product?.slug && this.products.length > 1 ? this.paths.product(product.slug) : this.paths.feedback
      navigateTo(path, { replace: true })
    },
    handleDetailsDialogChange(isOpen) {
      this.showDetailsDialog = isOpen
      if (!isOpen) {
        this.restoreAddressAfterDetails()
        this.linkCopied = false
        this.detailsError = null
        this.detailCommentBody = ''
        this.detailCommentError = null
        this.showCommentOptionsModal = false
        this.commentOptionSelected = null
        this.commentOptionName = ''
        this.commentOptionEmail = ''
        this.editingCommentId = null
        this.editingCommentBody = ''
      }
    },
    async retryLoadDetails() {
      if (!this.selectedFeedbackId) return
      await this.loadFeedbackDetails(this.selectedFeedbackId)
    },
    warmVisibleFeedbackDetails() {
      for (const item of this.feedbackItems.slice(0, FEEDBACK_DETAILS_PREFETCH_LIMIT)) {
        this.warmFeedbackDetails(item.id)
      }
    },
    warmFeedbackDetails(feedbackId) {
      if (!feedbackId) return
      this.fetchFeedbackDetailsPayload(feedbackId).catch(() => {})
    },
    getCachedFeedbackDetails(feedbackId) {
      const cached = this.feedbackDetailsPrefetchCache[feedbackId]
      if (!cached) return null
      if (Date.now() - cached.cachedAt > FEEDBACK_DETAILS_PREFETCH_CACHE_TTL_MS) {
        const nextCache = { ...this.feedbackDetailsPrefetchCache }
        delete nextCache[feedbackId]
        this.feedbackDetailsPrefetchCache = nextCache
        return null
      }
      return cached.payload
    },
    async fetchFeedbackDetailsPayload(feedbackId) {
      if (!feedbackId) return null

      const cachedPayload = this.getCachedFeedbackDetails(feedbackId)
      if (cachedPayload) return cachedPayload

      if (this.feedbackDetailsRequests[feedbackId]) {
        return this.feedbackDetailsRequests[feedbackId]
      }

      const request = Promise.all([
        $fetch(`/api/feedback/${feedbackId}`),
        $fetch(`/api/feedback/${feedbackId}/comments`),
      ])
        .then(([feedbackResponse, commentsResponse]) => {
          const payload = {
            feedback: feedbackResponse?.data || null,
            comments: Array.isArray(commentsResponse?.data) ? commentsResponse.data : [],
          }
          this.feedbackDetailsPrefetchCache = {
            ...this.feedbackDetailsPrefetchCache,
            [feedbackId]: { payload, cachedAt: Date.now() },
          }
          return payload
        })
        .finally(() => {
          const nextRequests = { ...this.feedbackDetailsRequests }
          delete nextRequests[feedbackId]
          this.feedbackDetailsRequests = nextRequests
        })

      this.feedbackDetailsRequests = {
        ...this.feedbackDetailsRequests,
        [feedbackId]: request,
      }
      return request
    },
    async loadFeedbackDetails(feedbackId) {
      this.detailsLoading = true
      this.detailsError = null
      try {
        const payload = await this.fetchFeedbackDetailsPayload(feedbackId)
        // An id from another project must not show under this project's branding
        if (payload?.feedback?.project?.slug && payload.feedback.project.slug !== this.projectSlug) {
          this.detailsError = 'This feedback could not be found.'
          this.selectedFeedback = null
          this.selectedFeedbackComments = []
          return
        }
        this.selectedFeedback = payload?.feedback || null
        // Canonical address: the current title slug, whatever slug was opened
        if (import.meta.client && this.showDetailsDialog && this.selectedFeedback && this.feedbackRef) {
          this.replaceAddress(this.paths.post(this.selectedFeedback))
        }
        this.selectedFeedbackComments = Array.isArray(payload?.comments) ? payload.comments : []
        this.detailIsSubscribed = Boolean(payload?.feedback?.isSubscribed)
        this.detailSubscribeChannel = payload?.feedback?.subscribeChannel || 'both'
        this.detailSubscribeEmail = ''
        this.detailSubscribeSuccess = false
      } catch (err) {
        console.error('Error loading feedback details:', err)
        this.detailsError = err?.data?.error?.message || 'Failed to load feedback details'
        this.selectedFeedback = null
        this.selectedFeedbackComments = []
      } finally {
        this.detailsLoading = false
      }
    },
    async handleVote(item, type) {
      if (this.votingIds.has(item.id)) return
      this.votingIds.add(item.id)
      // Optimistic update for instant feedback
      const prevVoteType = item.voteType
      if (prevVoteType === type) {
        // Toggle off same type
        item.voteType = null
        item.hasVoted = false
        item.voteCount += type === 'upvote' ? -1 : 1
      } else if (prevVoteType !== null) {
        // Switch direction
        item.voteType = type
        item.hasVoted = true
        item.voteCount += type === 'upvote' ? 2 : -2
      } else {
        // New vote
        item.voteType = type
        item.hasVoted = true
        item.voteCount += type === 'upvote' ? 1 : -1
      }
      try {
        const response = await $fetch(`/api/feedback/${item.id}/vote`, {
          method: 'POST',
          body: { type },
        })
        const data = response?.data
        item.voteCount = data.voteCount
        item.voteType = data.voteType
        item.hasVoted = data.voted
        this.saveLocalVoteType(item.id, data.voteType)
        this.invalidateBoardCache()
      } catch (err) {
        // Revert optimistic update
        item.voteType = prevVoteType
        item.hasVoted = prevVoteType !== null
        if (prevVoteType === type) {
          item.voteCount += type === 'upvote' ? 1 : -1
        } else if (prevVoteType !== null) {
          item.voteCount += type === 'upvote' ? -2 : 2
        } else {
          item.voteCount += type === 'upvote' ? -1 : 1
        }
        console.error('Error voting:', err)
        alert('Failed to vote. Please try again.')
      } finally {
        this.votingIds.delete(item.id)
      }
    },
    getLocalVoteTypes() {
      if (!import.meta.client) return {}
      try {
        const raw = localStorage.getItem('veerify_vote_types')
        const parsed = raw ? JSON.parse(raw) : {}
        return typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
      } catch {
        return {}
      }
    },
    saveLocalVoteType(feedbackId, voteType) {
      if (!import.meta.client) return
      try {
        const types = this.getLocalVoteTypes()
        if (voteType) {
          types[feedbackId] = voteType
        } else {
          delete types[feedbackId]
        }
        localStorage.setItem('veerify_vote_types', JSON.stringify(types))
      } catch {
        // localStorage might be unavailable (e.g. private browsing with storage blocked)
      }
    },
    mergeWithLocalVotes(items) {
      if (!import.meta.client) return items
      try {
        const localTypes = this.getLocalVoteTypes()
        // Sync localStorage with any server-confirmed votes
        items.forEach((item) => {
          if (item.voteType) localTypes[item.id] = item.voteType
          else if (item.hasVoted) localTypes[item.id] = 'upvote'
        })
        localStorage.setItem('veerify_vote_types', JSON.stringify(localTypes))
        // Apply localStorage state — if local has a vote type and server doesn't (e.g. cookie cleared), use local
        return items.map((item) => {
          const localType = localTypes[item.id] || null
          const resolvedType = item.voteType || localType
          return {
            ...item,
            voteType: resolvedType,
            hasVoted: resolvedType !== null,
          }
        })
      } catch {
        return items
      }
    },
    formatStatus(status) {
      const name = this.statuses.find((item) => item.value === status)?.name
      if (name) return name
      // Not in the public list: the author's own post in a private status, or a status removed since
      const words = String(status || '').replace(/_/g, ' ')
      return words.charAt(0).toUpperCase() + words.slice(1)
    },
    feedbackTypeLabel(value) {
      const option = this.feedbackTypeOptions.find((item) => item.value === value)
      return option?.label || ''
    },
    formatDate(date) {
      if (!date) return ''
      const d = new Date(date)
      const now = new Date()
      const diffMs = now.getTime() - d.getTime()
      const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))
      if (diffDays === 0) return 'Today'
      if (diffDays === 1) return 'Yesterday'
      if (diffDays < 7) return `${diffDays} days ago`
      if (diffDays < 30) return `${Math.floor(diffDays / 7)} weeks ago`
      return d.toLocaleDateString()
    },
    formatCommentAuthor(comment) {
      return comment?.author?.name || comment?.authorName || 'Anonymous'
    },
    commentAuthorInitialsStr(comment) {
      const name = comment?.author?.name || comment?.authorName || '?'
      return name
        .split(' ')
        .map((n) => n[0])
        .join('')
        .toUpperCase()
        .slice(0, 2)
    },
    openCommentOptions() {
      if (!this.detailCommentBody.trim()) return
      if (this.currentUser) {
        this.executeCommentSubmit()
        return
      }
      this.commentOptionSelected = null
      this.commentOptionName = ''
      this.commentOptionEmail = ''
      this.showCommentOptionsModal = true
    },
    async submitAsAnon() {
      await this.executeCommentSubmit('Anonymous', '')
    },
    async submitWithNotify() {
      if (!this.commentOptionName.trim()) return
      await this.executeCommentSubmit(this.commentOptionName.trim(), this.commentOptionEmail.trim())
    },
    async executeCommentSubmit(authorName, authorEmail) {
      const payload = {
        body: this.detailCommentBody.trim(),
        ...(authorName?.trim() ? { authorName: authorName.trim() } : {}),
        ...(authorEmail?.trim() ? { authorEmail: authorEmail.trim() } : {}),
      }

      this.isSubmittingDetailComment = true
      this.detailCommentError = null
      try {
        const response = await $fetch(`/api/feedback/${this.selectedFeedbackId}/comments`, {
          method: 'POST',
          body: payload,
        })
        const comment = response?.data
        if (comment) {
          this.invalidateBoardCache()
          this.selectedFeedbackComments.push(comment)
          if (this.selectedFeedback) {
            this.selectedFeedback.commentCount = (this.selectedFeedback.commentCount || 0) + 1
          }
          const listItem = this.feedbackItems.find((item) => item.id === this.selectedFeedbackId)
          if (listItem) listItem.commentCount = (listItem.commentCount || 0) + 1
        }
        this.detailCommentBody = ''
        this.showCommentOptionsModal = false
        this.commentOptionSelected = null
        this.commentOptionName = ''
        this.commentOptionEmail = ''
      } catch (err) {
        console.error('Error posting comment:', err)
        this.detailCommentError = err?.data?.error?.message || 'Failed to post comment. Please try again.'
        this.showCommentOptionsModal = false
      } finally {
        this.isSubmittingDetailComment = false
      }
    },
    async checkAdminStatus() {
      this.isAdmin = false
      if (!import.meta.client || !this.currentUser) return
      try {
        const response = await $fetch(`${this.projectApiBase}/viewer`)
        this.isAdmin = response?.data?.isMember === true
      } catch {
        this.isAdmin = false
      }
    },
    async adminTogglePin() {
      try {
        const response = await $fetch(`/api/feedback/${this.selectedFeedbackId}/pin`, { method: 'PATCH' })
        const updated = response?.data
        if (updated && this.selectedFeedback) {
          this.selectedFeedback.isPinned = updated.isPinned
        }
        this.invalidateBoardCache()
        this.pagination.page = 1
        await this.loadFeedback({ force: true })
      } catch (err) {
        console.error('Error toggling pin:', err)
      }
    },
    async adminToggleHide() {
      try {
        const response = await $fetch(`/api/feedback/${this.selectedFeedbackId}/visibility`, { method: 'PATCH' })
        const updated = response?.data
        if (updated && this.selectedFeedback) {
          this.selectedFeedback.isHidden = updated.isHidden
        }
        this.invalidateBoardCache()
        if (updated?.isHidden) {
          this.feedbackItems = this.feedbackItems.filter((item) => item.id !== this.selectedFeedbackId)
          this.showDetailsDialog = false
        }
      } catch (err) {
        console.error('Error toggling visibility:', err)
      }
    },
    async adminDeleteFeedback() {
      if (!confirm('Delete this feedback? This cannot be undone.')) return
      try {
        await $fetch(`/api/feedback/${this.selectedFeedbackId}`, { method: 'DELETE' })
        this.invalidateBoardCache()
        this.feedbackItems = this.feedbackItems.filter((item) => item.id !== this.selectedFeedbackId)
        this.showDetailsDialog = false
      } catch (err) {
        console.error('Error deleting feedback:', err)
        alert(err?.data?.error?.message || 'Failed to delete feedback.')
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
        const response = await $fetch(`/api/feedback/${this.selectedFeedbackId}/comments/${comment.id}`, {
          method: 'PATCH',
          body: { body: this.editingCommentBody.trim() },
        })
        const updated = response?.data
        if (updated) {
          const idx = this.selectedFeedbackComments.findIndex((c) => c.id === comment.id)
          if (idx !== -1) {
            this.selectedFeedbackComments[idx] = {
              ...this.selectedFeedbackComments[idx],
              body: updated.body,
              isEdited: true,
            }
          }
        }
        this.editingCommentId = null
        this.editingCommentBody = ''
      } catch (err) {
        console.error('Error editing comment:', err)
        alert(err?.data?.error?.message || 'Failed to edit comment. Please try again.')
      } finally {
        this.isSavingComment = false
      }
    },
    async deleteComment(comment) {
      if (!confirm('Delete this comment? This cannot be undone.')) return
      try {
        await $fetch(`/api/feedback/${this.selectedFeedbackId}/comments/${comment.id}`, { method: 'DELETE' })
        this.invalidateBoardCache()
        this.selectedFeedbackComments = this.selectedFeedbackComments.filter((c) => c.id !== comment.id)
        if (this.selectedFeedback) {
          this.selectedFeedback.commentCount = Math.max((this.selectedFeedback.commentCount || 0) - 1, 0)
        }
        const listItem = this.feedbackItems.find((item) => item.id === this.selectedFeedbackId)
        if (listItem) listItem.commentCount = Math.max((listItem.commentCount || 0) - 1, 0)
      } catch (err) {
        console.error('Error deleting comment:', err)
        alert(err?.data?.error?.message || 'Failed to delete comment. Please try again.')
      }
    },
    async toggleSubscription() {
      if (!this.selectedFeedbackId || this.detailSubscribeLoading) return
      this.detailSubscribeLoading = true
      try {
        if (this.detailIsSubscribed) {
          await $fetch(`/api/feedback/${this.selectedFeedbackId}/subscribe`, { method: 'DELETE' })
          this.detailIsSubscribed = false
        } else {
          await $fetch(`/api/feedback/${this.selectedFeedbackId}/subscribe`, {
            method: 'POST',
            body: { channel: this.detailSubscribeChannel },
          })
          this.detailIsSubscribed = true
        }
      } catch (err) {
        console.error('Subscription toggle failed:', err)
        alert(err?.data?.error?.message || 'Failed to update subscription. Please try again.')
      } finally {
        this.detailSubscribeLoading = false
      }
    },
    async updateSubscriptionChannel(channel) {
      if (!this.selectedFeedbackId || !this.detailIsSubscribed) return
      const previousChannel = this.detailSubscribeChannel
      this.detailSubscribeChannel = channel
      try {
        await $fetch(`/api/feedback/${this.selectedFeedbackId}/subscribe`, {
          method: 'POST',
          body: { channel },
        })
      } catch {
        this.detailSubscribeChannel = previousChannel
      }
    },
    async subscribeAnonymous() {
      if (!this.selectedFeedbackId || !this.detailSubscribeEmail || this.detailSubscribeLoading) return
      this.detailSubscribeLoading = true
      try {
        await $fetch(`/api/feedback/${this.selectedFeedbackId}/subscribe`, {
          method: 'POST',
          body: { email: this.detailSubscribeEmail },
        })
        this.detailSubscribeSuccess = true
      } catch (err) {
        console.error('Subscribe failed:', err)
        alert(err?.data?.error?.message || 'Failed to subscribe. Please try again.')
      } finally {
        this.detailSubscribeLoading = false
      }
    },
    async voteFromDetails(type) {
      if (!this.selectedFeedback || this.votingIds.has(this.selectedFeedbackId)) return
      this.votingIds.add(this.selectedFeedbackId)
      const prevVoteType = this.selectedFeedback.voteType

      // Optimistic update
      if (prevVoteType === type) {
        this.selectedFeedback.voteType = null
        this.selectedFeedback.hasVoted = false
        this.selectedFeedback.voteCount += type === 'upvote' ? -1 : 1
      } else if (prevVoteType !== null) {
        this.selectedFeedback.voteType = type
        this.selectedFeedback.hasVoted = true
        this.selectedFeedback.voteCount += type === 'upvote' ? 2 : -2
      } else {
        this.selectedFeedback.voteType = type
        this.selectedFeedback.hasVoted = true
        this.selectedFeedback.voteCount += type === 'upvote' ? 1 : -1
      }

      // Sync list item
      const listItem = this.feedbackItems.find((item) => item.id === this.selectedFeedbackId)
      if (listItem) {
        listItem.hasVoted = this.selectedFeedback.hasVoted
        listItem.voteType = this.selectedFeedback.voteType
        listItem.voteCount = this.selectedFeedback.voteCount
      }

      try {
        const response = await $fetch(`/api/feedback/${this.selectedFeedbackId}/vote`, {
          method: 'POST',
          body: { type },
        })
        const data = response?.data
        this.selectedFeedback.voteCount = data.voteCount
        this.selectedFeedback.hasVoted = data.voted
        this.selectedFeedback.voteType = data.voteType || null
        this.saveLocalVoteType(this.selectedFeedbackId, data.voteType)
        this.invalidateBoardCache()
        if (listItem) {
          listItem.voteCount = data.voteCount
          listItem.hasVoted = data.voted
          listItem.voteType = data.voteType || null
        }
      } catch (err) {
        // Revert optimistic update
        this.selectedFeedback.voteType = prevVoteType
        this.selectedFeedback.hasVoted = prevVoteType !== null
        if (prevVoteType === type) {
          this.selectedFeedback.voteCount += type === 'upvote' ? 1 : -1
        } else if (prevVoteType !== null) {
          this.selectedFeedback.voteCount += type === 'upvote' ? -2 : 2
        } else {
          this.selectedFeedback.voteCount += type === 'upvote' ? -1 : 1
        }
        if (listItem) {
          listItem.hasVoted = prevVoteType !== null
          listItem.voteType = prevVoteType
          listItem.voteCount = this.selectedFeedback.voteCount
        }
        console.error('Error voting:', err)
        alert('Failed to vote. Please try again.')
      } finally {
        this.votingIds.delete(this.selectedFeedbackId)
      }
    },
  },
}
</script>
