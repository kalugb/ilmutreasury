import { createContext, useCallback, useContext, useMemo, useState } from 'react'

// Snapshot mode: while a snapshot is being viewed, the whole app is
// read-only. The API layer refuses writes through this store.

const SnapshotModeContext = createContext(null)

export function SnapshotModeProvider({ children }) {
	const [snapshot, setSnapshot] = useState(null)

	const enter = useCallback((entry) => setSnapshot(entry), [])
	const exit = useCallback(() => setSnapshot(null), [])

	const value = useMemo(
		() => ({ snapshot, isSnapshotMode: snapshot !== null, enter, exit }),
		[snapshot, enter, exit],
	)

	return <SnapshotModeContext.Provider value={value}>{children}</SnapshotModeContext.Provider>
}

export function useSnapshotMode() {
	const context = useContext(SnapshotModeContext)
	if (!context) throw new Error('useSnapshotMode must be used inside SnapshotModeProvider')
	return context
}
