import { useEffect, useRef, useState } from 'react'
import Icon from './Icon.jsx'
import { ConfirmModal } from './Modal.jsx'
import { useCurrentUser } from '../context/AuthContext.jsx'
import useSelectedOrganization from '../hooks/useSelectedOrganization.js'
import { TOUR_END_EVENT, TOUR_START_EVENT } from '../hooks/useOnboardingTour.js'

// Nav model (doc 6.1): collapsible groups, click to open, the active
// page's group starts open. Below 560px the bar becomes an icon rail.

const GROUPS = [
	{
		id: 'organization',
		label: 'Organization',
		items: [{ id: 'organization', label: 'Organization', icon: 'grid' }],
	},
	{
		id: 'finance',
		label: 'Finance',
		items: [
			{ id: 'dashboard', label: 'Overview', icon: 'grid' },
			{ id: 'teams', label: 'Team Management', icon: 'users' },
			{ id: 'folders', label: 'Receipts management', icon: 'folder' },
			{ id: 'reimbursement', label: 'Cash flow', icon: 'sync' },
		],
	},
	{
		id: 'ai',
		label: 'AI',
		items: [
			{ id: 'agent', label: 'AI Agent', icon: 'spark' },
			{ id: 'ai-history', label: 'AI Scan History', icon: 'insight' },
		],
	},
	{
		id: 'settings',
		label: 'Settings',
		items: [{ id: 'settings', label: 'Settings', icon: 'sliders' }],
	},
]

const GROUPS_BY_PAGE = {}
for (const group of GROUPS) {
	for (const item of group.items) GROUPS_BY_PAGE[item.id] = group.id
}

