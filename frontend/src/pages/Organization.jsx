import { useEffect, useState } from 'react'
import { PageHeader, Panel, PanelHead, CountChip, IconTile, input } from '../components/ui.jsx'
import { button, rowButton } from '../components/button.js'
import Modal, { ConfirmModal } from '../components/Modal.jsx'
import Icon from '../components/Icon.jsx'
import { useOrganizations } from '../context/OrganizationContext.jsx'
import { useToast } from '../context/ToastContext.jsx'
import { useSnapshotMode } from '../context/SnapshotModeContext.jsx'
import * as orgApi from '../api/organizations.js'
import { formatMoney } from '../utils/format.js'

export default function Organization() {
	const { organizations, selectedId, select, setOrganizations } = useOrganizations()
	const { isSnapshotMode } = useSnapshotMode()
	const toast = useToast()
	const [editing, setEditing] = useState(null)
	const [confirmDelete, setConfirmDelete] = useState(null)

	const refresh = () =>
		orgApi.listOrganizations().then(setOrganizations).catch(() => toast.showError('Could not load organizations.'))

	useEffect(() => {
		refresh()
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [])

	return (
		<>
			<PageHeader
				eyebrow="Workspace"
				title="Organizations"
				subtitle="Each organization keeps its own teams, receipts and cash records. You can switch between them any time."
				action={
					!isSnapshotMode && (
						<button type="button" className={button.primary} onClick={() => setEditing({ name: '' })}>
							<Icon name="plus" size={15} />
							Add organization
						</button>
					)
				}
			/>

			<Panel>
				<PanelHead
					title="Your organizations"
					subtitle="The selected one is used across every finance page."
					action={<CountChip>{organizations.length}</CountChip>}
				/>
				{organizations.length === 0 ? (
					<p className="py-8 text-center text-xs text-muted">No organizations yet. Add your first one above.</p>
				) : (
					<div className="grid">
						{organizations.map((org) => (
							<div key={org.id} className="flex items-center gap-4 border-t border-line py-4 first:border-t-0 max-[560px]:flex-col max-[560px]:items-start">
								<IconTile icon="grid" />
								<div className="min-w-0 flex-1">
									<div className="flex items-center gap-2">
										<p className="truncate font-display text-[15px] font-bold text-ink">{org.name}</p>
										{org.id === selectedId && (
											<span className="inline-flex rounded-[20px] bg-blue-soft px-2 py-1.25 text-[10px] font-bold text-blue">Selected</span>
										)}
									</div>
									<p className="mt-0.5 text-xs text-muted">
										Created {org.createdAt} · Synced from server · {org.receipts} receipts · {org.teams} teams
									</p>
								</div>
								<div className="flex gap-1.5">
									{org.id !== selectedId && (
										<button type="button" className={`${rowButton} border-blue-soft bg-blue-soft text-blue`} onClick={() => select(org.id)}>
											Select
										</button>
									)}
									{!isSnapshotMode && (
										<>
											<button type="button" className={`${rowButton} border-blue-soft bg-blue-soft text-blue`} onClick={() => setEditing(org)}>
												Edit
											</button>
											<button type="button" className={`${rowButton} border-brown-soft bg-brown-soft text-brown`} onClick={() => setConfirmDelete(org)}>
												Remove
											</button>
										</>
									)}
								</div>
							</div>
						))}
					</div>
				)}
			</Panel>

			{editing !== null && (
				<OrgFormModal
					key={editing.id ?? 'new'}
					initial={editing}
					onClose={() => setEditing(null)}
					onSaved={() => {
						setEditing(null)
						refresh()
						toast.show(editing?.id ? 'Organization saved.' : 'Organization added.')
					}}
				/>
			)}

			{confirmDelete !== null && (
				<DeleteOrgModal
					key={confirmDelete.id}
					org={confirmDelete}
					onClose={() => setConfirmDelete(null)}
					onDeleted={() => {
						setConfirmDelete(null)
						refresh()
						toast.show('Organization deleted.')
					}}
				/>
			)}
		</>
	)
}

function OrgFormModal({ initial, onClose, onSaved }) {
	const [name, setName] = useState(initial?.name ?? '')
	const [error, setError] = useState('')
	const [busy, setBusy] = useState(false)

	const submit = async (event) => {
		event.preventDefault()
		if (!name.trim()) {
			setError('Give the organization a name.')
			return
		}
		setBusy(true)
		try {
			if (initial?.id) await orgApi.renameOrganization(initial.id, { name: name.trim() })
			else await orgApi.createOrganization({ name: name.trim() })
			onSaved()
		} catch (err) {
			setError(err.response?.data?.detail ?? 'Could not save the organization.')
		} finally {
			setBusy(false)
		}
	}

	return (
		<Modal open onClose={onClose} title={initial?.id ? 'Edit organization' : 'Add organization'} size="sm"
			footer={
				<>
					<button type="button" className={button.outline} onClick={onClose} disabled={busy}>Cancel</button>
					<button type="submit" form="org-form" className={button.primary} disabled={busy}>
						{busy && <Icon name="spinner" size={16} className="animate-spin" />}
						{busy ? 'Saving…' : 'Save'}
					</button>
				</>
			}
		>
			<form id="org-form" onSubmit={submit} noValidate className="grid gap-4">
				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Name
					<input ref={(node) => node?.focus?.()} value={name} onChange={(event) => setName(event.target.value)} className={input} placeholder="e.g. Robotics Club" />
				</label>
				{error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}
			</form>
		</Modal>
	)
}

// Typed-confirmation delete (doc 7.3): shows the live-loaded impact
// and stays disabled until the exact name is typed.
function DeleteOrgModal({ org, onClose, onDeleted }) {
	const [typed, setTyped] = useState('')
	const [impact, setImpact] = useState(null)
	const [impactError, setImpactError] = useState(false)
	const [busy, setBusy] = useState(false)

	useEffect(() => {
		let cancelled = false
		orgApi.getDeleteImpact(org.id).then((data) => {
			if (!cancelled) setImpact(data)
		}).catch(() => {
			if (!cancelled) setImpactError(true)
		})
		return () => {
			cancelled = true
		}
	}, [org])


	const nameMatches = typed.trim() === org.name
	const ready = nameMatches && impact !== null

	const remove = async () => {
		setBusy(true)
		try {
			await orgApi.deleteOrganization(org.id)
			onDeleted()
		} finally {
			setBusy(false)
		}
	}

	return (
		<Modal open onClose={onClose} title={`Delete "${org.name}"`} busy={busy}>
			<div className="grid gap-4">
				<div className="rounded-lg border border-red-200 bg-red-50 p-4">
					<p className="text-[13px] font-bold text-red-900">This cannot be undone.</p>
					<p className="mt-1 text-xs leading-[1.55] text-red-900">
						Everything the organization owns is deleted with it.
					</p>
					{impact && (
						<ul className="mt-3 grid gap-2 border-t border-red-200 pt-3 text-xs text-red-900">
							<li>{impact.teams} teams</li>
							<li>{impact.receipts} receipts</li>
							<li>
								{impact.reimbursements} reimbursement records ({formatMoney(impact.reimbursedTotal)} reimbursed)
							</li>
							<li>{impact.cashIn} cash in records with proof images</li>
							<li>saved snapshots</li>
						</ul>
					)}
					{impactError && (
						<p className="mt-3 text-xs font-bold text-red-700">
							Could not load what will be deleted. Deletion is blocked until this is known.
						</p>
					)}
				</div>

				{impactError && (
					<button
						type="button"
						className={button.outline}
						onClick={() => {
							setImpactError(false)
							orgApi.getDeleteImpact(org.id).then(setImpact).catch(() => setImpactError(true))
						}}
					>
						<Icon name="sync" size={15} />
						Retry impact check
					</button>
				)}

				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Type the organization name to confirm
					<input
						value={typed}
						onChange={(event) => setTyped(event.target.value)}
						className={input}
						placeholder={org.name}
						autoComplete="off"
						aria-invalid={typed.length > 0 && !nameMatches}
					/>
				</label>

				<div className="flex justify-end gap-3">
					<button type="button" className={button.outline} onClick={onClose} disabled={busy}>Cancel</button>
					<button type="button" className={button.danger} disabled={!ready || busy} onClick={remove}>
						{busy && <Icon name="spinner" size={16} className="animate-spin" />}
						{busy ? 'Deleting…' : 'Delete permanently'}
					</button>
				</div>
			</div>
		</Modal>
	)
}
