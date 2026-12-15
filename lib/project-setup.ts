import { MODULES, type ModuleKey } from '~/lib/modules'

/**
 * The first step of each tool, shown on the dashboard until it is done. A step is done when its data exists
 * (`server/services/project-setup.ts`), so nothing extra is stored. Roadmap has no step of its own: its cards
 * come from Feedback.
 */
export type SetupStep = { tool: ModuleKey; title: string; description: string; href: string; action: string }

export const SETUP_STEPS: readonly SetupStep[] = [
  {
    tool: 'feedbackEnabled',
    title: 'Collect your first feedback',
    description: 'Check the categories and who can see the board, then share its link or embed it.',
    href: '/feedback/settings',
    action: 'Set up Feedback',
  },
  {
    tool: 'changelogEnabled',
    title: 'Write your first changelog entry',
    description: 'Entries start as drafts and appear on the public changelog once published.',
    href: '/dashboard/changelog',
    action: 'Open Changelog',
  },
  {
    tool: 'supportEnabled',
    title: 'Add an Inbox address',
    description: 'Give the Inbox an email address so customer mail lands in it.',
    href: '/inbox/settings?tab=addresses',
    action: 'Add address',
  },
  {
    tool: 'statusEnabled',
    title: 'Add your first monitor',
    description: 'Watch a site, mail server or provider and get alerts when it goes down.',
    href: '/dashboard/status',
    action: 'Add monitor',
  },
  {
    tool: 'newsletterEnabled',
    title: 'Create a newsletter list',
    description: 'A list holds subscribers and the consent text they agree to.',
    href: '/newsletter/lists',
    action: 'Create list',
  },
  {
    tool: 'tasksEnabled',
    title: 'Create your first task',
    description: 'Plan work on the board, or import issues from GitHub.',
    href: '/tasks',
    action: 'Open Tasks',
  },
  {
    tool: 'ordersEnabled',
    title: 'Add something to buy',
    description: 'Paste a product link: the name, price and store are read from the page.',
    href: '/orders',
    action: 'Open Orders',
  },
  {
    tool: 'marketingEnabled',
    title: 'Verify your site',
    description: 'Marketing audits and tracks only a site you have verified.',
    href: '/marketing/settings?tab=site',
    action: 'Verify site',
  },
]

export function setupStepFor(tool: ModuleKey): SetupStep | null {
  return SETUP_STEPS.find((step) => step.tool === tool) ?? null
}

/** Steps still to do, in display order, given the server's done flags (`{ [tool]: boolean }` for tools that are on). */
export function openSetupSteps(done: Partial<Record<ModuleKey, boolean>> | null | undefined): SetupStep[] {
  if (!done) return []
  return SETUP_STEPS.filter((step) => step.tool in done && done[step.tool] === false)
}

/** Label of a tool, for the "next step" notice. */
export function toolLabel(tool: ModuleKey): string {
  return MODULES.find((module) => module.key === tool)?.label ?? tool
}
