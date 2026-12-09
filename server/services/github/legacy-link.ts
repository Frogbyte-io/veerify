/** Whether an old link's stored URL is the issue `number` of repository `fullName` (any host). */
export function linkNamesIssue(url: string, fullName: string, number: number): boolean {
  const match = /\/([^/]+)\/([^/]+)\/issues\/(\d+)\/?$/.exec(url ?? '')
  if (!match) return false
  return `${match[1]}/${match[2]}`.toLowerCase() === fullName.toLowerCase() && Number(match[3]) === number
}
