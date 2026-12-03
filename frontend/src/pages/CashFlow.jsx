import { useCallback, useEffect, useState } from 'react'
import { PageHeader, Panel, PanelHead, KpiCard, Pill, th, td, toolbarControl, input } from '../components/ui.jsx'
import { button, rowButton } from '../components/button.js'
import Modal, { ConfirmModal } from '../components/Modal.jsx'
import Icon from '../components/Icon.jsx'
import ZoomableImage from '../components/ZoomableImage.jsx'
import useSelectedOrganization from '../hooks/useSelectedOrganization.js'
import { useToast } from '../context/ToastContext.jsx'
import * as cashflowApi from '../api/cashflow.js'
import { list as listReimbursements } from '../api/reimbursement.js'
import Reimbursement from './Reimbursement.jsx'
import { formatMoney } from '../utils/format.js'

const TABS = [
	{ id: 'flow', label: 'Cash flow' },
	{ id: 'in', label: 'Cash in' },
	{ id: 'reimbursement', label: 'Reimbursement' },
]

export default function CashFlow() {
	const [tab, setTab] = useState('flow')

	return (
		<>
			<PageHeader
				eyebrow="Finance / Cash flow"
				title="Cash flow"
				subtitle="Money in, reimbursements out, and the final balance. Proof images are stored privately."
			/>
			<div className="mb-6 inline-flex gap-1 rounded-[14px] border border-line bg-white p-1">
				{TABS.map((entry) => (
					<button
						key={entry.id}
						type="button"
						role="tab"
						aria-selected={tab === entry.id}
						onClick={() => setTab(entry.id)}
						className={`rounded-[11px] px-3.5 py-2 text-[13px] font-bold transition-colors duration-200 ease-out ${tab === entry.id ? 'bg-blue text-white' : 'text-muted hover:bg-blue-soft hover:text-blue'}`}
					>
						{entry.label}
					</button>
				))}
			</div>
			{tab === 'flow' && <FlowTab />}
			{tab === 'in' && <CashInTab />}
			{tab === 'reimbursement' && <Reimbursement />}
		</>
	)
}

