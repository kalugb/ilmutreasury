import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import Icon from '../components/Icon.jsx'
import { useSyncStatus } from './syncStatus.js'

// Shared toast stack (doc section 5.8): top-right, max 4 transient toasts
// plus persistent status cards, 5 s default lifetime.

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
