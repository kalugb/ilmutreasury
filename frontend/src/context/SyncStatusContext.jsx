import { useCallback, useEffect, useRef, useState } from 'react'
import { SyncStatusContext } from './syncStatus.js'
import { receiptsAPI, streamSync } from '../api/receipts.js'

// Global Drive-sync state (doc 06 §4.9): one sync at a time, SSE when
// available, blocking POST fallback otherwise.

export function SyncStatusProvider({ children }) {
	const [status, setStatus] = useState('idle') // idle|syncing|done|error
	const [result, setResult] = useState(null)
	const [error, setError] = useState('')
	const [teamId, setTeamId] = useState(null)
	const [completedAt, setCompletedAt] = useState(0)
	const abortRef = useRef(null)
	const finishedRef = useRef(false)

	useEffect(
		() => () => {
			abortRef.current?.abort()
		},
		[],
	)

	const finish = useCallback((ok, payload) => {
		if (finishedRef.current) return
		finishedRef.current = true
		if (ok) {
			setStatus('done')
			setResult(payload)
			setError('')
		} else {
			setStatus('error')
			setError(payload)
		}
		setCompletedAt((n) => n + 1)
	}, [])

	const startSync = useCallback(
		async (id) => {
			if (!id || status === 'syncing') return
			abortRef.current?.abort()
			const controller = new AbortController()
			abortRef.current = controller
			finishedRef.current = false
			setStatus('syncing')
			setTeamId(id)
			setResult(null)
			setError('')

			if (typeof window.TextDecoderStream === 'undefined') {
				try {
					const counts = await receiptsAPI.sync(id)
					finish(true, counts)
				} catch {
					finish(false, 'Sync failed. Check the Google Drive connection.')
				}
				return
			}

			let sawOutcome = false
			try {
				await streamSync(id, {
					signal: controller.signal,
					onEvent: (name, data) => {
						if (name === 'done') {
							sawOutcome = true
							finish(true, data)
						} else if (name === 'error') {
							sawOutcome = true
							finish(false, data?.detail ?? 'Sync failed. Check the Google Drive connection.')
						}
					},
				})
				if (!sawOutcome) {
					finish(false, 'Sync connection lost. Check the Google Drive connection.')
				}
			} catch (err) {
				if (err?.name === 'AbortError') return
				finish(false, 'Sync failed. Check the Google Drive connection.')
			}
		},
		[status, finish],
	)

	const dismiss = useCallback(() => {
		if (status === 'syncing') return
		setStatus('idle')
		setResult(null)
		setError('')
	}, [status])

	return (
		<SyncStatusContext.Provider
			value={{ status, result, error, teamId, completedAt, startSync, dismiss }}
		>
			{children}
		</SyncStatusContext.Provider>
	)
}