function FlowTab() {
	const selected = useSelectedOrganization()
	const [cashIn, setCashIn] = useState(null)
	const [reimbursements, setReimbursements] = useState(null)
	const [typeFilter, setTypeFilter] = useState('all')
	const [search, setSearch] = useState('')
	const [sort, setSort] = useState('newest')
	const [shown, setShown] = useState(20)

	useEffect(() => {
		if (!selected) return
		let cancelled = false
		Promise.all([
			cashflowApi.listCashIn(selected.id).catch(() => []),
			listReimbursements(selected.id)
				.then((data) => data.records)
				.catch(() => []),
		]).then(([inList, rbList]) => {
			if (!cancelled) {
				setCashIn(inList)
				setReimbursements(rbList)
			}
		})
		return () => {
			cancelled = true
		}
	}, [selected?.id])

	if (cashIn === null || reimbursements === null) {
		return <p className="py-10 text-center text-xs text-muted">Loading cash flow…</p>
	}

	const totalIn = cashIn.reduce((sum, entry) => sum + entry.amount, 0)
	const totalReimbursed = reimbursements
		.filter((record) => record.status === 'Reimbursed')
		.reduce((sum, record) => sum + record.amount, 0)
	const final = totalIn - totalReimbursed

	const history = [
		...cashIn.map((entry) => ({
			id: entry.id, date: entry.date, type: 'in', name: entry.name,
			source: entry.source, amount: entry.amount,
		})),
		...reimbursements.map((record) => ({
			id: record.id, date: record.date ?? '—', type: 'out', name: record.name,
			source: record.status, amount: record.amount,
		})),
	]

	const visible = history
		.filter((row) => typeFilter === 'all' || row.type === (typeFilter === 'in' ? 'in' : 'out'))
		.filter((row) => row.name.toLowerCase().includes(search.toLowerCase()))
		.sort((a, b) => (sort === 'newest' ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date)))

	return (
		<div className="grid gap-3.5">
			<div className="grid grid-cols-[1.4fr_1fr_1fr] gap-3.5 max-[820px]:grid-cols-1">
				<KpiCard
					state={final < 0 ? 'alert' : 'hero'}
					label="Final cash flow"
					value={formatMoney(final)}
					helper={final < 0 ? 'Negative balance — more was reimbursed than came in.' : 'What is left after reimbursements.'}
					helperIcon={final < 0 ? 'insight' : 'trend'}
				/>
				<KpiCard state="success" label="Total cash in" value={formatMoney(totalIn)} helper={`${cashIn.length} records`} />
				<KpiCard
					state="neutral"
					label="Total reimbursement"
					value={formatMoney(totalReimbursed)}
					helper={`${reimbursements.filter((r) => r.status === 'Reimbursed').length} paid records`}
				/>
			</div>

			<Panel>
				<PanelHead title="History" subtitle="Every cash movement in this organization." />
				<div className="mb-4 flex flex-wrap items-center gap-3">
					<div className="inline-flex gap-1 rounded-lg border border-line bg-white p-1">
						<FilterSegment active={typeFilter === 'all'} onClick={() => setTypeFilter('all')}>All</FilterSegment>
						<FilterSegment active={typeFilter === 'in'} onClick={() => setTypeFilter('in')}>Cash in</FilterSegment>
						<FilterSegment active={typeFilter === 'out'} onClick={() => setTypeFilter('out')}>Reimbursement</FilterSegment>
					</div>
					<input
						type="search"
						value={search}
						onChange={(event) => setSearch(event.target.value)}
						placeholder="Search records…"
						aria-label="Search cash flow records"
						className={`${toolbarControl} w-56`}
					/>
					<select value={sort} onChange={(event) => setSort(event.target.value)} aria-label="Sort history" className={toolbarControl}>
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
								<th className={th}>Date</th>
								<th className={th}>Type</th>
								<th className={th}>Name</th>
								<th className={th}>Source</th>
								<th className={th}>Amount</th>
							</tr>
						</thead>
						<tbody>
							{visible.slice(0, shown).map((row) => (
								<tr key={row.id}>
									<td className={td}>{row.date}</td>
									<td className={td}>
										{row.type === 'in' ? <Pill tone="green">Cash in</Pill> : <Pill tone="brown">Reimbursement</Pill>}
									</td>
									<td className={`${td} font-semibold text-ink`}>{row.name}</td>
									<td className={td}>{row.source}</td>
									<td className={`${td} font-bold ${row.type === 'in' ? 'text-green' : 'text-red-600'}`}>
										{row.type === 'in' ? '+' : '-'}{formatMoney(row.amount)}
									</td>
								</tr>
							))}
							{visible.length === 0 && (
								<tr>
									<td colSpan={5} className="border-t border-line py-8 text-center text-xs text-muted">
										No matching records.
									</td>
								</tr>
							)}
						</tbody>
					</table>
				</div>
				{shown < visible.length && (
					<div className="mt-4 flex items-center justify-between">
						<p className="text-xs text-muted">Showing {shown} of {visible.length}</p>
						<button type="button" className={button.outline} onClick={() => setShown((n) => n + 20)}>Load more</button>
					</div>
				)}
			</Panel>
		</div>
	)
}

function FilterSegment({ active, children, ...props }) {
	return (
		<button
			type="button"
			aria-pressed={active}
			className={`min-h-8 rounded-md px-2.5 text-xs font-bold transition-colors duration-200 ease-out ${active ? 'bg-blue text-white' : 'text-muted hover:bg-blue-soft hover:text-blue'}`}
			{...props}
		>
			{children}
		</button>
	)
}

