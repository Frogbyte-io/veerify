import { sql } from 'drizzle-orm'
import { user } from '~/server/database/schema/auth'

/**
 * A person's name for pickers and lists: their name, or the part of their email before the @ when the name is empty
 * (some sign-ups leave it blank). Use it in selects and orderBy instead of `user.name`.
 */
export const userDisplayName = sql<string>`coalesce(nullif(btrim(${user.name}), ''), split_part(${user.email}, '@', 1))`
