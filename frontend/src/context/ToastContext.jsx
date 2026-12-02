import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import Icon from '../components/Icon.jsx'
import { useSyncStatus } from './syncStatus.js'
import { useBulkScan } from './BulkScanContext.jsx'

// Shared toast stack (doc section 5.8): top-right, max 4 transient toasts
// plus persistent status cards, 5 s default lifetime. The bulk AI scan
// progress pill lives at the BOTTOM-right and updates live from
// BulkScanContext, so it survives page switches and needs no refresh.

const ToastContext = createContext(null)

let nextId = 1

export function ToastProvider({ children }) {
	const [items, setItems] = useState([])
	const timers = useRef({})

	const dismiss = useCallback((id) => {
		setItems((list) => list.filter((t) => t.id !== id))
		const timer = timers.current[id]
		if (timer) {
			clearTimeout(timer)
			delete timers.current[id]
		}
	}, [])

	const show = useCallback(
		(message, { type = 'success', duration = 5000 } = {}) => {
			const id = nextId++
			setItems((list) => [...list.filter((t) => t.transient).slice(-3), { id, message, type, transient: true }])
			if (duration) {
				timers.current[id] = setTimeout(() => dismiss(id), duration)
			}
			return id
		},
		[dismiss],
	)

	const showError = useCallback((message) => show(message, { type: 'error' }), [show])

	const value = useMemo(() => ({ show, showError, dismiss }), [show, showError, dismiss])

	return (
		<ToastContext.Provider value={value}>
			{children}
			<ToastStack items={items} dismiss={dismiss} />
			<BulkScanPill />
		</ToastContext.Provider>
	)
}

export function useToast() {
	const context = useContext(ToastContext)
	if (!context) throw new Error('useToast must be used inside ToastProvider')
	return context
}

function ToastStack({ items, dismiss }) {
	// The Drive-sync spinner pill sits above transient toasts and is
	// visible on any page while a sync runs (doc 06 §4.9).
	const syncing = useSyncStatus().status === 'syncing'
	if (items.length === 0 && !syncing) return null
	return (
		<div className="fixed top-5 right-5 z-50 flex flex-col items-end gap-2">
			{syncing && (
				<div role="status" aria-live="polite" className="flex items-center gap-3 rounded-lg border border-line/50 bg-white px-4 py-3 shadow-xl">
					<Icon name="spinner" size={16} className="animate-spin text-blue" />
					<span className="text-[13px] font-bold text-blue">Syncing Google Drive…</span>
				</div>
			)}
			{items.map((toast) => (
				<div
					key={toast.id}
					role={toast.type === 'error' ? 'alert' : 'status'}
					aria-live="polite"
					className="flex items-center gap-3 rounded-lg border border-line/50 bg-white px-4 py-3 shadow-xl animate-slide-in"
				>
					{toast.type === 'error' ? (
						<Icon name="close" size={16} className="text-red-600" />
					) : (
						<Icon name="check" size={16} className="text-green" />
					)}
					<span className="text-[13px] font-medium text-ink">{toast.message}</span>
					<button
						type="button"
						aria-label="Dismiss notification"
						onClick={() => dismiss(toast.id)}
						className="text-muted transition-colors hover:text-ink focus-visible:outline-[3px] focus-visible:outline-blue-ring"
					>
						<Icon name="close" size={12} />
					</button>
				</div>
			))}
		</div>
	)
}

function BulkScanPill() {
	// Live bulk AI scan progress: bottom-right, updates as each receipt
	// finishes, visible on any page. Transient for a few seconds after
	// the run ends so the final count is acknowledged without a refresh.
	const bulk = useBulkScan()
	const [showDone, setShowDone] = useState(false)
	const doneTimer = useRef(null)

	useEffect(() => {
		if (!bulk.running) return
		// eslint-disable-next-line react-hooks/set-state-in-effect
		setShowDone(false)
		if (doneTimer.current) {
			clearTimeout(doneTimer.current)
			doneTimer.current = null
		}
	}, [bulk.running, bulk.progress.total])

	useEffect(() => {
		if (bulk.running || bulk.finishedAt === 0) return
		// eslint-disable-next-line react-hooks/set-state-in-effect
		setShowDone(true)
		if (doneTimer.current) clearTimeout(doneTimer.current)
		doneTimer.current = setTimeout(() => setShowDone(false), 6000)
		return () => {
			if (doneTimer.current) {
				clearTimeout(doneTimer.current)
				doneTimer.current = null
			}
		}
	}, [bulk.finishedAt, bulk.running])

	if (bulk.running) {
		return (
			<div
				role="status"
				aria-live="polite"
				className="fixed right-5 bottom-5 z-50 flex items-center gap-3 rounded-lg border border-line/50 bg-white px-4 py-3 shadow-xl animate-slide-in"
			>
				<Icon name="spinner" size={16} className="animate-spin text-blue" />
				<span className="text-[13px] font-bold text-blue">
					{`Filling with AI… receipt ${bulk.progress.scanned} of ${bulk.progress.total}`}
				</span>
			</div>
		)
	}
	if (showDone && bulk.progress.total > 0) {
		const complete = bulk.progress.scanned >= bulk.progress.total
		return (
			<div
				role="status"
				className="fixed right-5 bottom-5 z-50 flex items-center gap-3 rounded-lg border border-line/50 bg-white px-4 py-3 shadow-xl animate-slide-in"
			>
				<Icon name="check" size={16} className="text-green" />
				<span className="text-[13px] font-medium text-ink">
					{complete
						? `AI filled what it could · ${bulk.progress.scanned} of ${bulk.progress.total} receipts scanned.`
						: `AI run stopped · ${bulk.progress.scanned} of ${bulk.progress.total} receipts scanned.`}
				</span>
			</div>
		)
	}
	return null
}