function CashInTab() {
	const selected = useSelectedOrganization()
	const toast = useToast()
	const [entries, setEntries] = useState(null)
	const [search, setSearch] = useState('')
	const [sort, setSort] = useState('newest')
	const [selecting, setSelecting] = useState(false)
	const [selectedIds, setSelectedIds] = useState(new Set())
	const [editing, setEditing] = useState(null)
	const [confirmDelete, setConfirmDelete] = useState(null)
	const [viewingProof, setViewingProof] = useState(null)

	const load = useCallback(() => {
		if (!selected) return
		cashflowApi.listCashIn(selected.id).then(setEntries).catch(() => setEntries([]))
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [selected?.id])

	useEffect(() => {
		if (selected) load()
	}, [load])

	if (entries === null) return <p className="py-10 text-center text-xs text-muted">Loading cash in…</p>

	const total = entries.reduce((sum, entry) => sum + entry.amount, 0)
	const visible = entries
		.filter((entry) => entry.name.toLowerCase().includes(search.toLowerCase()))
		.sort((a, b) => (sort === 'newest' ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date)))

	return (
		<div className="grid gap-3.5">
			<KpiCard state="success" label="Total cash in" value={formatMoney(total)} helper={`${entries.length} records`} />

			<Panel>
				<PanelHead
					title="Cash in records"
					subtitle="Top-ups, sponsorships and dues. Attach a proof image to each."
					action={
						<div className="flex gap-2">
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
								{selecting && <th className={th} />}
								<th className={th}>Date</th>
								<th className={th}>Name</th>
								<th className={th}>Source</th>
								<th className={th}>Amount</th>
								<th className={th}>Proof</th>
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
									<td className={td}>{entry.date}</td>
									<td className={`${td} font-semibold text-ink`}>{entry.name}</td>
									<td className={td}>{entry.source}</td>
									<td className={`${td} font-bold text-green`}>+{formatMoney(entry.amount)}</td>
									<td className={td}>
										{entry.proof ? (
											<button type="button" className="text-xs font-bold text-blue underline underline-offset-2" onClick={() => setViewingProof(entry)}>
												View proof
											</button>
										) : (
											<span className="text-muted">No proof image</span>
										)}
									</td>
									<td className={td}>
										<button type="button" className={`${rowButton} border-blue-soft bg-blue-soft text-blue`} onClick={() => setEditing(entry)}>
											Edit
										</button>
									</td>
								</tr>
							))}
							{visible.length === 0 && (
								<tr>
									<td colSpan={7} className="border-t border-line py-8 text-center text-xs text-muted">
										{entries.length === 0 ? 'No cash in records yet.' : 'No matching records.'}
									</td>
								</tr>
							)}
						</tbody>
					</table>
				</div>
			</Panel>

			{editing !== null && (
				<CashInModal
					key={editing.id ?? 'new'}
					initial={editing}
					orgId={selected.id}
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
				onClose={() => setConfirmDelete(null)}
				onConfirm={async () => {
					const ids = confirmDelete ?? []
					for (const id of ids) await cashflowApi.deleteCashIn(id)
					setConfirmDelete(null)
					setSelecting(false)
					setSelectedIds(new Set())
					load()
					toast.show(`Deleted ${ids.length} cash in records.`)
				}}
				title={`Delete ${confirmDelete?.length ?? 0} cash in records`}
				confirmLabel="Delete permanently"
				confirmVariant="danger"
			>
				<p className="text-[13px] leading-[1.55] text-muted">
					This cannot be undone. The records and their proof images are removed.
				</p>
			</ConfirmModal>

			{viewingProof && (
				<Modal open onClose={() => setViewingProof(null)} title={`${viewingProof.name} · proof`} subtitle="Stored privately. Only workspace members can see it." size="2xl">
					<ZoomableImage src={`/mock/proof/${viewingProof.proof}`} alt={`${viewingProof.name} proof`} heightClass="h-[72vh]" />
				</Modal>
			)}
		</div>
	)
}

