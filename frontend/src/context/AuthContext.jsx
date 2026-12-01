import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import * as authApi from '../api/auth.js'

const AuthContext = createContext(null)

const REMEMBER_KEY = 'auth:remember'
const REMEMBERED_USERNAME_KEY = 'auth:username'

export function AuthProvider({ children }) {
	const [user, setUser] = useState(null)
	const [loading, setLoading] = useState(true)

	useEffect(() => {
		let cancelled = false
		authApi.getSession().then((result) => {
			if (!cancelled) {
				if (result) setUser(result.user)
				setLoading(false)
			}
		})
		return () => {
			cancelled = true
		}
	}, [])

	useEffect(() => {
		const onForcedSignout = () => setUser(null)
		window.addEventListener('auth:signout', onForcedSignout)
		return () => window.removeEventListener('auth:signout', onForcedSignout)
	}, [])

	// "Remember me" stores only the choice and the username, never
	// credentials (doc section 7.1).
	const signIn = useCallback(async (payload) => {
		const result = await authApi.signin(payload)
		setUser(result.user)
		if (payload.remember) {
			localStorage.setItem(REMEMBER_KEY, 'true')
			localStorage.setItem(REMEMBERED_USERNAME_KEY, payload.username)
		} else {
			localStorage.removeItem(REMEMBER_KEY)
			localStorage.removeItem(REMEMBERED_USERNAME_KEY)
		}
		return result
	}, [])

	const signUpAndVerify = useCallback(async (payload) => {
		await authApi.signup(payload)
		const result = await authApi.verify({ email: payload.email, code: payload.code })
		setUser(result.user)
		return result
	}, [])

	const signOut = useCallback(async () => {
		await authApi.signout()
		// Drop this tab's page and selected-organization state, but keep
		// other tab-independent settings (remember-me, mock token).
		sessionStorage.removeItem('page')
		sessionStorage.removeItem('selectedOrganization')
		setUser(null)
	}, [])

	const value = useMemo(
		() => ({
			user,
			loading,
			signIn,
			signUpAndVerify,
			signOut,
			rememberPreferred: localStorage.getItem(REMEMBER_KEY) === 'true',
			rememberedUsername: localStorage.getItem(REMEMBERED_USERNAME_KEY) ?? '',
		}),
		[user, loading, signIn, signUpAndVerify, signOut],
	)

	return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useCurrentUser() {
	const context = useContext(AuthContext)
	if (!context) throw new Error('useCurrentUser must be used inside AuthProvider')
	return context
}
