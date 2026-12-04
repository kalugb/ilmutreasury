import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import * as authApi from '../api/auth.js'
import { refreshSession } from '../api/client.js'

const AuthContext = createContext(null)

const REMEMBER_KEY = 'auth:remember'
const REMEMBERED_IDENTIFIER_KEY = 'auth:username'
const REFRESH_MARGIN = 60

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)
  const timerRef = useRef(null)
  const hadSessionRef = useRef(false)

  // Refresh the access cookie before it expires so image/EventSource
  // requests (which cannot retry a 401) keep working. A failed timer
  // refresh is ignored — the next request's 401 path handles it.
  const scheduleRefreshRef = useRef(() => {})

  const scheduleRefresh = useCallback((expiresIn) => {
    if (timerRef.current) clearTimeout(timerRef.current)
    const delay = Math.max(30, Number(expiresIn) - REFRESH_MARGIN)
    timerRef.current = setTimeout(async () => {
      try {
        const refreshed = await refreshSession().then(() => authApi.session())
        scheduleRefreshRef.current?.(refreshed.expiresIn)
      } catch {
        // Leave it to the next request's 401 path.
      }
    }, delay * 1000)
  }, [])

  useEffect(() => {
    scheduleRefreshRef.current = scheduleRefresh
  }, [scheduleRefresh])

  const signedIn = useCallback((body) => {
    setUser(body.user)
    setLoading(false)
    hadSessionRef.current = true
    if (body.expiresIn) scheduleRefresh(body.expiresIn)
  }, [scheduleRefresh])

  const signedOut = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = null
    if (hadSessionRef.current) sessionStorage.clear()
    hadSessionRef.current = false
    setUser(null)
    setLoading(false)
  }, [])

  // On mount: an expired access cookie with a live refresh cookie still
  // counts as signed in.
  useEffect(() => {
    let cancelled = false
    authApi.session().catch(() => refreshSession()).then((result) => {
      if (!cancelled) signedIn(result)
    }).catch(() => {
      if (!cancelled) signedOut()
    })
    return () => {
      cancelled = true
    }
  }, [signedIn, signedOut])

  useEffect(() => {
    const onForcedSignout = () => signedOut()
    window.addEventListener('auth:signout', onForcedSignout)
    return () => window.removeEventListener('auth:signout', onForcedSignout)
  }, [signedOut])

  // "Remember me" stores only the choice and the identifier, never
  // credentials.
  const login = useCallback(async (identifier, password, remember) => {
    const result = await authApi.login(identifier, password, remember)
    if (remember) {
      localStorage.setItem(REMEMBER_KEY, 'true')
      localStorage.setItem(REMEMBERED_IDENTIFIER_KEY, identifier)
    } else {
      localStorage.removeItem(REMEMBER_KEY)
      localStorage.removeItem(REMEMBERED_IDENTIFIER_KEY)
    }
    if (hadSessionRef.current) {
      // Module caches belong to the previous user.
      window.location.reload()
      return result
    }
    signedIn(result)
    return result
  }, [signedIn])

  const signOut = useCallback(async () => {
    try {
      await authApi.logout()
    } catch {
      // Best effort.
    }
    sessionStorage.clear()
    // Full reload drops memory caches and the agent stream.
    window.location.assign('/')
  }, [])

  const value = useMemo(
    () => ({
      user,
      loading,
      login,
      signOut,
      rememberPreferred: localStorage.getItem(REMEMBER_KEY) === 'true',
      rememberedUsername: localStorage.getItem(REMEMBERED_IDENTIFIER_KEY) ?? '',
    }),
    [user, loading, login, signOut],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useCurrentUser() {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useCurrentUser must be used inside AuthProvider')
  return context
}
