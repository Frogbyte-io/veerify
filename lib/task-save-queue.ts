/**
 * Task saves run one PATCH at a time across the task page and the Tasks page's detail panel: a page or panel that
 * reads a task first waits for a save still queued from an earlier visit, so it never shows the value from before
 * that save (`current` is the end of the queue).
 */
export const taskSaveQueue: { current: Promise<unknown> } = { current: Promise.resolve() }
