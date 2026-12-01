import { useOrganizations } from '../context/OrganizationContext.jsx'
import { button } from './button.js'
import { EmptyState } from './ui.jsx'

// Rendered instead of org-dependent pages when nothing is selected.
export default function OrganizationRequired() {
	const { organizations, goTo } = useOrganizations()
	return (
		<EmptyState
			icon="grid"
			title={organizations.length === 0 ? 'Create an organization first' : 'Select an organization'}
			hint="Receipts, budgets and cash records all belong to an organization. Pick one to continue."
			action={
				organizations.length === 0 ? (
					<button
						type="button"
						className={button.primary}
						onClick={() => goTo('organization')}
					>
						Add organization
					</button>
				) : (
					<button
						type="button"
						className={button.primary}
						onClick={() => goTo('organization')}
					>
						Choose an organization
					</button>
				)
			}
		/>
	)
}
