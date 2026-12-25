import { APIError } from 'better-auth/api'
import type { DBAdapterInstance } from 'better-auth'
import { isUniqueViolation } from '~/server/utils/support-errors'
import { markSecondGithubRefused } from './github-move'

/**
 * One GitHub account and one password per user, enforced by the partial unique indexes on `account` (#234).
 * better-auth looks for an existing row and then inserts, so two requests at the same moment can both get past the
 * look-up; the second insert then fails in the database. This turns that failure into the answer better-auth gives
 * when it finds the row itself, instead of a 500:
 *
 * - a second GitHub account: nothing is created, so better-auth redirects with `unable_to_link_account`, which
 *   `finishGithubMoveCallback` turns into `target_has_github`;
 * - a second password: 409 `PASSWORD_ALREADY_SET` (first password, or a password reset; the reset link still works).
 */
export const ACCOUNT_USER_GITHUB_INDEX = 'account_user_github_idx'
export const ACCOUNT_USER_CREDENTIAL_INDEX = 'account_user_credential_idx'

export function withAccountConflicts(base: DBAdapterInstance): DBAdapterInstance {
  return (options) => {
    const adapter = base(options)
    const create: typeof adapter.create = async (input) => {
      try {
        return await adapter.create(input)
      } catch (error) {
        if (input.model !== 'account') throw error
        if (isUniqueViolation(error, ACCOUNT_USER_GITHUB_INDEX)) {
          markSecondGithubRefused()
          return null as never
        }
        if (isUniqueViolation(error, ACCOUNT_USER_CREDENTIAL_INDEX)) {
          throw new APIError('CONFLICT', {
            code: 'PASSWORD_ALREADY_SET',
            message: 'A password was just set for this account. Try again.',
          })
        }
        throw error
      }
    }
    return { ...adapter, create }
  }
}
