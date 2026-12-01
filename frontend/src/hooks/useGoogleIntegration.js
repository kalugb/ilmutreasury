import { useCallback, useEffect, useState } from 'react'
import { getGoogleIntegration } from '../api/settings.js'

// Google Drive connection status, refreshed on demand (doc 7.10).
export function useGoogleIntegration() {
	const [state, setState] = useState({ connected: false, email: null, loading: true })

	const refresh = useCallback(async () => {
		setState((prev) => ({ ...prev, loading: true }))
		try {
			const data = await getGoogleIntegration()
			setState({ ...data, loading: false })
		} catch {
			setState((prev) => ({ ...prev, loading: false }))
		}
	}, [])

	useEffect(() => {
		// eslint-disable-next-line react-hooks/set-state-in-effect
		refresh()
	}, [refresh])

	return { ...state, refresh }
}
