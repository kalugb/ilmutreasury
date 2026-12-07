import { useCallback, useEffect, useRef, useState } from 'react'
import { useCurrentUser } from './context/AuthContext.jsx'
import Sidebar from './components/Sidebar.jsx'
import AuthGate from './components/AuthGate.jsx'
import OnboardingTour from './components/OnboardingTour.jsx'
import { OrganizationRequiredEmptyState } from './components/OrganizationContext.jsx'
import Dashboard from './pages/Dashboard.jsx'
import Organization from './pages/Organization.jsx'
import TeamManagement from './pages/TeamManagement.jsx'
import Folders from './pages/Folders.jsx'
import CashFlow from './pages/CashFlow.jsx'
import Agent from './pages/Agent.jsx'
import AIHistory from './pages/AIHistory.jsx'
import Settings from './pages/Settings.jsx'
import NotFound from './pages/NotFound.jsx'
import { dispatchOrgChange, readStoredOrganization } from './hooks/useSelectedOrganization.js'

const PAGES = {
	dashboard: Dashboard,
	organization: Organization,
	teams: TeamManagement,
	folders: Folders,
	reimbursement: CashFlow,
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
	'agent',
	'ai-history',
])

const PAGE_STORAGE_KEY = 'page'
const ORG_STORAGE_KEY = 'selectedOrganization'

export default function App() {
	const { user, loading } = useCurrentUser()
	const [page, setPage] = useState(() => sessionStorage.getItem(PAGE_STORAGE_KEY) ?? 'organization')
	const [selectedOrganization, setSelectedOrganization] = useState(readStoredOrganization)
	const [sidebarWidth, setSidebarWidth] = useState(15)
	const goToRef = useRef(null)

	const goTo = useCallback((next) => {
		setPage(next)
		sessionStorage.setItem(PAGE_STORAGE_KEY, next)
	}, [])
	goToRef.current ??= goTo

	const selectOrganization = useCallback((org) => {
		setSelectedOrganization(org)
	}, [])

	// Keep sessionStorage and every open consumer in sync with the
	// selected organization (doc 03 §6).
	useEffect(() => {
		if (selectedOrganization) {
			sessionStorage.setItem(ORG_STORAGE_KEY, JSON.stringify(selectedOrganization))
		} else {
			sessionStorage.removeItem(ORG_STORAGE_KEY)
		}
		dispatchOrgChange(selectedOrganization)
	}, [selectedOrganization])

	// Landing rules (doc 03 §2): no stored page and no selected org
	// lands on Organizations; returning from Google consent lands on
	// Settings. Any other stored page is kept.
	useEffect(() => {
		if (!user) return
		if (new URLSearchParams(window.location.search).has('googleDrive')) {
			goToRef.current('settings')
			return
		}
		if (!sessionStorage.getItem(PAGE_STORAGE_KEY)) {
			goToRef.current(selectedOrganization ? 'dashboard' : 'organization')
		}
	}, [user, selectedOrganization])

	// Selection is per browser tab; a sign-out clears it entirely.
	useEffect(() => {
		const onForcedSignout = () => setSelectedOrganization(null)
		window.addEventListener('auth:signout', onForcedSignout)
		return () => window.removeEventListener('auth:signout', onForcedSignout)
	}, [])

	if (loading || !user) {
		return <AuthGate loading={loading} signedIn={Boolean(user)} />
	}

	const PageComponent = PAGES[page] ?? NotFound
	const needsOrg = ORG_REQUIRED.has(page)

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
				{needsOrg && !selectedOrganization ? (
					<OrganizationRequiredEmptyState onGoToOrganization={() => goTo('organization')} />
				) : (
					<PageComponent
						goTo={goTo}
						selectedId={selectedOrganization?.id ?? null}
						onSelect={selectOrganization}
					/>
				)}
			</main>
			<OnboardingTour />
		</div>
	)
}
