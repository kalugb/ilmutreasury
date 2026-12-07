import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Icon from './Icon.jsx'
import { button } from './button.js'
import { useCurrentUser } from '../context/AuthContext.jsx'
import {
	isOnboardingDone,
	markOnboardingDone,
	TOUR_EVENT,
	TOUR_END_EVENT,
	TOUR_START_EVENT,
} from '../hooks/useOnboardingTour.js'

// Spotlight tour over the sidebar nav (first-time users; replay from
// Settings). Portal + z-[60] so it sits above modals (z-50) and
// toasts. Targets are found by visible label text, so a step whose
// nav button isn't rendered (e.g. the ≤560px icon rail) is skipped.

const STEPS = [
	{
		label: 'Organization',
		title: 'Organization',
		text: 'Create an organization and pick the one you are working in. Everything else lives inside it.',
	},
	{
		label: 'Overview',
		title: 'Overview',
		text: 'The dashboard for the selected organization — spending, cash on hand, and receipts that need attention.',
	},
	{
		label: 'Team Management',
		title: 'Team Management',
		text: 'Set up the teams under your organization and the members in each one.',
	},
	{
		label: 'Receipts management',
		title: 'Receipts management',
		text: 'Upload receipts or sync them from Google Drive, let the AI read them, and review duplicates.',
	},
	{
		label: 'Cash flow',
		title: 'Cash flow',
		text: 'Track cash in and out, reimbursements, and link receipts to records.',
	},
	{
		label: 'AI Agent',
		title: 'AI Agent',
		text: 'Chat with your AI treasurer. It can read your data, answer questions, and build spreadsheets for you.',
	},
	{
		label: 'AI Scan History',
		title: 'AI Scan History',
		text: 'A log of what the AI has scanned and suggested, so you can check its past work.',
	},
	{
		label: 'Settings',
		title: 'Settings',
		text: 'Your profile, AI preferences, and the Google Drive connection. You can replay this tour here too.',
	},
]

const TOUR_DELAY_MS = 400
// Sidebar groups expand with a 200 ms grid animation; the overlay
// must wait for it before measuring the first target.
const EXPAND_SETTLE_MS = 300

function findStepTarget(label) {
	for (const el of document.querySelectorAll('aside nav button')) {
		if (el.textContent.trim() === label) return el
	}
	return null
}

function rectFor(el) {
	const r = el.getBoundingClientRect()
	return {
		x: r.left,
		y: r.top,
		w: r.width,
		h: r.height,
	}
}

