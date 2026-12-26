import { NavigationFailureType, isNavigationFailure } from 'vue-router'
import {
  createDashboardPushSync,
  isNativeApp,
  listenToNativeApp,
  openTappedPath,
  syncNativePush,
} from '~/lib/native-app'
import { finishNativeSignIn } from '~/lib/native-sign-in'
import { fetchDashboardBootstrap } from '~/lib/dashboard-bootstrap-client'

/** The dashboard inside the native app: notification taps, links, the back button and push registration. */
export default defineNuxtPlugin(() => {
  if (useState('publicOrgSlug').value || useState('publicProjectSlug').value) return
  if (!isNativeApp()) return

  const router = useRouter()
  void listenToNativeApp(
    (path) => openTappedPath(router, path, (failure) => isNavigationFailure(failure, NavigationFailureType.cancelled)),
    finishNativeSignIn
  )

  // The bootstrap is the dashboard's own cached, shared request, so this adds none per navigation.
  const sync = createDashboardPushSync(
    async () => Boolean((await fetchDashboardBootstrap())?.session?.user),
    () => syncNativePush()
  )
  router.afterEach((to) => void sync(to.meta.layout === 'dashboard'))
})
