import { setGithubLinkedHandler } from '~/server/services/auth/github-identity'
import { catchUpGithubAssignments } from '~/server/services/github/link-catchup'

/** Linking a GitHub account catches up the issues already assigned to it (see `setGithubLinkedHandler`). */
export default defineNitroPlugin(() => {
  setGithubLinkedHandler(catchUpGithubAssignments)
})
