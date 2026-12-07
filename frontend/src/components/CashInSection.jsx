import { useCallback, useEffect, useState } from 'react'
import { Panel, PanelHead, KpiCard, th, td, toolbarControl } from './ui.jsx'
import { button, rowButton } from './button.js'
import Modal, { ConfirmModal } from './Modal.jsx'
import Icon from './Icon.jsx'
import ZoomableImage from './ZoomableImage.jsx'
import AddCashInModal from './AddCashInModal.jsx'
import useSelectedOrganization from '../hooks/useSelectedOrganization.js'
import { useToast } from '../context/ToastContext.jsx'
import { list, remove } from '../api/cashin.js'
import { formatMoney } from '../utils/format.js'

// Cash in tab (doc 10 §2.5): list, add/edit/delete with proof images.
export default function CashInSection() {
	const selected = useSelectedOrganization()
	const toast = useToast()
	const [entries, setEntries] = useState(null)
	const [search, setSearch] = useState('')
	const [sort, setSort] = useState('newest')
	const [selecting, setSelecting] = useState(false)
	const [selectedIds, setSelectedIds] = useState(new Set())
	const [editing, setEditing] = useState(null)
	const [confirmDelete, setConfirmDelete] = useState(null)
	const [deleting, setDeleting] = useState(false)
	const [viewingProof, setViewingProof] = useState(null)

	const load = useCallback(() => {
		if (!selected) return undefined
		return list(selected.id, selected.ownerId)
			.then((data) => setEntries(data.records))
			.catch(() => setEntries([]))
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [selected?.id])

	useEffect(() => {
		if (selected) load()
	}, [load])

	if (entries === null || !selected) {
		return <p className="py-10 text-center text-xs text-muted">Loading cash in…</p>
	}

	// Auto-open the add modal when another tab sent us here to create one
	// (mirrors the autoAddReimbursement / autoEditTeamId patterns).
	if (sessionStorage.getItem('autoAddCashIn') === '1') {
		sessionStorage.removeItem('autoAddCashIn')
		if (editing === null) setEditing({})
	}

	const total = entries.reduce((sum, entry) => sum + entry.amount, 0)
	const visible = entries
		.filter((entry) => {
			const needle = search.toLowerCase()
			return entry.name.toLowerCase().includes(needle) || entry.source.toLowerCase().includes(needle)
		})
		.sort((a, b) => (sort === 'newest' ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date)))

	const allVisibleSelected = visible.length > 0 && visible.every((entry) => selectedIds.has(entry.id))

	return (
		<div className="grid gap-3.5">
			<KpiCard
				state="success"
				label="Total cash in"
				value={formatMoney(total)}
				helper={`${entries.length} record${entries.length === 1 ? '' : 's'} received`}
			/>

			<Panel>
				<PanelHead
					title="Cash in records"
					subtitle="Top-ups, sponsorships and dues. Attach a proof image to each."
					action={
						<div className="flex gap-2">
							{entries.length > 0 && (
								<button
									type="button"
									className={selecting ? button.danger : button.dangerSoft}
									onClick={() => {
										setSelecting(!selecting)
										setSelectedIds(new Set())
									}}
								>
									{selecting ? 'Cancel' : 'Select for deletion'}
								</button>
							)}
							{selecting && (
								<button
									type="button"
									className={button.danger}
									disabled={selectedIds.size === 0}
									onClick={() => setConfirmDelete([...selectedIds])}
								>
									Delete ({selectedIds.size})
								</button>
							)}
							<button type="button" className={button.primary} onClick={() => setEditing({})}>
								<Icon name="plus" size={15} />
								Add cash in
							</button>
						</div>
					}
				/>
				<div className="mb-4 flex items-center gap-3">
					<input
						type="search"
						value={search}
						onChange={(event) => setSearch(event.target.value)}
						placeholder="Search records…"
						aria-label="Search cash in records"
						className={`${toolbarControl} w-56`}
					/>
					<select value={sort} onChange={(event) => setSort(event.target.value)} aria-label="Sort cash in" className={toolbarControl}>
						<optgroup label="Sort by time">
							<option value="newest">Newest first</option>
							<option value="oldest">Oldest first</option>
						</optgroup>
					</select>
				</div>
				<div className="overflow-x-auto">
					<table className="w-full border-collapse text-xs whitespace-nowrap">
						<thead>
							<tr>
								{selecting && (
									<th className={th}>
										<input
											type="checkbox"
											aria-label="Select all visible records"
											className="accent-blue"
											checked={allVisibleSelected}
											onChange={() =>
												setSelectedIds((prev) => {
													const next = new Set(prev)
													if (allVisibleSelected) visible.forEach((entry) => next.delete(entry.id))
													else visible.forEach((entry) => next.add(entry.id))
													return next
												})
											}
										/>
									</th>
								)}
								<th className={th}>Date</th>
								<th className={th}>Name</th>
								<th className={th}>Source</th>
								<th className={th}>Proof</th>
								<th className={th}>Amount</th>
								<th className={th}><span className="sr-only">Actions</span></th>
							</tr>
						</thead>
						<tbody>
							{visible.map((entry) => (
								<tr key={entry.id}>
									{selecting && (
										<td className={td}>
											<input
												type="checkbox"
												aria-label={`Select ${entry.name}`}
												className="accent-blue"
												checked={selectedIds.has(entry.id)}
												onChange={() =>
													setSelectedIds((prev) => {
														const next = new Set(prev)
														if (next.has(entry.id)) next.delete(entry.id)
														else next.add(entry.id)
														return next
													})
												}
											/>
										</td>
									)}
									<td className={td}>{entry.date ?? '—'}</td>
									<td className={`${td} font-semibold text-ink`}>{entry.name}</td>
									<td className={td}>{entry.source}</td>
									<td className={td}>
										{entry.imageUrl ? (
											<button
												type="button"
												className="h-9 w-9 overflow-hidden rounded-md border border-line"
												aria-label={`View proof for ${entry.name}`}
												onClick={() => setViewingProof(entry)}
											>
												<img
													src={entry.imageUrl}
													alt=""
													className="h-full w-full object-cover"
													onError={(event) => {
														event.currentTarget.style.display = 'none'
													}}
												/>
											</button>
										) : (
											<span className="text-muted">-</span>
										)}
									</td>
									<td className={`${td} font-bold text-green`}>+{formatMoney(entry.amount)}</td>
									<td className={td}>
										<button type="button" className={`${rowButton} border-blue-soft bg-blue-soft text-blue`} onClick={() => setEditing(entry)}>
											Edit
										</button>
									</td>
								</tr>
							))}
							{visible.length === 0 && (
								<tr>
									<td colSpan={selecting ? 7 : 6} className="border-t border-line py-8 text-center text-xs text-muted">
										{entries.length === 0 ? (
											<span className="grid justify-items-center gap-3">
												No cash in records yet.
												<button type="button" className={button.primary} onClick={() => setEditing({})}>
													<Icon name="plus" size={15} />
													Add cash in
												</button>
											</span>
										) : (
											'No matching records.'
										)}
									</td>
								</tr>
							)}
						</tbody>
					</table>
				</div>
			</Panel>

			{editing !== null && (
				<AddCashInModal
					key={editing.id ?? 'new'}
					initial={editing}
					orgId={selected.id}
					ownerId={selected.ownerId}
					onClose={() => setEditing(null)}
					onSaved={() => {
						setEditing(null)
						load()
						toast.show('Cash in record saved.')
					}}
				/>
			)}

			<ConfirmModal
				open={confirmDelete !== null}
				busy={deleting}
				onClose={() => setConfirmDelete(null)}
				onConfirm={async () => {
					const ids = confirmDelete ?? []
					setDeleting(true)
					try {
						await remove(selected.id, ids, selected.ownerId)
						setConfirmDelete(null)
						setSelecting(false)
						setSelectedIds(new Set())
						load()
						toast.show(`Deleted ${ids.length} record${ids.length === 1 ? '' : 's'}.`)
					} catch {
						toast.showError('Delete failed.')
					} finally {
						setDeleting(false)
					}
				}}
				title={`Delete ${confirmDelete?.length ?? 0} record${confirmDelete?.length === 1 ? '' : 's'}`}
				confirmLabel="Delete permanently"
				confirmVariant="danger"
			>
				<p className="text-[13px] leading-[1.55] text-muted">
					{confirmDelete?.length ?? 0} record{(confirmDelete?.length ?? 0) === 1 ? '' : 's'} and their
					proof images will be permanently removed. This cannot be undone.
				</p>
			</ConfirmModal>

			{viewingProof && (
				<Modal
					open
					onClose={() => setViewingProof(null)}
					title={`${viewingProof.name} - ${viewingProof.source}`}
					size="2xl"
				>
					<ZoomableImage
						key={viewingProof.id}
						src={viewingProof.imageUrl}
						alt={`${viewingProof.name} proof`}
						heightClass="h-[72vh]"
					/>
				</Modal>
			)}
		</div>
	)
}
