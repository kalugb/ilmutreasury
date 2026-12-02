import { useEffect, useRef } from 'react'
import { useSyncStatus } from '../context/syncStatus.js'
import { useToast } from '../context/ToastContext.jsx'

// Renders nothing: bridges sync status to a toast once per outcome
// (doc 06 §4.9). The syncing spinner pill is drawn by ToastContext's
// stack via the syncing flag on window events — simpler: this
// component reports through the toast API.
export default function SyncStatusPill() {
	const { status, result, error, completedAt, dismiss } = useSyncStatus()
	const toast = useToast()
	const shownRef = useRef(0)

	useEffect(() => {
		if (completedAt === 0 || shownRef.current === completedAt) return
		shownRef.current = completedAt
		if (status === 'done') {
			const r = result ?? {}
			toast.show(
				`Sync complete · ${r.inserted ?? 0} new, ${r.updated ?? 0} updated, ${r.deleted ?? 0} removed`,
			)
		} else if (status === 'error') {
			toast.showError(error || 'Sync failed. Check the Google Drive connection.')
		}
		dismiss()
	}, [completedAt, status, result, error, toast, dismiss])

	return null
}
