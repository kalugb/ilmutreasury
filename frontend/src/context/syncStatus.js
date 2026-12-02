import { createContext, useContext } from 'react'

// Separate non-component module for the SyncStatusContext so the
// react-refresh/only-components lint rule stays happy.

export const SyncStatusContext = createContext(null)

export function useSyncStatus() {
	const context = useContext(SyncStatusContext)
	if (!context) {
		throw new Error('useSyncStatus must be used inside SyncStatusProvider')
	}
	return context
}
