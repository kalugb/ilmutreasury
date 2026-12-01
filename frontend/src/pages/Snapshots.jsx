import { useEffect, useState } from 'react'
import { PageHeader, Panel, PanelHead, CountChip, IconTile, toolbarControl, input, EmptyState } from '../components/ui.jsx'
import { button, rowButton } from '../components/button.js'
import Modal, { ConfirmModal } from '../components/Modal.jsx'
import Icon from '../components/Icon.jsx'
import { useSelectedOrganization } from '../context/OrganizationContext.jsx'
import { useToast } from '../context/ToastContext.jsx'
import { useSnapshotMode } from '../context/SnapshotModeContext.jsx'
import * as snapshotsApi from '../api/snapshots.js'
import { formatMoney } from '../utils/format.js'

export default function Snapshots() {
	const { selected } = useSelectedOrganization()
	const { snapshot: activeSnapshot, enter, isSnapshotMode } = useSnapshotMode()
	const toast = useToast()
	const [snapshots, setSnapshots] = useState(null)
	const [search, setSearch] = useState('')
	const [sort, setSort] = useState('newest')
	const [creating, setCreating] = useState(false)
	const [confirmDelete, setConfirmDelete] = useState(null)

	useEffect(() => {
		if (!selected) return
		let cancelled = false
		snapshotsApi.listSnapshots(selected.id).then((list) => {
			if (!cancelled) setSnapshots(list)
		}).catch(() => toast.showError('Could not load snapshots.'))
		return () => {
			cancelled = true
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [selected?.id])

	if (!selected) return null

	const load = () => snapshotsApi.listSnapshots(selected.id).then(setSnapshots)
		.catch(() => toast.showError('Could not refresh snapshots.'))

	const visible = (snapshots ?? [])
		.filter((entry) => entry.name.toLowerCase().includes(search.toLowerCase()))
		.sort((a, b) => (sort === 'newest' ? b.savedAt.localeCompare(a.savedAt) : a.savedAt.localeCompare(b.savedAt)))

	return (
		<>
			<PageHeader
				eyebrow="Snapshots / Management"
				title="Snapshot Management"
				subtitle="Freeze the current figures to compare later. Viewing a snapshot makes everything read-only."
				action={
					!isSnapshotMode && (
						<button type="button" className={button.primary} onClick={() => setCreating(true)}>
							<Icon name="plus" size={15} />
							Create snapshot
						</button>
					)
				}
			/>

			<Panel>
				<PanelHead
					title="History"
					subtitle="Snapshots never change after they are saved."
					action={snapshots?.length > 0 ? <CountChip>{snapshots.length}</CountChip> : null}
				/>
				{snapshots !== null && snapshots.length > 0 && (
					<div className="mb-4 flex items-center gap-3">
						<input
							type="search"
							value={search}
							onChange={(event) => setSearch(event.target.value)}
							placeholder="Search snapshots…"
							aria-label="Search snapshots"
							className={`${toolbarControl} w-56`}
						/>
						<select value={sort} onChange={(event) => setSort(event.target.value)} aria-label="Sort snapshots" className={toolbarControl}>
							<optgroup label="Sort by time">
								<option value="newest">Newest first</option>
								<option value="oldest">Oldest first</option>
							</optgroup>
						</select>
					</div>
				)}

				{snapshots === null ? (
					<p className="py-10 text-center text-xs text-muted">Loading snapshots…</p>
				) : visible.length === 0 ? (
					<EmptyState
						icon="snapshot"
						title={snapshots.length === 0 ? 'No snapshots yet' : 'No matching snapshots'}
						hint={snapshots.length === 0 ? 'Create one before your next big change.' : 'Try a different search.'}
						className="rounded-[14px] border border-dashed border-line"
					/>
				) : (
					<div className="grid">
						{visible.map((entry) => {
							const isActive = activeSnapshot?.id === entry.id
							return (
								<div key={entry.id} className={`flex items-center gap-4 border-t border-line py-4 first:border-t-0 ${isActive ? '-mx-2 rounded-lg bg-blue-soft/40 px-2' : ''}`}>
									<IconTile icon="snapshot" />
									<div className="min-w-0 flex-1">
										<p className="truncate font-display text-[15px] font-bold text-ink">{entry.name}</p>
										<p className="mt-0.5 text-xs text-muted">Saved {entry.savedAt}</p>
										<p className="mt-1 text-xs text-muted">
											{entry.stats.teams} teams · {entry.stats.receipts} receipts · {entry.stats.reimbursements} reimbursements ·{' '}
											{formatMoney(entry.stats.totalSpent)} total · {formatMoney(entry.stats.reimbursed)} reimbursed ·{' '}
											{entry.stats.cashIn} cash in
										</p>
									</div>
									<div className="flex gap-1.5">
										{isActive ? (
											<span className="inline-flex rounded-[20px] bg-blue-soft px-2 py-1.25 text-[10px] font-bold text-blue">Viewing</span>
										) : (
											<button type="button" className={`${rowButton} border-blue-soft bg-blue-soft text-blue`} onClick={() => enter(entry)}>
												View
											</button>
										)}
										{!isSnapshotMode && (
											<button type="button" className={`${rowButton} border-brown-soft bg-brown-soft text-brown`} onClick={() => setConfirmDelete(entry)}>
												Delete
											</button>
										)}
									</div>
								</div>
							)
						})}
					</div>
				)}
			</Panel>

			{creating && (
				<CreateSnapshotModal
					orgId={selected.id}
					onClose={() => setCreating(false)}
					onCreated={async (created) => {
						setCreating(false)
						await load()
						toast.show('Snapshot saved.')
						enter(created)
					}}
				/>
			)}

			<ConfirmModal
				open={confirmDelete !== null}
				onClose={() => setConfirmDelete(null)}
				onConfirm={async () => {
					await snapshotsApi.deleteSnapshot(confirmDelete.id)
					setConfirmDelete(null)
					await load()
					toast.show('Snapshot deleted. Live data is untouched.')
				}}
				title={`Delete "${confirmDelete?.name ?? ''}"`}
				confirmLabel="Delete snapshot"
				confirmVariant="danger"
			>
				<p className="text-[13px] leading-[1.55] text-muted">
					The snapshot is removed, but the live data it captured is not affected.
				</p>
			</ConfirmModal>
		</>
	)
}

function CreateSnapshotModal({ orgId, onClose, onCreated }) {
	const [name, setName] = useState('')
	const [error, setError] = useState('')
	const [busy, setBusy] = useState(false)

	const submit = async (event) => {
		event.preventDefault()
		if (!name.trim()) {
			setError('Give the snapshot a name.')
			return
		}
		setBusy(true)
		try {
			const created = await snapshotsApi.createSnapshot(orgId, { name: name.trim() })
			onCreated(created)
		} finally {
			setBusy(false)
		}
	}

	return (
		<Modal open onClose={onClose} title="Create snapshot" size="sm" busy={busy}
			footer={
				<>
					<button type="button" className={button.outline} onClick={onClose} disabled={busy}>Cancel</button>
					<button type="submit" form="snapshot-form" className={button.primary} disabled={busy}>
						{busy && <Icon name="spinner" size={16} className="animate-spin" />}
						{busy ? 'Saving…' : 'Save snapshot'}
					</button>
				</>
			}
		>
			<form id="snapshot-form" onSubmit={submit} noValidate>
				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Snapshot name
					<input value={name} onChange={(event) => setName(event.target.value)} className={input} placeholder="e.g. Before competition" autoFocus />
				</label>
				{error && <p role="alert" className="mt-3 text-xs font-bold text-red-600">{error}</p>}
			</form>
		</Modal>
	)
}
