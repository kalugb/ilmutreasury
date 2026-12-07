import { useEffect, useRef, useState } from 'react'
import { PageHeader, Panel, PanelHead, CountChip, IconTile, input, EmptyState } from '../components/ui.jsx'
import { fieldRequired } from '../components/fieldMarks.jsx'
import { button, rowButton } from '../components/button.js'
import Modal from '../components/Modal.jsx'
import Icon from '../components/Icon.jsx'
import { useCurrentUser } from '../context/AuthContext.jsx'
import { useToast } from '../context/ToastContext.jsx'
import { organizationAPI } from '../api/organization.js'
import { formatMoney } from '../utils/format.js'

// Organizations page (doc 03): lists, creates, edits, selects and
// deletes the signed-in user's organizations. All input is scoped to
// the session on the server; ownerId params are ignored there.

const SELECTED_STORAGE_KEY = 'selectedOrganization'

export default function Organization({ selectedId, onSelect, goTo }) {
	const { user } = useCurrentUser()
	const toast = useToast()
	const [organizations, setOrganizations] = useState([])
	const [loaded, setLoaded] = useState(false)
	const [editing, setEditing] = useState(null) // null | {mode:'create'} | org
	const [removing, setRemoving] = useState(null)
	const [justCreated, setJustCreated] = useState(null)
	const hasFetched = useRef(false)

	const ownerId = user?.userKey

	useEffect(() => {
		if (hasFetched.current) return
		hasFetched.current = true
		organizationAPI
			.getOrganization(ownerId)
			.then((list) => setOrganizations(normalizeList(list)))
			.catch((error) => {
				// 404 means the user has no organizations yet.
				if (error?.response?.status !== 404) {
					toast.showError('Failed to load organizations.')
				}
			})
			.finally(() => setLoaded(true))
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [])

	return (
		<>
			<PageHeader
				eyebrow="Workspace"
				title="Organizations"
				subtitle="Each organization keeps its own teams, receipts and cash records. You work inside one selected organization at a time."
				action={
					<button type="button" className={button.primary} onClick={() => setEditing({ mode: 'create' })}>
						<Icon name="plus" size={15} />
						Add organization
					</button>
				}
			/>

			<Panel>
				<PanelHead
					title="Your organizations"
					subtitle="The selected one is used across every finance page."
					action={<CountChip>{organizations.length}</CountChip>}
				/>
				{!loaded ? (
					<div className="flex items-center justify-center gap-2 py-8 text-xs text-muted">
						<Icon name="spinner" size={15} className="animate-spin" />
						Loading organizations...
					</div>
				) : organizations.length === 0 ? (
					<EmptyState
						icon="grid"
						title="No organizations yet"
						hint="Create your first organization to start adding teams, receipts and cash records."
						action={
							<button type="button" className={button.primary} onClick={() => setEditing({ mode: 'create' })}>
								<Icon name="plus" size={15} />
								Create organization
							</button>
						}
						className="rounded-[14px] border border-dashed border-line"
					/>
				) : (
					<div className="grid">
						{organizations.map((org) => (
							<div
								key={org.id}
								className="flex items-center gap-4 border-t border-line py-4 first:border-t-0 max-[560px]:flex-col max-[560px]:items-start"
							>
								<IconTile icon="grid" />
								<div className="min-w-0 flex-1">
									<div className="flex items-center gap-2">
										<p className="truncate font-display text-[15px] font-bold text-ink">{org.orgName}</p>
										{org.id === selectedId && (
											<span className="inline-flex rounded-[20px] bg-blue-soft px-2 py-1.25 text-[10px] font-bold text-blue">Selected</span>
										)}
									</div>
									<p className="mt-0.5 text-xs text-muted">
										Created {formatDate(org.createdAt)} • Synced from server
									</p>
								</div>
								<div className="flex gap-1.5">
									{org.id === selectedId ? (
										<button type="button" className={rowButton} disabled>
											Selected
										</button>
									) : (
										<button
											type="button"
											className={`${rowButton} border-blue-soft bg-blue-soft text-blue`}
											onClick={() => handleSelect(org, onSelect, toast)}
										>
											Select
										</button>
									)}
									<button
										type="button"
										className={`${rowButton} border-blue-soft bg-blue-soft text-blue`}
										onClick={() => setEditing(org)}
									>
										Edit
									</button>
									<button
										type="button"
										className={`${rowButton} border-brown-soft bg-brown-soft text-brown`}
										onClick={() => setRemoving(org)}
									>
										Remove
									</button>
								</div>
							</div>
						))}
					</div>
				)}
			</Panel>

			{editing !== null && (
				<OrgFormModal
					key={editing.id ?? 'create'}
					initial={editing.id ? editing : null}
					organizations={organizations}
					ownerId={ownerId}
					onClose={() => setEditing(null)}
					onSaved={(saved, wasNew) => {
						setEditing(null)
						if (wasNew) {
							const created = normalizeItem(saved)
							setOrganizations((list) => [...list, created])
							toast.show(`Organization ${saved.orgName} is created successfully.`)
							setJustCreated(created)
						} else {
							setOrganizations((list) =>
								list.map((org) => (org.id === saved.id ? normalizeItem(saved) : org)),
							)
							// Editing the selected org re-selects it under the new name.
							if (saved.id === selectedId && onSelect) onSelect(saved)
							toast.show(`Organization ${saved.orgName} is updated successfully.`)
						}
					}}
				/>
			)}

			{justCreated && (
				<Modal
					open
					onClose={() => setJustCreated(null)}
					title="Organization created"
					size="sm"
					footer={
						<>
							<button type="button" className={button.outline} onClick={() => setJustCreated(null)}>
								Not now
							</button>
							<button
								type="button"
								className={button.primary}
								onClick={() => {
									sessionStorage.setItem('autoAddTeam', '1')
									if (onSelect) onSelect(justCreated)
									setJustCreated(null)
									goTo?.('teams')
								}}
							>
								Add team
							</button>
						</>
					}
				>
					<p className="text-[13px] leading-[1.55] text-muted">
						<strong className="font-bold text-ink">{justCreated.orgName}</strong> has been created
						successfully. Would you like to add a team to it now?
					</p>
				</Modal>
			)}

			{removing !== null && (
				<DeleteOrgModal
					key={removing.id}
					org={removing}
					selected={removing.id === selectedId}
					onClose={() => setRemoving(null)}
					onDeleted={() => {
						setRemoving(null)
						setOrganizations((list) => list.filter((org) => org.id !== removing.id))
						if (removing.id === selectedId && onSelect) onSelect(null)
						toast.show(`Organization ${removing.orgName} removed.`)
					}}
				/>
			)}
		</>
	)
}

function handleSelect(org, onSelect, toast) {
	const payload = { id: org.id, orgName: org.orgName, createdAt: org.createdAt, ownerId: org.ownerId }
	if (onSelect) onSelect(payload)
	sessionStorage.setItem(SELECTED_STORAGE_KEY, JSON.stringify(payload))
	toast.show(`Organization ${org.orgName} selected.`)
}

// Server responses may carry legacy snake_case fields (doc 03 §3).
function normalizeItem(item) {
	if (!item) return null
	const id = item.id ?? item._id
	const orgName = item.orgName ?? item.org_name ?? item.name
	if (!id || !orgName) return null
	return {
		id: String(id),
		orgName,
		ownerId: item.ownerId ?? item.owner_id ?? item.ownerID ?? '',
		createdAt: item.createdAt ?? item.created_at ?? null,
	}
}

function normalizeList(list) {
	return (Array.isArray(list) ? list : []).map(normalizeItem).filter(Boolean)
}

function formatDate(value) {
	if (!value) return '—'
	const date = new Date(value)
	return Number.isNaN(date.getTime())
		? String(value)
		: date.toLocaleDateString('en-MY', { day: 'numeric', month: 'short', year: 'numeric' })
}

function OrgFormModal({ initial, organizations, ownerId, onClose, onSaved }) {
	const [name, setName] = useState(initial?.orgName ?? '')
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState('')
	const toast = useToast()

	const submit = async (event) => {
		event.preventDefault()
		const trimmed = name.trim()
		if (!trimmed) {
			toast.showError(
				initial
					? 'Organization update failed. Enter an organization name.'
					: 'Organization creation failed. Enter an organization name.',
			)
			return
		}
		// Case-insensitive duplicate check against the loaded list.
		const duplicate = organizations.some(
			(org) => org.id !== initial?.id && org.orgName.toLowerCase() === trimmed.toLowerCase(),
		)
		if (duplicate) {
			toast.showError(`Organization ${trimmed} creation failed. That name already exists.`)
			return
		}
		setBusy(true)
		setError('')
		try {
			const saved = initial
				? await organizationAPI.updateOrganization(initial.id, { orgName: trimmed })
				: await organizationAPI.createOrganization({ orgName: trimmed, ownerId })
			onSaved(saved, !initial)
		} catch (err) {
			setError(err.response?.data?.detail ?? 'Failed to save the organization.')
		} finally {
			setBusy(false)
		}
	}

	return (
		<Modal
			open
			onClose={onClose}
			title={initial ? 'Edit organization' : 'Add organization'}
			size="sm"
			footer={
				<>
					<button type="button" className={button.outline} onClick={onClose} disabled={busy}>
						Cancel
					</button>
					<button type="submit" form="org-form" className={button.primary} disabled={busy}>
						{busy && <Icon name="spinner" size={16} className="animate-spin" />}
						{busy ? 'Saving…' : (initial ? 'Save changes' : 'Create')}
					</button>
				</>
			}
		>
			<form id="org-form" onSubmit={submit} noValidate className="grid gap-4">
				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Organization name {fieldRequired}
					<input
						ref={(node) => node?.focus?.()}
						value={name}
						onChange={(event) => setName(event.target.value)}
						className={input}
						placeholder="e.g. Acme Inc."
					/>
				</label>
				{error && (
					<p role="alert" className="text-xs font-bold text-red-600">
						{error}
					</p>
				)}
			</form>
		</Modal>
	)
}

function DeleteOrgModal({ org, selected, onClose, onDeleted }) {
	const toast = useToast()
	const [typed, setTyped] = useState('')
	const [impact, setImpact] = useState(null)
	const [impactError, setImpactError] = useState(false)
	const [busy, setBusy] = useState(false)

	// The modal is keyed by org.id, so it mounts fresh for each org and
	// the impact only needs to be fetched once here.
	useEffect(() => {
		let cancelled = false
		organizationAPI
			.deleteImpact(org.id)
			.then((data) => {
				if (!cancelled) setImpact(data)
			})
			.catch(() => {
				if (!cancelled) setImpactError(true)
			})
		return () => {
			cancelled = true
		}
	}, [org.id])

	const retry = () => {
		setImpactError(false)
		setImpact(null)
		organizationAPI
			.deleteImpact(org.id)
			.then(setImpact)
			.catch(() => setImpactError(true))
	}

	// Case-sensitive exact match required before deletion is possible.
	const nameMatches = typed === org.orgName
	const canDelete = nameMatches && impact !== null && !busy

	const remove = async () => {
		setBusy(true)
		try {
			await organizationAPI.deleteOrganization(org.id)
			onDeleted()
		} catch (err) {
			toast.showError(err.response?.data?.detail ?? 'Failed to remove organization.')
			setBusy(false)
		}
	}

	const impactLines = impact
		? [
				impact.teams > 0 && `${impact.teams} ${impact.teams === 1 ? 'team' : 'teams'}`,
				impact.receipts > 0 && `${impact.receipts} receipts including uploaded files`,
				impact.records > 0 &&
					`${impact.records} reimbursement records (${impact.reimbursedRecords} already reimbursed, totalling ${formatMoney(impact.reimbursedAmount)}). They are deleted forever, not just detached.`,
				impact.cashIns > 0 && `${impact.cashIns} cash in records including proof images`,
				impact.snapshots > 0 && `${impact.snapshots} saved snapshots`,
			].filter(Boolean)
		: []

	return (
		<Modal open onClose={onClose} title={`Remove "${org.orgName}"`} busy={busy}>
			<div className="grid gap-4">
				<div className="rounded-lg border border-red-200 bg-red-50 p-4">
					<p className="text-[13px] font-bold text-red-900">This cannot be undone.</p>
					{impactError ? (
						<>
							<p className="mt-1 text-xs leading-[1.55] text-red-700">
								Could not check what this organization contains, so it can't be deleted safely
								yet.
							</p>
							<button type="button" className={`${button.outline} mt-3`} onClick={retry}>
								<Icon name="sync" size={15} />
								Retry
							</button>
						</>
					) : impact === null ? (
						<p className="mt-2 flex items-center gap-2 text-xs text-red-900">
							<Icon name="spinner" size={14} className="animate-spin" />
							Checking what this organization contains...
						</p>
					) : (
						<>
							<p className="mt-1 text-xs leading-[1.55] text-red-900">
								{selected
									? 'This is your selected organization. Everything it owns is deleted with it:'
									: 'Everything this organization owns is deleted with it:'}
							</p>
							<ul className="mt-3 grid gap-2 border-t border-red-200 pt-3 text-xs text-red-900">
								{impactLines.length > 0 ? (
									impactLines.map((line) => <li key={line}>{line}</li>)
								) : (
									<li>No teams, receipts, records or snapshots will be lost.</li>
								)}
							</ul>
						</>
					)}
				</div>

				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Type the organization name to confirm
					<input
						value={typed}
						onChange={(event) => setTyped(event.target.value)}
						className={input}
						placeholder={org.orgName}
						autoComplete="off"
						aria-invalid={typed.length > 0 && !nameMatches}
					/>
				</label>

				<div className="flex justify-end gap-3">
					<button type="button" className={button.outline} onClick={onClose} disabled={busy}>
						Cancel
					</button>
					<button type="button" className={button.danger} disabled={!canDelete} onClick={remove}>
						{busy && <Icon name="spinner" size={16} className="animate-spin" />}
						{busy ? 'Deleting…' : 'Delete organization'}
					</button>
				</div>
			</div>
		</Modal>
	)
}
