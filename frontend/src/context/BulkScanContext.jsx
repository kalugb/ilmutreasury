import { createContext, useCallback, useContext, useRef, useState } from 'react'
import { receiptsAPI, toReceipt } from '../api/receipts.js'
import { aiHistoryAPI } from '../api/aiHistory.js'

// Background bulk AI run (doc 06 §4.7 "Fill all with AI", lifecycle per
// doc 16 §3.3): creates a bulk_run entry (best effort), scans each
// unset receipt sequentially with trigger=bulk + runId, PATCHes the
// result with historyId, then finishes the run. Emits lastUpdate /
// completed so the page can live-update.

const BulkScanContext = createContext(null)

// eslint-disable-next-line react-refresh/only-export-components
export function useBulkScan() {
	const context = useContext(BulkScanContext)
	if (!context) throw new Error('useBulkScan must be used inside BulkScanProvider')
	return context
}

export function BulkScanProvider({ children }) {
	const [running, setRunning] = useState(false)
	const [lastUpdate, setLastUpdate] = useState(null) // {id, receipt}
	const [completed, setCompleted] = useState(0)
	const [progress, setProgress] = useState({ scanned: 0, total: 0 })
	const [finishedAt, setFinishedAt] = useState(0)
	const cancelRef = useRef(false)

	const start = useCallback(async (teamId, receipts, { ownerId, orgId } = {}) => {
		cancelRef.current = false
		setRunning(true)
		setProgress({ scanned: 0, total: receipts.length })
		let runId = null
		let lastError = null
		try {
			// Best effort: if the run cannot be created the run proceeds
			// unlogged (runId stays null).
			if (orgId) {
				try {
					const data = await aiHistoryAPI.createRun(orgId, ownerId, teamId, receipts.length)
					runId = data.runId
				} catch {
					runId = null
				}
			}
			let processed = 0
			for (const receipt of receipts) {
				if (cancelRef.current) break
				try {
					const scan = await receiptsAPI.scan(teamId, receipt.id, { ownerId, trigger: 'bulk', runId })
					const patch = {}
					if (scan.receiptAmount != null) patch.receiptAmount = scan.receiptAmount
					if (scan.receiptName) patch.label = scan.receiptName
					if (scan.description) patch.description = scan.description
					if (Object.keys(patch).length > 0) {
						const updated = await receiptsAPI.updateReceipt(teamId, receipt.id, patch, {
							ownerId,
							historyId: scan.historyId,
						})
						setLastUpdate({ id: receipt.id, receipt: toReceipt(updated), at: Date.now() })
					}
				} catch (err) {
					// A single failed receipt does not stop the run.
					lastError = err?.response?.data?.detail
					if (typeof lastError !== 'string') lastError = null
				}
				processed += 1
				setProgress({ scanned: processed, total: receipts.length })
			}
			return processed
		} finally {
			if (runId) {
				const outcome = cancelRef.current ? 'Cancelled' : 'Finished'
				// Fire and forget; a failed finish leaves the run In
				// Progress and it shows as Interrupted after 30 minutes.
				aiHistoryAPI.finishRun(runId, orgId, ownerId, outcome, lastError).catch(() => {})
			}
			setRunning(false)
			setFinishedAt(Date.now())
			setCompleted((n) => n + 1)
		}
	}, [])

	const cancel = useCallback(() => {
		cancelRef.current = true
	}, [])

	return (
		<BulkScanContext.Provider
			value={{ running, lastUpdate, completed, progress, finishedAt, start, cancel }}
		>
			{children}
		</BulkScanContext.Provider>
	)
}
