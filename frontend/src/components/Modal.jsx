import { useCallback, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import Icon from './Icon.jsx'

// Single dialog primitive for the whole app (consolidates the four
// hand-built shells the reference doc flagged in section 14.3).
// Esc + focus trap are always on; the backdrop closes unless busy.

const FOCUSABLE =
	'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'

export default function Modal({
	open,
	onClose,
	title,
	subtitle,
	children,
	footer,
	size = 'md',
	busy = false,
	closeLabel = 'Close',
}) {
	const panelRef = useRef(null)

	const handleKeyDown = useCallback(
		(event) => {
			if (event.key === 'Escape') {
				event.stopPropagation()
				if (!busy) onClose()
				return
			}
			if (event.key === 'Tab' && panelRef.current) {
				const nodes = [
					...panelRef.current.querySelectorAll(FOCUSABLE),
				].filter((n) => n.offsetParent !== null)
				if (nodes.length === 0) return
				const first = nodes[0]
				const last = nodes[nodes.length - 1]
				if (!event.shiftKey && document.activeElement === last) {
					event.preventDefault()
					first.focus()
				} else if (event.shiftKey && document.activeElement === first) {
					event.preventDefault()
					last.focus()
				}
			}
		},
		[busy, onClose],
	)

	// Scroll lock keyed ONLY on `open`: the handler effect below re-runs
	// on every `busy`/`onClose` identity change, and a re-run would
	// capture the lock's own 'hidden' as the "previous" overflow, so the
	// final unmount would leave the page unscrollable.
	useEffect(() => {
		if (!open) return undefined
		const previousOverflow = document.body.style.overflow
		document.body.style.overflow = 'hidden'
		return () => {
			document.body.style.overflow = previousOverflow
		}
	}, [open])

	useEffect(() => {
		if (!open) return undefined
		document.addEventListener('keydown', handleKeyDown, true)
		const previousFocus = document.activeElement
		const timer = setTimeout(() => {
			const first = panelRef.current?.querySelector(FOCUSABLE)
			;(first ?? panelRef.current)?.focus?.()
		}, 0)
		return () => {
			document.removeEventListener('keydown', handleKeyDown, true)
			clearTimeout(timer)
			if (previousFocus instanceof HTMLElement) previousFocus.focus()
		}
	}, [open, handleKeyDown])

	if (!open) return null

	return createPortal(
		<div
			className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-5"
			onMouseDown={(event) => {
				if (event.target === event.currentTarget && !busy) onClose()
			}}
		>
			<div
				ref={panelRef}
				role="dialog"
				aria-modal="true"
				aria-label={typeof title === 'string' ? title : undefined}
				tabIndex={-1}
				className={`flex max-h-[92vh] w-[min(100%,560px)] flex-col overflow-hidden rounded-[14px] border border-line bg-white shadow-[0_20px_50px_rgb(28_35_36/18%)] outline-none ${size === 'sm' ? 'md:w-[480px]' : ''} ${size === 'md' ? 'md:w-[560px]' : ''} ${size === 'lg' ? 'md:w-[860px]' : ''} ${size === 'xl' ? 'md:w-[960px]' : ''} ${size === '2xl' ? 'md:w-[1100px]' : ''} ${size === '3xl' ? 'md:w-[1180px]' : ''}`}
			>
				<div className="flex items-start justify-between gap-4 border-b border-line px-6 py-5">
					<div className="min-w-0">
						<h2 className="font-display text-[19px] tracking-[-0.03em] text-ink">
							{title}
						</h2>
						{subtitle && (
							<p className="mt-1.5 text-[13px] leading-[1.55] text-muted">
								{subtitle}
							</p>
						)}
					</div>
					<button
						type="button"
						onClick={onClose}
						className="shrink-0 text-xs font-bold text-blue transition-colors hover:text-blue-dark focus-visible:outline-[3px] focus-visible:outline-blue-ring focus-visible:outline-offset-2"
					>
						{closeLabel}
					</button>
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
					{children}
				</div>
				{footer && (
					<div className="flex justify-end gap-3 border-t border-line px-6 py-4">
						{footer}
					</div>
				)}
			</div>
		</div>,
		document.body,
	)
}

// Small confirmation dialog built on Modal: title, body, cancel + confirm.
export function ConfirmModal({
	open,
	onClose,
	onConfirm,
	title,
	confirmLabel = 'Confirm',
	cancelLabel = 'Cancel',
	confirmVariant = 'primary',
	busy = false,
	children,
}) {
	return (
		<Modal
			open={open}
			onClose={onClose}
			title={title}
			footer={
				<>
					<ConfirmCancel onClick={onClose} disabled={busy}>
						{cancelLabel}
					</ConfirmCancel>
					<button
						type="button"
						onClick={onConfirm}
						disabled={busy}
						className={`focus-visible:outline-[3px] focus-visible:outline-blue-ring focus-visible:outline-offset-2 ${'inline-flex min-h-10.5 items-center justify-center gap-2 rounded-lg border px-3.75 text-[13px] font-bold transition-[transform,background-color,border-color] duration-200 ease-out hover:-translate-y-0.25 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:translate-y-0'} ${confirmVariant === 'danger' ? 'border-red-600 bg-red-600 text-white hover:bg-red-700' : 'border-blue bg-blue text-white hover:bg-blue-dark'}`}
					>
						{busy && <Icon name="spinner" size={16} className="animate-spin" />}
						{confirmLabel}
					</button>
				</>
			}
		>
			{children}
		</Modal>
	)
}

function ConfirmCancel({ children, ...props }) {
	return (
		<button
			type="button"
			className="inline-flex min-h-10.5 items-center justify-center rounded-lg border border-line bg-white px-3.75 text-[13px] font-bold text-ink transition-[transform,background-color] duration-200 ease-out hover:-translate-y-0.25 hover:bg-paper focus-visible:outline-[3px] focus-visible:outline-blue-ring focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-40"
			{...props}
		>
			{children}
		</button>
	)
}