export default function Sidebar({ page, goTo, onWidthChange }) {
	const [openGroups, setOpenGroups] = useState(() => ({
		[GROUPS_BY_PAGE[page] ?? 'finance']: true,
	}))
	const { user, signOut } = useCurrentUser()
	const selected = useSelectedOrganization()
	const [confirmSignOut, setConfirmSignOut] = useState(false)
	const [resizing, setResizing] = useState(false)
	// During the onboarding tour every group is expanded so each nav
	// item can be pointed at; the user's own state returns afterwards.
	const preTourGroups = useRef(null)

	useEffect(() => {
		const onTourStart = () => {
			preTourGroups.current = openGroups
			setOpenGroups(Object.fromEntries(GROUPS.map((g) => [g.id, true])))
		}
		const onTourEnd = () => {
			setOpenGroups(preTourGroups.current ?? { [GROUPS_BY_PAGE[page] ?? 'finance']: true })
			preTourGroups.current = null
		}
		window.addEventListener(TOUR_START_EVENT, onTourStart)
		window.addEventListener(TOUR_END_EVENT, onTourEnd)
		return () => {
			window.removeEventListener(TOUR_START_EVENT, onTourStart)
			window.removeEventListener(TOUR_END_EVENT, onTourEnd)
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [page])

	const toggleGroup = (id) =>
		setOpenGroups((state) => ({ ...state, [id]: !state[id] }))

	const startResize = (event) => {
		event.preventDefault()
		setResizing(true)
		const onMove = (moveEvent) => {
			const percent = (moveEvent.clientX / window.innerWidth) * 100
			onWidthChange(Math.min(50, Math.max(10, percent)))
		}
		const onUp = () => {
			setResizing(false)
			window.removeEventListener('mousemove', onMove)
			window.removeEventListener('mouseup', onUp)
		}
		window.addEventListener('mousemove', onMove)
		window.addEventListener('mouseup', onUp)
	}

	const initials = (user?.displayName ?? user?.username ?? '?')
		.split(/\s+/)
		.map((part) => part[0])
		.slice(0, 2)
		.join('')
		.toUpperCase()

	return (
		<aside
			className="sticky top-0 h-svh min-w-55 max-[560px]:min-w-0 max-[560px]:w-[58px] shrink-0 border-r border-line bg-sidebar max-[560px]:overflow-visible"
			style={{ width: 'var(--sidebar-width, 15%)' }}
		>
			<div className="flex h-full flex-col px-3 max-[560px]:px-1">
				<div className="flex items-center gap-2.5 px-1.75 py-5 max-[560px]:justify-center max-[560px]:px-0">
					<div className="flex size-7.5 items-center justify-center rounded-[9px] bg-blue text-white">
						<Icon name="spark" size={15} />
					</div>
					<span className="font-display text-base font-extrabold text-ink max-[560px]:hidden">
						AI Treasurer
					</span>
				</div>

				<nav className="flex-1 overflow-y-auto pb-3">
					{GROUPS.map((group) => {
						const isOpen = openGroups[group.id] ?? false
						return (
							<div key={group.id} className="mb-1.5">
								<button
									type="button"
									aria-expanded={isOpen}
									onClick={() => toggleGroup(group.id)}
									className="flex w-full items-center justify-between rounded-md px-2 py-1.75 text-[10px] font-bold tracking-[0.12em] uppercase text-muted transition-colors hover:text-ink max-[560px]:hidden"
								>
									{group.label}
									<Icon
										name="chevron"
										size={12}
										className={`transition-transform duration-200 ease-out ${isOpen ? 'rotate-90' : ''}`}
									/>
								</button>
								<div
									className={`grid transition-[grid-template-rows] duration-200 ease-out ${isOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'} max-[560px]:grid-rows-[1fr]`}
								>
									<div className="overflow-hidden">
										<div className="grid gap-0.5 pb-1 max-[560px]:grid-cols-1">
											{group.items.map((item) => {
												const active = page === item.id
												return (
													<button
														key={item.id}
														type="button"
														aria-current={active ? 'page' : undefined}
														onClick={() => goTo(item.id)}
														title={item.label}
														className={`flex min-h-10 items-center rounded-[9px] px-3 text-[14px] transition-colors duration-200 ease-out max-[560px]:justify-center max-[560px]:px-0 ${
															active
																? 'bg-blue-soft font-bold text-blue'
																: 'text-muted hover:bg-blue-soft hover:text-blue'
														}`}
													>
														<Icon name={item.icon} size={16} />
														<span className="ml-2.5 max-[560px]:hidden">{item.label}</span>
													</button>
												)
											})}
										</div>
									</div>
								</div>
							</div>
						)
					})}
				</nav>

				<div className="mt-auto border-t border-line pt-3 max-[560px]:border-t-0">
					<div className="mb-3 max-[560px]:hidden">
						<p className="mb-1.5 px-2 text-[10px] font-bold tracking-[0.12em] uppercase text-muted">
							Organization
						</p>
						<div className="flex items-center gap-2 rounded-lg border border-line bg-white px-2 py-1.75">
							<div className="flex size-6.5 shrink-0 items-center justify-center rounded-md bg-blue-soft text-blue">
								<Icon name="grid" size={13} />
							</div>
							<span className="truncate text-[12px] font-bold text-ink">
								{selected?.orgName ?? 'None selected'}
							</span>
						</div>
					</div>
					<div className="flex items-center gap-2.5 px-1 py-1.5 max-[560px]:justify-center">
						<div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brown-soft text-[11px] font-bold text-brown">
							{initials}
						</div>
						<div className="min-w-0 flex-1 max-[560px]:hidden">
							<p className="truncate text-[12px] font-bold text-ink">{user?.displayName}</p>
							<p className="truncate text-[11px] text-muted">{user?.email}</p>
						</div>
						<button
							type="button"
							aria-label="Sign out"
							title="Sign out"
							onClick={() => setConfirmSignOut(true)}
							className="rounded-md p-1.5 text-muted transition-colors hover:bg-red-soft hover:text-red-700 focus-visible:outline-[3px] focus-visible:outline-blue-ring max-[560px]:hidden"
						>
							<Icon name="logout" size={15} />
						</button>
					</div>
				</div>
			</div>

			<button
				type="button"
				aria-label="Resize sidebar"
				onMouseDown={startResize}
				className={`absolute top-1/2 -right-3.5 z-2 flex size-7 cursor-col-resize items-center justify-center rounded-full border border-line bg-white text-muted shadow-sm transition-colors hover:text-blue max-[560px]:hidden ${resizing ? 'text-blue' : ''}`}
			>
				<Icon name="resize" size={12} />
			</button>

			<ConfirmModal
				open={confirmSignOut}
				onClose={() => setConfirmSignOut(false)}
				onConfirm={signOut}
				title="Sign out"
				confirmLabel="Sign out"
				confirmVariant="danger"
				busy={false}
			>
				<p className="text-[13px] leading-[1.55] text-muted">
					You will need to sign in again to access your organizations. Nothing is lost —
					your receipts, budgets and cash records stay as they are.
				</p>
			</ConfirmModal>
		</aside>
	)
}