export default function OnboardingTour() {
	const { user, loading } = useCurrentUser()
	const [stepIndex, setStepIndex] = useState(null)
	const [rect, setRect] = useState(null)
	const autoStarted = useRef(false)
	const stepRef = useRef(null)

	const openRef = useRef(null)
	const settleRef = useRef(false)

	const open = useCallback((index) => {
		if (openRef.current === null) {
			settleRef.current = true
			window.dispatchEvent(new Event(TOUR_START_EVENT))
		}
		openRef.current = index
		setStepIndex(index)
		setRect(null)
	}, [])

	const close = useCallback(() => {
		openRef.current = null
		markOnboardingDone()
		window.dispatchEvent(new Event(TOUR_END_EVENT))
		setStepIndex(null)
		setRect(null)
	}, [])

	// Auto-open exactly once per browser for a first-time user, after
	// the sidebar has rendered. Also listen for replays from Settings.
	useEffect(() => {
		if (loading || !user) return undefined
		const maybeStart = () => {
			if (!autoStarted.current && !isOnboardingDone()) {
				autoStarted.current = true
				open(0)
			}
		}
		const timer = setTimeout(maybeStart, TOUR_DELAY_MS)
		const onReplay = () => open(0)
		window.addEventListener(TOUR_EVENT, onReplay)
		return () => {
			clearTimeout(timer)
			window.removeEventListener(TOUR_EVENT, onReplay)
		}
	}, [loading, user, open])

	// Measure the current step's target and keep the rect fresh on
	// resize/scroll. The first measurement after the tour opens waits
	// for the sidebar groups to finish expanding. Missing targets
	// skip forward.
	useEffect(() => {
		if (stepIndex === null) return undefined
		stepRef.current = stepIndex
		const measure = () => {
			const index = stepRef.current
			if (index === null) return
			const el = findStepTarget(STEPS[index].label)
			if (el) {
				setRect(rectFor(el))
			} else if (index < STEPS.length - 1) {
				open(index + 1)
			} else {
				close()
			}
		}
		const run = () => {
			if (settleRef.current) {
				settleRef.current = false
				const timer = setTimeout(measure, EXPAND_SETTLE_MS)
				return () => clearTimeout(timer)
			}
			measure()
			return undefined
		}
		const cleanup = run()
		window.addEventListener('resize', measure)
		window.addEventListener('scroll', measure, true)
		return () => {
			cleanup?.()
			window.removeEventListener('resize', measure)
			window.removeEventListener('scroll', measure, true)
		}
	}, [stepIndex, open, close])

	if (loading || !user || stepIndex === null) return null

	const step = STEPS[stepIndex]
	const isLast = stepIndex === STEPS.length - 1

	const next = () => {
		if (isLast) close()
		else open(stepIndex + 1)
	}
	const back = () => {
		if (stepIndex > 0) open(stepIndex - 1)
	}

	const onKeyDown = (event) => {
		if (event.key === 'Escape') close()
		else if (event.key === 'ArrowRight' || event.key === 'Enter') next()
		else if (event.key === 'ArrowLeft') back()
	}

	// Tooltip placement: below the target by default, above when not
	// enough room below. Clamped into the viewport horizontally.
	const pad = 10
	const tooltipWidth = 300
	const tooltipHeight = 190
	let tipX = rect ? rect.x + rect.w / 2 - tooltipWidth / 2 : 100
	tipX = Math.min(Math.max(pad, tipX), window.innerWidth - tooltipWidth - pad)
	let tipY = rect ? rect.y + rect.h + 12 : 100
	if (rect && rect.y + rect.h + tooltipHeight + pad > window.innerHeight) {
		tipY = Math.max(pad, rect.y - tooltipHeight - 12)
	}

	return createPortal(
		<div
			className="fixed inset-0 z-[60]"
			style={{ pointerEvents: stepIndex === null ? 'none' : 'auto' }}
			onKeyDown={onKeyDown}
		>
			{rect && (
				<>
					<div className="absolute bg-ink/70" style={{ left: 0, top: 0, right: 0, height: Math.max(0, rect.y) }} />
					<div className="absolute bg-ink/70" style={{ left: 0, top: rect.y + rect.h, right: 0, bottom: 0 }} />
					<div className="absolute bg-ink/70" style={{ left: 0, top: rect.y, width: Math.max(0, rect.x), height: rect.h }} />
					<div className="absolute bg-ink/70" style={{ left: rect.x + rect.w, top: rect.y, right: 0, height: rect.h }} />
					<div
						className="absolute rounded-[10px] ring-4 ring-white/80"
						style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
					/>
					<div
						role="dialog"
						aria-label={step.title}
						className="absolute animate-fade-slide w-[300px] rounded-[14px] border border-line bg-white p-4 shadow-xl"
						style={{ left: tipX, top: tipY }}
					>
						<div className="flex items-start justify-between gap-2">
							<p className="font-display text-[15px] font-extrabold tracking-[-0.02em] text-ink">
								{step.title}
							</p>
							<button
								type="button"
								aria-label="Skip tour"
								onClick={close}
								className="rounded-md p-1 text-muted transition-colors hover:bg-paper hover:text-ink"
							>
								<Icon name="close" size={14} />
							</button>
						</div>
						<p className="mt-1.5 text-[13px] leading-[1.55] text-muted">{step.text}</p>
						<div className="mt-3 flex items-center gap-1.5">
							{STEPS.map((item, index) => (
								<span
									key={item.label}
									className={`size-1.5 rounded-full ${index === stepIndex ? 'bg-blue' : 'bg-line'}`}
								/>
							))}
						</div>
						<div className="mt-3 flex items-center justify-between gap-2">
							<button
								type="button"
								className={button.outline}
								onClick={back}
								disabled={stepIndex === 0}
							>
								Back
							</button>
							<button type="button" className={button.primary} onClick={next}>
								{isLast ? 'Done' : 'Next'}
							</button>
						</div>
					</div>
				</>
			)}
		</div>,
		document.body,
	)
}
