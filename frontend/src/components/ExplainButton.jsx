import { useEffect, useRef, useState } from 'react'
import Icon from './Icon.jsx'

// A toolbar button that, when disabled, grows a small "?" badge on its
// top-right corner. Hovering (or clicking/focusing) the badge opens a
// mini panel explaining why the button is unavailable, which
// requirements are unmet (optional checklist), and what to do.
//
// why: short sentence for the disabled state (required to show badge)
// what: the action the user should take to unlock it
// requirements: [{ met, label, fix }] — checklist for compound gates
export default function ExplainButton({ why, what, requirements, className = '', disabled = false, children, ...props }) {
	const [open, setOpen] = useState(false)
	const hideTimer = useRef(null)

	const show = () => {
		clearTimeout(hideTimer.current)
		setOpen(true)
	}
	const hide = () => {
		hideTimer.current = setTimeout(() => setOpen(false), 150)
	}
	useEffect(() => () => clearTimeout(hideTimer.current), [])

	const explainable = disabled && (why || requirements?.length)

	return (
		<span className="relative inline-flex">
			<button type="button" className={className} disabled={disabled} {...props}>
				{children}
			</button>
			{explainable && (
				<span className="relative inline-flex">
					<button
						type="button"
						aria-label={`Why is this unavailable: ${why}`}
						aria-expanded={open}
						className="absolute -top-2 -right-2 z-10 flex size-4.5 items-center justify-center rounded-full border border-line bg-white text-[10px] font-extrabold text-blue shadow-sm transition-colors hover:bg-blue-soft"
						onMouseEnter={show}
						onMouseLeave={hide}
						onFocus={show}
						onBlur={hide}
						onClick={(event) => {
							event.preventDefault()
							setOpen((value) => !value)
						}}
					>
						?
					</button>
					{open && (
						<span
							role="note"
							className="animate-fade-slide absolute top-full right-0 z-30 mt-2 block w-[300px] rounded-[12px] border border-line bg-white p-3.5 shadow-xl"
							onMouseEnter={show}
							onMouseLeave={hide}
						>
							{why && (
								<span className="block text-[11px] leading-[1.55] text-muted">
									<strong className="mb-0.5 block text-[11px] font-bold text-ink">Why it's unavailable</strong>
									{why}
								</span>
							)}
							{requirements?.length > 0 && (
								<span className="mt-2 block">
									<strong className="mb-1 block text-[11px] font-bold text-ink">Requirements</strong>
									{requirements.map((req) => (
										<span key={req.label} className="mt-1 flex items-start gap-1.5 text-[11px] leading-[1.55]">
											<Icon
												name={req.met ? 'check' : 'close'}
												size={12}
												className={`mt-0.5 shrink-0 ${req.met ? 'text-green' : 'text-red-600'}`}
											/>
											<span className="text-muted">
												{req.label}
												{!req.met && req.fix && <span className="block text-[10px] text-muted">{req.fix}</span>}
											</span>
										</span>
									))}
								</span>
							)}
							{what && (
								<span className="mt-2 block text-[11px] leading-[1.55] text-muted">
									<strong className="mb-0.5 block text-[11px] font-bold text-ink">What to do</strong>
									{what}
								</span>
							)}
						</span>
					)}
				</span>
			)}
		</span>
	)
}
