import { button } from './button.js'
import { EmptyState } from './ui.jsx'
import Icon from './Icon.jsx'

// Context banner shown at the top of pages so the active organization
// is always visible and switchable (doc 03 §6).
export function OrganizationContext({ organization, onGoToOrganization }) {
	if (!organization) return null
	return (
		<div className="flex items-center justify-between gap-4 rounded-lg border border-line bg-white px-4 py-3">
			<p className="flex items-center gap-2 text-[13px] text-muted">
				<Icon name="grid" size={15} className="text-blue" />
				<span>
					Selected organization:{' '}
					<strong className="font-bold text-ink">{organization.orgName}</strong>
				</span>
			</p>
			{onGoToOrganization && (
				<button type="button" className={button.outline} onClick={onGoToOrganization}>
					Change Organization
				</button>
			)}
		</div>
	)
}

// Shown by org-dependent pages when no organization is selected.
export function OrganizationRequiredEmptyState({ onGoToOrganization }) {
	return (
		<EmptyState
			icon="grid"
			title="Create and choose an organization first"
			hint="Every page works inside one selected organization. Create one on the Organizations page to get started."
			action={
				onGoToOrganization ? (
					<button type="button" className={button.primary} onClick={onGoToOrganization}>
						Go to Organizations
					</button>
				) : undefined
			}
		/>
	)
}