function CashInModal({ initial, orgId, onClose, onSaved }) {
	const [form, setForm] = useState({
		name: initial?.name ?? '',
		source: initial?.source ?? '',
		amount: initial?.amount != null ? String(initial.amount) : '',
		date: initial?.date ?? new Date().toISOString().slice(0, 10),
	})
	const [file, setFile] = useState(initial?.proof ? { name: initial.proof, existing: true } : null)
	const [error, setError] = useState('')
	const [busy, setBusy] = useState(false)
	const [undo, setUndo] = useState(null)

	const set = (key) => (event) => setForm((prev) => ({ ...prev, [key]: event.target.value }))

	const submit = async (event) => {
		event.preventDefault()
		if (!form.name.trim()) {
			setError('Give the record a name.')
			return
		}
		setBusy(true)
		try {
			const payload = { ...form, amount: Number(form.amount || 0), proof: file?.name ?? null }
			if (initial?.id) await cashflowApi.updateCashIn(initial.id, payload)
			else await cashflowApi.addCashIn(orgId, payload)
			onSaved()
		} catch (err) {
			setError(err.response?.data?.detail ?? 'Could not save the record.')
		} finally {
			setBusy(false)
		}
	}

	return (
		<Modal open onClose={onClose} title={initial?.id ? 'Edit cash in' : 'Add cash in'} busy={busy}>
			<form onSubmit={submit} noValidate className="grid gap-4">
				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Name
					<input value={form.name} onChange={set('name')} className={input} placeholder="e.g. Sponsorship — TechCorp" autoFocus />
				</label>
				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Source
					<input value={form.source} onChange={set('source')} className={input} placeholder="e.g. Sponsor, Bursary, Members" />
				</label>
				<div className="grid grid-cols-2 gap-4 max-[560px]:grid-cols-1">
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Amount
						<div className="relative">
							<span className="absolute top-1/2 left-3 -translate-y-1/2 text-[13px] font-bold text-muted">RM</span>
							<input type="number" min="0" step="0.01" value={form.amount} onChange={set('amount')} className={`${input} pl-9`} />
						</div>
					</label>
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Date
						<input type="date" value={form.date} onChange={set('date')} className={input} />
					</label>
				</div>

				<div className="grid gap-1.75 text-xs font-bold text-ink">
					Proof image
					<span className="text-[11px] font-normal text-muted">PNG, JPEG, WebP or GIF, up to 10 MB. Stored privately.</span>
					<input
						type="file"
						accept="image/png,image/jpeg,image/webp,image/gif"
						onChange={(event) => setFile(event.target.files?.[0] ?? null)}
						className="w-full text-xs file:cursor-pointer file:rounded-[7px] file:border-0 file:bg-blue-soft file:px-3 file:py-2 file:text-[13px] file:font-bold file:text-blue"
						aria-label="Choose proof image"
					/>
				</div>
				{file && (
					<div className="grid gap-2">
						{file.existing ? (
							<ZoomableImage src={`/mock/proof/${file.name}`} alt="Proof preview" heightClass="h-40" />
						) : (
							<ZoomableImage src={URL.createObjectURL(file)} alt="Proof preview" heightClass="h-40" />
						)}
						<div className="flex items-center gap-3">
							<button
								type="button"
								className="text-xs font-bold text-red-600 underline underline-offset-2"
								onClick={() => {
									setUndo(file)
									setFile(null)
								}}
							>
								Remove image
							</button>
							{undo && (
								<button type="button" className="text-xs font-bold text-blue underline underline-offset-2" onClick={() => { setFile(undo); setUndo(null) }}>
									Undo
								</button>
							)}
						</div>
					</div>
				)}

				{error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}
				<div className="flex justify-end gap-3">
					<button type="button" className={button.outline} onClick={onClose} disabled={busy}>Cancel</button>
					<button type="submit" className={button.primary} disabled={busy}>
						{busy && <Icon name="spinner" size={16} className="animate-spin" />}
						{busy ? 'Saving…' : 'Save record'}
					</button>
				</div>
			</form>
		</Modal>
	)
}
