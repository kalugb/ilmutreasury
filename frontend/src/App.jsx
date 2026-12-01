import { useCallback, useEffect, useRef, useState } from 'react'
import { useCurrentUser } from './context/AuthContext.jsx'
import { useOrganizations } from './context/OrganizationContext.jsx'
import { useSnapshotMode } from './context/SnapshotModeContext.jsx'
import Sidebar from './components/Sidebar.jsx'
import AuthGate from './components/AuthGate.jsx'
import SnapshotBanner from './components/SnapshotBanner.jsx'
import EmptyState from './components/OrganizationRequired.jsx'
import Dashboard from './pages/Dashboard.jsx'
import Organization from './pages/Organization.jsx'
import TeamManagement from './pages/TeamManagement.jsx'
import Folders from './pages/Folders.jsx'
import CashFlow from './pages/CashFlow.jsx'
import Snapshots from './pages/Snapshots.jsx'
import Agent from './pages/Agent.jsx'
import AIHistory from './pages/AIHistory.jsx'
import Settings from './pages/Settings.jsx'
import NotFound from './pages/NotFound.jsx'

const PAGES = {
	dashboard: Dashboard,
	organization: Organization,
	teams: TeamManagement,
	folders: Folders,
	reimbursement: CashFlow,
	snapshots: Snapshots,
	agent: Agent,
	'ai-history': AIHistory,
	settings: Settings,
}

// Pages that require a selected organization before rendering.
const ORG_REQUIRED = new Set([
	'dashboard',
	'teams',
	'folders',
	'reimbursement',
	'snapshots',
	'agent',
	'ai-history',
])

const PAGE_STORAGE_KEY = 'page'

export default function App() {
	const { user, loading } = useCurrentUser()
	const { selected } = useOrganizations()
	const { isSnapshotMode } = useSnapshotMode()
	const [page, setPage] = useState(
		() => sessionStorage.getItem(PAGE_STORAGE_KEY) ?? 'dashboard',
	)
	const [sidebarWidth, setSidebarWidth] = useState(15)

	const goTo = useCallback((next) => {
		setPage(next)
		sessionStorage.setItem(PAGE_STORAGE_KEY, next)
	}, [])
	const goToRef = useRef(null)
	goToRef.current ??= goTo

	// Landing rules from the doc: first sign-in with no org lands on
	// Organization; returning from Google consent lands on Settings.
	useEffect(() => {
		if (!user) return
		if (new URLSearchParams(window.location.search).has('googleDrive')) {
			goToRef.current('settings')
			return
		}
		if (!sessionStorage.getItem(PAGE_STORAGE_KEY)) {
			goToRef.current(selected ? 'dashboard' : 'organization')
		}
	}, [user, selected])

	if (loading || !user) {
		return <AuthGate loading={loading} signedIn={Boolean(user)} />
	}

	const PageComponent = PAGES[page] ?? NotFound
	const needsOrg = ORG_REQUIRED.has(page) && !isSnapshotMode

	return (
		<div
			className="flex min-h-screen bg-paper"
			style={{ '--sidebar-width': `${sidebarWidth}%` }}
		>
			<Sidebar
				page={page}
				goTo={goTo}
				onWidthChange={setSidebarWidth}
			/>
			<main
				className="mx-auto min-w-0 max-w-360 flex-1 px-[clamp(24px,5vw,72px)] py-13 max-[820px]:px-5 max-[820px]:py-8 max-[560px]:px-3.5 max-[560px]:py-7"
			>
				{isSnapshotMode && <SnapshotBanner />}
				{needsOrg && !selected ? (
					<EmptyState />
				) : (
					<PageComponent goTo={goTo} />
				)}
			</main>
		</div>
	)
}
