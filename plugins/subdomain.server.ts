export default defineNuxtPlugin(() => {
  const event = useRequestEvent()
  const orgSlug = event?.context?.publicOrgSlug ?? null
  const publicProjectSlug = event?.context?.publicProjectSlug ?? null
  useState('publicOrgSlug', () => orgSlug)
  useState('publicProjectSlug', () => publicProjectSlug)
  // The host is a project's status page domain: it serves only the status page, at its root
  useState('publicStatusDomain', () => event?.context?.publicStatusDomain === true)
})
