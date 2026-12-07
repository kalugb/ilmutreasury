import { useCallback, useEffect, useState } from 'react'
import { KpiCard, Panel, PanelHead, Pill, th, td, toolbarControl } from '../components/ui.jsx'
import { button, rowButton } from '../components/button.js'
import { ConfirmModal } from '../components/Modal.jsx'
import Icon from '../components/Icon.jsx'
import AddReimbursementModal from '../components/AddReimbursementModal.jsx'
import useSelectedOrganization from '../hooks/useSelectedOrganization.js'
import { useToast } from '../context/ToastContext.jsx'
import { getTeams } from '../api/teams.js'
import { list as listReimbursements, remove as removeReimbursements } from '../api/reimbursement.js'
import { formatMoney } from '../utils/format.js'

const STATUS_FILTERS = [
	{ id: 'all', label: 'All' },
	{ id: 'Not reimbursed', label: 'Not reimbursed' },
	{ id: 'Reimbursed', label: 'Reimbursed' },
]

// Set before switching to this tab to auto-open the add modal
// (mirrors the autoEditTeamId pattern used by Folders).
const AUTO_ADD_KEY = 'autoAddReimbursement'

export default function Reimbursement() {
	const selected = useSelectedOrganization()
	const toast = useToast()
	const [records, setRecords] = useState(null)
	const [totals, setTotals] = useState({ reimbursed: 0, notReimbursed: 0, reimbursedCount: 0, notReimbursedCount: 0 })
	const [teams, setTeams] = useState([])
	const [statusFilter, setStatusFilter] = useState('all')
	const [search, setSearch] = useState('')
	const [sort, setSort] = useState('newest')
	const [selecting, setSelecting] = useState(false)
	const [selectedIds, setSelectedIds] = useState(new Set())
	const [editing, setEditing] = useState(null)
	const [confirmDelete, setConfirmDelete] = useState(null)
	const [version, setVersion] = useState(0)
	const [deleting, setDeleting] = useState(false)

	const load = useCallback(() => {
		if (!selected) return
		Promise.all([
			listReimbursements(selected.id),
			getTeams(selected.id).catch(() => []),
		])
			.then(([data, teamList]) => {
				setRecords(data.records)
				setTotals(data.totals)
				setTeams(teamList)
			})
			.catch(() => {
				toast.showError('Could not load reimbursements.')
				setRecords([])
				setTeams([])
			})
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [selected?.id, version])

	useEffect(() => {
		if (selected) load()
	}, [load, selected])

	if (records === null) {
		return <p className="py-10 text-center text-xs text-muted">Loading reimbursements…</p>
	}

	// Auto-open the add modal when another tab sent us here to create one.
	if (sessionStorage.getItem(AUTO_ADD_KEY) === '1') {
		sessionStorage.removeItem(AUTO_ADD_KEY)
		if (editing === null) setEditing({})
	}

	const missingRecords = records.filter((record) => (record.receiptInvolved?.missingReceiptIds ?? []).length > 0)
	const missingReimbursed = missingRecords.filter((record) => record.status === 'Reimbursed').length

	const teamName = (record) => {
		if (record.teamInvolvedId) {
			return teams.find((team) => team.id === record.teamInvolvedId)?.name ?? record.teamInvolved
		}
		return record.teamInvolved || 'Others'
	}

	const visible = records
		.filter((record) => statusFilter === 'all' || record.status === statusFilter)
		.filter((record) => {
			if (!search.trim()) return true
			const needle = search.trim().toLowerCase()
			return (
				record.name.toLowerCase().includes(needle)
				|| teamName(record).toLowerCase().includes(needle)
			)
		})
		.sort((a, b) => {
			const direction = sort === 'newest' ? -1 : 1
			const aDate = a.date || ''
			const bDate = b.date || ''
			if (!aDate && bDate) return 1
			if (aDate && !bDate) return -1
			return direction * aDate.localeCompare(bDate)
		})

	const doDelete = async () => {
		const ids = confirmDelete ?? []
		setDeleting(true)
		try {
			await removeReimbursements(selected.id, ids)
			toast.show(`Deleted ${ids.length} record${ids.length === 1 ? '' : 's'}.`)
			setConfirmDelete(null)
			setSelecting(false)
			setSelectedIds(new Set())
			setVersion((n) => n + 1)
		} catch {
			toast.showError('Delete failed.')
		} finally {
			setDeleting(false)
		}
	}

	return (
		<div className="grid gap-3.5">
			<div className="grid grid-cols-2 gap-3.5 max-[820px]:grid-cols-1">
				<KpiCard
					state="hero"
					label="Total reimbursed"
					value={formatMoney(totals.reimbursed)}
					helper={`${totals.reimbursedCount} record${totals.reimbursedCount === 1 ? '' : 's'} paid out`}
				/>
				<KpiCard
					state="neutral"
					label="Yet to be reimbursed"
					value={formatMoney(totals.notReimbursed)}
					helper={`${totals.notReimbursedCount} record${totals.notReimbursedCount === 1 ? '' : 's'} not reimbursed`}
				/>
			</div>

			{missingRecords.length > 0 && (
				<div className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4" role="alert">
					<Icon name="insight" size={16} className="mt-0.5 shrink-0 text-red-700" />
					<div>
						<p className="text-[13px] font-bold text-red-900">
							{missingRecords.length} record{missingRecords.length === 1 ? '' : 's'} reference{missingRecords.length === 1 ? 's' : ''} receipts that no longer exist
						</p>
						<p className="mt-1 text-xs text-red-900">
							A receipt was deleted, or removed from Google Drive by a sync.
							{missingReimbursed > 0 && ` ${missingReimbursed} of these ${missingReimbursed === 1 ? 'is' : 'are'} marked Reimbursed, so the proof of payment is gone.`}
						</p>
						<ul className="mt-1.5 grid gap-1 text-xs text-red-900">
							{missingRecords.map((record) => (
								<li key={record.id}>
									<strong>{record.name}</strong> ({record.status}): {(record.receiptInvolved.missingReceiptNames ?? []).join(', ')}
								</li>
							))}
						</ul>
					</div>
				</div>
			)}

			<Panel>
				<PanelHead
					title="Reimbursement records"
					subtitle="Track who is owed what, and which receipts back each claim."
					action={
						<div className="flex gap-2">
							{records.length > 0 && (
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
								Add reimbursement
							</button>
						</div>
					}
				/>
				<div className="mb-4 flex flex-wrap items-center gap-3">
					<div className="inline-flex gap-1 rounded-lg border border-line bg-white p-1">
						{STATUS_FILTERS.map((entry) => (
							<button
								key={entry.id}
								type="button"
								aria-pressed={statusFilter === entry.id}
								onClick={() => setStatusFilter(entry.id)}
								className={`min-h-8 rounded-md px-2.5 text-xs font-bold transition-colors duration-200 ease-out ${statusFilter === entry.id ? 'bg-blue text-white' : 'text-muted hover:bg-blue-soft hover:text-blue'}`}
							>
								{entry.label}
							</button>
						))}
					</div>
					<input
						type="search"
						value={search}
						onChange={(event) => setSearch(event.target.value)}
						placeholder="Search name or team…"
						aria-label="Search reimbursement records"
						className={`${toolbarControl} w-56`}
					/>
					<select value={sort} onChange={(event) => setSort(event.target.value)} aria-label="Sort records" className={toolbarControl}>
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
								{selecting && <th className={th} />}
								<th className={th}>Date</th>
								<th className={th}>Name</th>
								<th className={th}>Receipts</th>
								<th className={th}>Team</th>
								<th className={th}>Amount</th>
								<th className={th}>Status</th>
								{!selecting && <th className={th} />}
							</tr>
						</thead>
						<tbody>
							{visible.map((record) => {
								const involved = record.receiptInvolved ?? {}
								const ids = involved.receiptIds ?? []
								const names = involved.receiptNames ?? []
								const missingIds = involved.missingReceiptIds ?? []
								const missingCount = missingIds.length
								return (
									<tr key={record.id}>
										{selecting && (
											<td className={td}>
												<input
													type="checkbox"
													aria-label={`Select ${record.name}`}
													className="accent-blue"
													checked={selectedIds.has(record.id)}
													onChange={() =>
														setSelectedIds((prev) => {
															const next = new Set(prev)
															if (next.has(record.id)) next.delete(record.id)
															else next.add(record.id)
															return next
														})
													}
												/>
											</td>
										)}
										<td className={td}>{record.date ?? '—'}</td>
										<td className={`${td} font-semibold text-ink`}>{record.name}</td>
										<td className={td}>
											{ids.length === 0 && names.length === 0 && '-'}
											{ids.length > 0 && (
												<span title={names.join(', ')}>
													{ids.length} receipt{ids.length === 1 ? '' : 's'}
												</span>
											)}
											{ids.length === 0 && names.length > 0 && (
												<span title={names.join(', ')}>{names.length} receipt{names.length === 1 ? '' : 's'} (legacy)</span>
											)}
											{missingCount > 0 && (
												<span className="ml-1.5 inline-flex items-center gap-1 rounded-[20px] bg-red-soft px-2 py-1 text-[10px] font-bold text-red-700">
													⚠ {missingCount} missing
												</span>
											)}
										</td>
										<td className={td}>{teamName(record)}</td>
										<td className={`${td} font-bold text-ink`}>{formatMoney(record.amount)}</td>
										<td className={td}>
											{record.status === 'Reimbursed'
												? <Pill tone="green">Reimbursed</Pill>
												: <Pill tone="brown">Not reimbursed</Pill>}
										</td>
										{!selecting && (
											<td className={td}>
												<button
													type="button"
													className={rowButton}
													onClick={() => setEditing(record)}
												>
													Edit
												</button>
											</td>
										)}
									</tr>
								)
							})}
							{visible.length === 0 && (
								<tr>
									<td colSpan={selecting ? 8 : 7} className="border-t border-line py-8 text-center text-xs text-muted">
										{records.length === 0 ? (
											<span className="grid justify-items-center gap-3">
												No reimbursement records yet.
												<button type="button" className={button.primary} onClick={() => setEditing({})}>
													<Icon name="plus" size={15} />
													Add reimbursement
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
				<AddReimbursementModal
					key={editing.id ?? 'new'}
					initial={editing}
					orgId={selected.id}
					teams={teams}
					onClose={() => setEditing(null)}
					onSave={() => {
						setEditing(null)
						setVersion((n) => n + 1)
						toast.show(editing?.id ? 'Reimbursement updated.' : 'Reimbursement added.')
					}}
				/>
			)}

			<ConfirmModal
				open={confirmDelete !== null}
				onClose={() => setConfirmDelete(null)}
				onConfirm={doDelete}
				title={`Delete ${confirmDelete?.length ?? 0} record${confirmDelete?.length === 1 ? '' : 's'}`}
				confirmLabel="Delete permanently"
				confirmVariant="danger"
				busy={deleting}
			>
				<p className="text-[13px] leading-[1.55] text-muted">
					{confirmDelete?.length ?? 0} record{confirmDelete?.length === 1 ? '' : 's'} will be permanently removed. This cannot be undone.
				</p>
			</ConfirmModal>
		</div>
	)
}
