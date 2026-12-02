import { createContext, useCallback, useContext, useRef, useState } from 'react'
import { receiptsAPI, toReceipt } from '../api/receipts.js'

// Background bulk AI run (doc 06 §4.7 "Fill all with AI"): scans each
// unset receipt sequentially and PATCHes the result, emitting
// lastUpdate / completed so the page can live-update.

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
	const cancelRef = useRef(false)

	const start = useCallback(async (teamId, receipts, { ownerId } = {}) => {
		cancelRef.current = false
		setRunning(true)
		let processed = 0
		try {
			for (const receipt of receipts) {
				if (cancelRef.current) break
				try {
					const scan = await receiptsAPI.scan(teamId, receipt.id, { ownerId, trigger: 'bulk_fill' })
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
				} catch {
					// A single failed receipt does not stop the run.
				}
				processed += 1
			}
		} finally {
			setRunning(false)
			setCompleted((n) => n + 1)
		}
		return processed
	}, [])

	const cancel = useCallback(() => {
		cancelRef.current = true
	}, [])

	return (
		<BulkScanContext.Provider value={{ running, lastUpdate, completed, start, cancel }}>
			{children}
		</BulkScanContext.Provider>
	)
}
