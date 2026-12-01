import { useCallback, useEffect, useMemo, useState } from 'react'
import { PageHeader, Panel, EmptyState, Pill, toolbarControl, input } from '../components/ui.jsx'
import { button } from '../components/button.js'
import Modal, { ConfirmModal } from '../components/Modal.jsx'
import Icon from '../components/Icon.jsx'
import ZoomableImage from '../components/ZoomableImage.jsx'
import { useSelectedOrganization } from '../context/OrganizationContext.jsx'
import { useToast } from '../context/ToastContext.jsx'
import { useSnapshotMode } from '../context/SnapshotModeContext.jsx'
import * as receiptsApi from '../api/receipts.js'
import * as teamsApi from '../api/teams.js'
import { formatMoney } from '../utils/format.js'

const FILTER_KEYS = {
	source: 'receipts:source',
	dateOrder: 'receipts:dateOrder',
	reimbursed: 'receipts:reimbursed',
	groupView: 'receipts:groupView',
	showFilters: 'receipts:showFilters',
	team: 'receipts:team',
}

const stored = (key, fallback) => {
	const value = localStorage.getItem(FILTER_KEYS[key])
	return value === null ? fallback : value
}

export default function Folders() {
	const { selected } = useSelectedOrganization()
	const { isSnapshotMode } = useSnapshotMode()
	const toast = useToast()

	const [teams, setTeams] = useState([])
	const [receipts, setReceipts] = useState(null)
	const [teamFilter, setTeamFilter] = useState(() => stored('team', 'all'))
	const [groupView, setGroupView] = useState(() => stored('groupView', 'grouped') === 'grouped')
	const [showFilters, setShowFilters] = useState(() => stored('showFilters', 'true') === 'true')
	const [state, setState] = useState({
		search: '',
		group: 'all',
		source: stored('source', 'all'),
		reimbursed: stored('reimbursed', 'all'),
		duplicates: 'all',
		sort: 'newest',
	})
	const [selecting, setSelecting] = useState(false)
	const [selectedIds, setSelectedIds] = useState(new Set())
	const [previewIndex, setPreviewIndex] = useState(null)
	const [adding, setAdding] = useState(false)
	const [grouping, setGrouping] = useState(false)
	const [settingAmounts, setSettingAmounts] = useState(false)
	const [confirmDelete, setConfirmDelete] = useState(false)

	const load = useCallback(async () => {
		if (!selected) return
		try {
			const [receiptList, teamList] = await Promise.all([
				receiptsApi.listReceipts(selected.id),
				teamsApi.listTeams(selected.id),
			])
			setReceipts(receiptList)
			setTeams(teamList)
		} catch {
			toast.showError('Could not load receipts.')
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [selected?.id])

	useEffect(() => {
		// eslint-disable-next-line react-hooks/set-state-in-effect
		load()
	}, [load])

	useEffect(() => {
		localStorage.setItem(FILTER_KEYS.groupView, groupView ? 'grouped' : 'one-by-one')
		localStorage.setItem(FILTER_KEYS.showFilters, String(showFilters))
		localStorage.setItem(FILTER_KEYS.team, teamFilter)
		localStorage.setItem(FILTER_KEYS.source, state.source)
		localStorage.setItem(FILTER_KEYS.reimbursed, state.reimbursed)
		localStorage.setItem(FILTER_KEYS.dateOrder, state.sort)
	}, [groupView, showFilters, teamFilter, state.source, state.reimbursed, state.sort])

	const teamName = (id) => teams.find((team) => team.id === id)?.name ?? 'Unknown team'

	const activeTeam = teamFilter === 'all' ? null : teams.find((team) => team.id === teamFilter)

	const teamReceipts = useMemo(
		() => (receipts ?? []).filter((receipt) => teamFilter === 'all' || receipt.teamId === teamFilter),
		[receipts, teamFilter],
	)

	const visible = useMemo(() => {
		let list = teamReceipts
		if (state.search) {
			const query = state.search.toLowerCase()
			list = list.filter(
				(receipt) =>
					receipt.filename.toLowerCase().includes(query) ||
					(receipt.label ?? '').toLowerCase().includes(query),
			)
		}
		if (state.group !== 'all') {
			list = list.filter((receipt) =>
				state.group === 'grouped' ? receipt.groupId : !receipt.groupId,
			)
		}
		if (state.source !== 'all') list = list.filter((receipt) => receipt.source === state.source)
		if (state.reimbursed !== 'all') {
			list = list.filter((receipt) => (state.reimbursed === 'yes' ? receipt.reimbursed : !receipt.reimbursed))
		}
		if (state.duplicates !== 'all') {
			list = list.filter((receipt) => receipt.duplicateStatus === state.duplicates)
		}
		return list.slice().sort((a, b) =>
			state.sort === 'newest' ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date),
		)
	}, [teamReceipts, state])

	const pendingReview = visible.filter((receipt) => receipt.duplicateStatus === 'pending')

	// Budget summary for the selected team (doc 7.5).
	const spent = teamReceipts
		.filter((receipt) => receipt.duplicateStatus !== 'confirmed')
		.reduce((sum, receipt) => sum + (receipt.amount ?? 0), 0)
	const budget = activeTeam?.budget ?? 0
	const remaining = budget - spent
	const budgetTight = activeTeam && (remaining < 0 || (budget > 0 && remaining / budget < 0.1))

	const grouped = useMemo(() => {
		if (!groupView) return null
		const groups = new Map()
		for (const receipt of visible) {
			const key = receipt.groupId ?? receipt.id
			if (!groups.has(key)) groups.set(key, { key, name: null, receipts: [] })
			const bucket = groups.get(key)
			bucket.receipts.push(receipt)
			if (receipt.groupId) bucket.name = bucket.name ?? receipt.groupName
		}
		return [...groups.values()]
	}, [visible, groupView])

	const toggleSelect = (id) => {
		setSelectedIds((prev) => {
			const next = new Set(prev)
			if (next.has(id)) next.delete(id)
			else next.add(id)
			return next
		})
	}

	const selectableIds = visible.filter((receipt) => receipt.reimbursed !== true).map((receipt) => receipt.id)

	const clearFilters = () =>
		setState({ search: '', group: 'all', source: 'all', reimbursed: 'all', duplicates: 'all', sort: 'newest' })

	const deleteSelected = async () => {
		try {
			await receiptsApi.deleteReceipts([...selectedIds])
			setConfirmDelete(false)
			setSelecting(false)
			setSelectedIds(new Set())
			await load()
			toast.show(`Deleted ${selectedIds.size} receipts.`)
		} catch {
			toast.showError('Could not delete the receipts.')
		}
	}

	const simulateSync = async () => {
		toast.show('Syncing Google Drive…')
		await load()
		toast.show('Drive sync finished.')
	}

	const fillAllWithAI = async () => {
		toast.show('AI is filling missing amounts…')
		await load()
		toast.show('AI filled what it could. Review each receipt.')
	}

	const receiptsNeedingAmount = (receipts ?? []).filter((receipt) => receipt.amount == null)

	return (
		<>
			<PageHeader
				eyebrow="Finance / Receipts management"
				title="Receipts"
				subtitle="Every receipt synced from Drive or uploaded here. AI can read amounts, you approve every save."
				action={
					<select
						value={teamFilter}
						onChange={(event) => {
							setTeamFilter(event.target.value)
							setSelectedIds(new Set())
						}}
						aria-label="Filter by team"
						className={`${toolbarControl} h-10.5 min-w-44`}
					>
						<option value="all">All teams</option>
						{teams.map((team) => (
							<option key={team.id} value={team.id}>{team.name}</option>
						))}
					</select>
				}
			/>

			{activeTeam && (
				<div
					className={`mb-4 flex flex-wrap items-center justify-between gap-4 rounded-[14px] border p-5.5 max-[560px]:p-4 ${
						budgetTight ? 'border-red-200 bg-red-50 text-red-900' : 'border-line bg-white text-ink'
					}`}
				>
					<div>
						<p className={`text-[10px] font-bold tracking-[0.06em] uppercase ${budgetTight ? 'text-red-700' : 'text-muted'}`}>
							{activeTeam.name} · Budget summary
						</p>
						<p className="font-display mt-1.5 text-[24px] font-bold tracking-tighter">{formatMoney(spent)}</p>
					</div>
					<div className="text-right">
						<p className={`text-[10px] font-bold tracking-[0.06em] uppercase ${budgetTight ? 'text-red-700' : 'text-muted'}`}>
							Remaining budget
						</p>
						<p className="font-display mt-1.5 text-[20px] font-bold">
							{remaining < 0 ? '-' : ''}{formatMoney(Math.abs(remaining)).replace('RM', 'RM')}
						</p>
					</div>
					{budgetTight && (
						<p className="flex w-full items-center gap-1.5 text-xs font-bold">
							<Icon name="insight" size={15} />
							{remaining < 0
								? `Over budget by ${formatMoney(Math.abs(remaining))}.`
								: `Less than 10% of the budget left (${formatMoney(remaining)}).`}
						</p>
					)}
				</div>
			)}

			<Panel className="mb-4">
				<div className="flex flex-wrap items-center gap-3">
					<div className="flex items-center gap-2.5">
						<p className="text-[13px] font-bold text-ink">Team receipts</p>
						<Count>{visible.length}</Count>
						<div className="inline-flex gap-1 rounded-lg border border-line bg-white p-1">
							<SegmentButton active={groupView} onClick={() => setGroupView(true)}>Grouped</SegmentButton>
							<SegmentButton active={!groupView} onClick={() => setGroupView(false)}>One by one</SegmentButton>
						</div>
						<button
							type="button"
							className="text-xs font-bold text-blue"
							onClick={() => setShowFilters((value) => !value)}
						>
							{showFilters ? 'Hide filters' : 'Show filters'}
						</button>
					</div>

					<div className="ml-auto flex flex-wrap items-center gap-2">
						{!selecting ? (
							<>
								<button type="button" className={button.outline} onClick={load} title="Reload receipts from the server">
									<Icon name="sync" size={15} />
									Refresh
								</button>
								{!isSnapshotMode && (
									<>
										<button type="button" className={button.secondary} onClick={simulateSync} title="Pull new receipts from the team's Drive folder">
											<Icon name="sync" size={15} />
											Sync Google Drive
										</button>
										<button
											type="button"
											className={button.warning}
											disabled={receiptsNeedingAmount.length === 0}
											title={receiptsNeedingAmount.length === 0 ? 'Every receipt has an amount' : 'Fill missing amounts one by one'}
											onClick={() => setSettingAmounts(true)}
										>
											Set missing amounts ({receiptsNeedingAmount.length})
										</button>
										<button
											type="button"
											className={button.outline}
											disabled={groupView}
											title={groupView ? 'Switch to one-by-one to group receipts' : 'Combine selected receipts into a group'}
											onClick={() => setGrouping(true)}
										>
											Group receipts
										</button>
										<button
											type="button"
											className={button.dangerSoft}
											onClick={() => {
												setSelecting(true)
												setSelectedIds(new Set())
											}}
										>
											Select for deletion
										</button>
										<button type="button" className={button.primary} onClick={() => setAdding(true)}>
											<Icon name="plus" size={15} />
											Add receipt
										</button>
									</>
								)}
							</>
						) : (
							<>
								<button type="button" className={button.quiet} onClick={() => setSelectedIds(new Set(selectableIds))}>
									Select all ({selectableIds.length})
								</button>
								<button type="button" className={button.quiet} onClick={() => setSelectedIds(new Set())}>
									Clear selection
								</button>
								<button type="button" className={button.danger} disabled={selectedIds.size === 0} onClick={() => setConfirmDelete(true)}>
									Delete ({selectedIds.size})
								</button>
								<button
									type="button"
									className={button.primary}
									disabled={selectedIds.size === 0 || groupView}
									title={groupView ? 'Switch to one-by-one to group receipts' : undefined}
									onClick={() => setGrouping(true)}
								>
									Group ({selectedIds.size})
								</button>
								<button
									type="button"
									className={button.outline}
									onClick={() => {
										setSelecting(false)
										setSelectedIds(new Set())
									}}
								>
									Cancel
								</button>
							</>
						)}
					</div>
				</div>

				{showFilters && (
					<div className="mt-4 grid grid-cols-[1.5fr_repeat(5,minmax(0,1fr))auto] gap-3 border-t border-line pt-4 max-[900px]:grid-cols-2">
						<input
							type="search"
							value={state.search}
							onChange={(event) => setState((prev) => ({ ...prev, search: event.target.value }))}
							placeholder="Search receipts…"
							aria-label="Search receipts"
							className={`${toolbarControl} w-full`}
						/>
						<Select label="Group" value={state.group} onChange={(value) => setState((prev) => ({ ...prev, group: value }))}>
							<option value="all">All receipts</option>
							<option value="grouped">In groups</option>
							<option value="ungrouped">Not grouped</option>
						</Select>
						<Select label="Source" value={state.source} onChange={(value) => setState((prev) => ({ ...prev, source: value }))}>
							<option value="all">All sources</option>
							<option value="drive">Google Drive</option>
							<option value="upload">Uploaded</option>
						</Select>
						<Select label="Reimbursement" value={state.reimbursed} onChange={(value) => setState((prev) => ({ ...prev, reimbursed: value }))}>
							<option value="all">Any status</option>
							<option value="yes">Reimbursed</option>
							<option value="no">Not reimbursed</option>
						</Select>
						<Select label="Duplicates" value={state.duplicates} onChange={(value) => setState((prev) => ({ ...prev, duplicates: value }))}>
							<option value="all">All</option>
							<option value="pending">Pending review</option>
							<option value="confirmed">Confirmed</option>
						</Select>
						<Select label="Sort by" value={state.sort} onChange={(value) => setState((prev) => ({ ...prev, sort: value }))}>
							<optgroup label="Sort by time">
								<option value="newest">Newest first</option>
								<option value="oldest">Oldest first</option>
							</optgroup>
						</Select>
						<button type="button" className={`${button.outline} h-9 min-h-9 px-2.5 text-[12px]`} onClick={clearFilters}>
							Clear filters
						</button>
					</div>
				)}
			</Panel>

			{pendingReview.length > 0 && !isSnapshotMode && (
				<div className="mb-4 flex items-center justify-between gap-4 rounded-lg border border-line bg-brown-soft px-4 py-3">
					<p className="text-[13px] font-bold text-brown">
						{pendingReview.length} receipt{pendingReview.length === 1 ? '' : 's'} need duplicate review.
					</p>
					<button type="button" className="text-xs font-bold text-brown-dark underline underline-offset-2" onClick={() => setPreviewIndex(visible.indexOf(pendingReview[0]))}>
						Review them
					</button>
				</div>
			)}

			{receipts === null ? (
				<p className="py-10 text-center text-xs text-muted">Loading receipts…</p>
			) : visible.length === 0 ? (
				<EmptyState
					icon="folder"
					title={teamReceipts.length === 0 ? 'No receipts yet' : 'No matching receipts'}
					hint={teamReceipts.length === 0 ? 'Sync Google Drive or add a receipt to get started.' : 'The filters removed everything. Clear them to see the receipts again.'}
					className="rounded-[14px] border border-dashed border-line"
				/>
			) : (
				<div className="grid grid-cols-2 gap-4 min-[700px]:grid-cols-3 min-[1050px]:grid-cols-5">
					{grouped
						? grouped.map((bucket) => (
								<GroupTile
									key={bucket.key}
									bucket={bucket}
									teamName={teamName}
									onOpen={() => setPreviewIndex(visible.indexOf(bucket.receipts[0]))}
								/>
							))
						: visible.map((receipt, index) => (
								<ReceiptTile
									key={receipt.id}
									receipt={receipt}
									teamName={teamName(receipt.teamId)}
									selecting={selecting}
									selected={selectedIds.has(receipt.id)}
									selectable={!receipt.reimbursed}
									onToggle={() => toggleSelect(receipt.id)}
									onOpen={() => setPreviewIndex(index)}
								/>
							))}
				</div>
			)}

			<ReceiptPreview
				receipts={visible}
				index={previewIndex}
				onIndex={(next) => setPreviewIndex(next)}
				onClose={() => setPreviewIndex(null)}
				teams={teams}
				onSaved={load}
			/>

			{adding && (
				<AddReceiptModal
					orgId={selected?.id}
					teams={teams}
					defaultTeamId={teamFilter === 'all' ? '' : teamFilter}
					onClose={() => setAdding(false)}
					onAdded={async () => {
						setAdding(false)
						await load()
						toast.show('Receipt uploaded.')
					}}
				/>
			)}

			{settingAmounts && (
				<SetAmountsModal
					receipts={receiptsNeedingAmount}
					onClose={() => setSettingAmounts(false)}
					onSaved={load}
					onFillAll={fillAllWithAI}
				/>
			)}

			{grouping && (
				<GroupNameModal
					selectedCount={selectedIds.size}
					onClose={() => setGrouping(false)}
					onConfirm={async (name) => {
						setGrouping(false)
						const ids = selectedIds.size > 0 ? [...selectedIds] : []
						if (ids.length > 0) {
							await receiptsApi.createGroup(selected.id, { name, teamId: teamFilter === 'all' ? null : teamFilter, receiptIds: ids })
							await load()
							toast.show('Receipts grouped.')
						}
					}}
				/>
			)}

			<ConfirmModal
				open={confirmDelete}
				onClose={() => setConfirmDelete(false)}
				onConfirm={deleteSelected}
				title={`Delete ${selectedIds.size} receipts`}
				confirmLabel="Delete permanently"
				confirmVariant="danger"
			>
				<p className="text-[13px] leading-[1.55] text-muted">
					This cannot be undone. The receipts and their scan history are removed.
				</p>
				<ul className="mt-3 grid max-h-48 gap-1.5 overflow-y-auto rounded-lg border border-line p-3 text-xs">
					{visible
						.filter((receipt) => selectedIds.has(receipt.id))
						.map((receipt) => (
							<li key={receipt.id} className="flex items-center justify-between gap-3">
								<span className="truncate text-muted">{receipt.filename}</span>
								<span className="font-bold text-ink">
									{receipt.amount == null ? 'Amount not set' : formatMoney(receipt.amount)}
								</span>
							</li>
						))}
				</ul>
				{visible.some((receipt) => selectedIds.has(receipt.id) && receipt.reimbursed) && (
					<p className="mt-3 flex items-center gap-1.5 text-xs font-bold text-red-600">
						<Icon name="insight" size={14} />
						Some of these are tracked by reimbursement records.
					</p>
				)}
			</ConfirmModal>
		</>
	)
}

function Count({ children }) {
	return (
		<span className="rounded-[20px] bg-blue-soft px-2.25 py-1.5 text-[11px] font-bold text-blue">{children}</span>
	)
}

function SegmentButton({ active, children, ...props }) {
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

function Select({ label, value, onChange, children }) {
	return (
		<label className="grid gap-1.5 text-[11px] font-bold text-ink">
			{label}
			<select value={value} onChange={(event) => onChange(event.target.value)} className={`${toolbarControl} w-full`}>
				{children}
			</select>
		</label>
	)
}

// Placeholder image for mocked receipts — receipts carry filenames,
// not real images, in the mock layer.
function ReceiptImage({ className = '' }) {
	return (
		<div className={`flex items-center justify-center bg-paper text-muted ${className}`} aria-hidden="true">
			<Icon name="receipt" size={34} className="opacity-40" />
		</div>
	)
}

function ReceiptTile({ receipt, teamName, selecting, selected, selectable, onToggle, onOpen }) {
	return (
		<button
			type="button"
			aria-pressed={selecting ? selected : undefined}
			onClick={() => (selecting && selectable ? onToggle() : onOpen())}
			className={`group relative flex flex-col overflow-hidden rounded-[14px] border bg-white text-left shadow-sm transition-[transform,box-shadow,border-color] duration-200 ease-out hover:-translate-y-0.5 hover:shadow-md ${selected ? 'border-blue ring-[3px] ring-blue-ring' : 'border-line hover:border-blue'} ${receipt.duplicateStatus === 'confirmed' ? 'opacity-50' : ''} ${selecting && !selectable ? 'opacity-40' : ''}`}
		>
			<div className="relative">
				<ReceiptImage className="aspect-[1.15] w-full" />
				{receipt.reimbursed ? (
					<span className="absolute top-2 left-2 rounded-full bg-green-soft px-2 py-0.5 text-[10px] font-bold text-green">Reimbursed</span>
				) : (
					<span className="absolute top-2 left-2 rounded-full bg-brown-soft px-2 py-0.5 text-[10px] font-bold text-brown">Not reimbursed</span>
				)}
				{selecting && (
					<span className={`absolute top-2 right-2 flex size-6 items-center justify-center rounded-md border-2 ${selected ? 'border-blue bg-blue text-white' : 'border-white bg-[rgb(28_35_36/70%)] text-transparent'}`}>
						<Icon name="check" size={12} />
					</span>
				)}
				{receipt.duplicateStatus === 'pending' && (
					<span className="absolute right-2 bottom-2 rounded-full bg-brown-soft px-2 py-0.5 text-[10px] font-bold text-brown">Duplicate?</span>
				)}
				{receipt.duplicateStatus === 'confirmed' && (
					<span className="absolute right-2 bottom-2 rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-bold text-white">Duplicate</span>
				)}
				{receipt.source === 'drive' && (
					<span className="absolute bottom-2 left-2 rounded-full bg-[rgb(28_35_36/70%)] px-2 py-0.5 text-[10px] font-bold text-white">Drive</span>
				)}
			</div>
			<div className="p-3">
				<p className="truncate text-[13px] font-bold text-ink">{receipt.filename}</p>
				<p className="mt-0.5 truncate text-[11px] text-muted">
					{receipt.date} · {receipt.amount == null ? <span className="text-brown">Amount not set</span> : formatMoney(receipt.amount)}
				</p>
				<p className="mt-1.5 flex items-center gap-1 truncate text-[11px] font-bold text-blue">
					<Icon name="folder" size={12} />
					{teamName}
				</p>
			</div>
		</button>
	)
}

function GroupTile({ bucket, teamName, onOpen }) {
	const total = bucket.receipts.reduce((sum, receipt) => sum + (receipt.amount ?? 0), 0)
	const notSet = bucket.receipts.filter((receipt) => receipt.amount == null).length
	const isGroup = bucket.receipts.length > 1
	return (
		<button
			type="button"
			onClick={onOpen}
			className="group relative flex flex-col overflow-hidden rounded-[14px] border border-line bg-white text-left shadow-sm transition-[transform,box-shadow,border-color] duration-200 ease-out hover:-translate-y-0.5 hover:shadow-md hover:border-blue"
		>
			<div className="relative aspect-[1.15]">
				<div className="absolute inset-0 translate-x-2 rounded-[14px] border border-line bg-paper" />
				<div className="absolute inset-0 translate-x-1 rounded-[14px] border border-line bg-white" />
				<ReceiptImage className="absolute inset-0 w-full rounded-[14px]" />
				{isGroup && (
					<span className="absolute top-2 right-2 rounded-full bg-blue px-2 py-0.5 text-[10px] font-bold text-white">
						{bucket.receipts.length} receipts
					</span>
				)}
			</div>
			<div className="p-3">
				<p className="flex items-center gap-1 truncate text-[13px] font-bold text-blue">
					<Icon name="folder" size={13} />
					{isGroup ? bucket.receipts[0].groupName ?? 'Group' : bucket.receipts[0].label || 'Single receipt'}
				</p>
				<p className="mt-0.5 truncate text-[11px] text-muted">
					{formatMoney(total)}{notSet > 0 && ` · ${notSet} not set`}
				</p>
				<p className="mt-1.5 truncate text-[11px] text-muted">{teamName(bucket.receipts[0].teamId)}</p>
			</div>
		</button>
	)
}

function ReceiptPreview({ receipts, index, onIndex, onClose, teams, onSaved }) {
	const receipt = index != null ? receipts[index] : null

	if (!receipt) return null

	return (
		<ReceiptPreviewForm
			key={receipt.id}
			receipt={receipt}
			receipts={receipts}
			index={index}
			onIndex={onIndex}
			onClose={onClose}
			teams={teams}
			onSaved={onSaved}
		/>
	)
}

function ReceiptPreviewForm({ receipt, receipts, index, onIndex, onClose, teams, onSaved }) {
	const [form, setForm] = useState({
		date: receipt.date,
		amount: receipt.amount == null ? '' : String(receipt.amount),
		label: receipt.label ?? '',
		notes: receipt.notes ?? '',
	})
	const [busy, setBusy] = useState(false)
	const [scanning, setScanning] = useState(false)
	const [aiNotice, setAiNotice] = useState('')
	const [error, setError] = useState('')
	const [confirmDelete, setConfirmDelete] = useState(false)

	const teamName = teams.find((team) => team.id === receipt.teamId)?.name ?? 'Unknown team'
	const duplicate = receipts.find(
		(other) => other.id !== receipt.id && other.filename === receipt.filename,
	)

	const scan = async () => {
		setScanning(true)
		try {
			const result = await receiptsApi.scanReceipt(receipt.id)
			setForm((prev) => ({
				date: result.date ?? prev.date,
				amount: result.amount != null && prev.amount === '' ? String(result.amount) : prev.amount,
				label: prev.label === '' ? result.label : prev.label,
				notes: prev.notes === '' ? result.notes : prev.notes,
			}))
			setAiNotice(`AI filled ${result.fieldsFilled} field${result.fieldsFilled === 1 ? '' : 's'}. Review, then save.`)
		} catch {
			setError('The scan failed. Try again or type the amount yourself.')
		} finally {
			setScanning(false)
		}
	}

	const save = async (event) => {
		event.preventDefault()
		setBusy(true)
		try {
			await receiptsApi.updateReceipt(receipt.id, {
				date: form.date,
				amount: form.amount === '' ? null : Number(form.amount),
				label: form.label,
				notes: form.notes,
			})
			await onSaved()
			toastSaved()
		} catch {
			setError('Could not save the receipt.')
		} finally {
			setBusy(false)
		}
	}

	const toastSaved = () => {
		// toast context isn't threaded into the preview; onSaved reloads
		// and the parent shows updates. Keep a light local success line.
		setAiNotice('Receipt saved.')
	}

	const reviewDuplicate = async (decision) => {
		await receiptsApi.reviewDuplicate(receipt.id, { otherId: duplicate.id, decision })
		await onSaved()
	}

	return (
		<Modal open onClose={onClose} size="2xl" title={receipt.filename} subtitle={`RECEIPT PREVIEW · ${index + 1} / ${receipts.length}`} busy={busy}>
			<div className="grid gap-6 min-[760px]:grid-cols-[1.3fr_1fr]">
				<div className="relative">
					<ZoomableImage src={`/mock/receipts/${receipt.filename}`} alt={receipt.filename} heightClass="h-[52vh]" />
					{index > 0 && (
						<button
							type="button"
							aria-label="Previous receipt"
							onClick={() => onIndex(index - 1)}
							className="absolute top-1/2 left-3 flex size-9 -translate-y-1/2 items-center justify-center rounded-full bg-white text-ink shadow-md transition-transform duration-200 ease-out hover:-translate-y-[calc(50%+1px)]"
						>
							<Icon name="chevron" size={15} className="rotate-180" />
						</button>
					)}
					{index < receipts.length - 1 && (
						<button
							type="button"
							aria-label="Next receipt"
							onClick={() => onIndex(index + 1)}
							className="absolute top-1/2 right-3 flex size-9 -translate-y-1/2 items-center justify-center rounded-full bg-white text-ink shadow-md"
						>
							<Icon name="chevron" size={15} />
						</button>
					)}
				</div>

				<div className="grid content-start gap-4">
					<div className="flex items-center justify-between gap-3 text-xs text-muted">
						<span>{receipt.date}</span>
						<span className="truncate">{receipt.filename}</span>
						<span className="font-bold text-ink">{teamName}</span>
					</div>

					<div className={`flex items-center justify-between gap-3 rounded-lg px-3.5 py-2.5 ${receipt.reimbursed ? 'bg-green-soft text-green' : 'bg-paper text-muted'}`}>
						<span className="text-xs font-bold">{receipt.reimbursed ? 'Reimbursed' : 'Not reimbursed'}</span>
						{receipt.reimbursed && <span className="text-[11px]">Amount is locked while a reimbursement record references it.</span>}
					</div>

					{receipt.groupId && (
						<div className="rounded-lg bg-blue-soft px-3.5 py-2.5 text-xs font-bold text-blue">
							This receipt belongs to a group.
						</div>
					)}

					{duplicate && receipt.duplicateStatus === 'pending' && (
						<div className="rounded-lg border border-line bg-brown-soft p-4">
							<p className="text-[13px] font-bold text-brown">Possible duplicate of {duplicate.filename}</p>
							<div className="mt-3 flex gap-2">
								<button type="button" className={button.secondary} onClick={() => reviewDuplicate('dismissed')}>Not a duplicate</button>
								<button type="button" className={button.warning} onClick={() => reviewDuplicate('confirmed')}>It is a duplicate</button>
							</div>
						</div>
					)}

					<form onSubmit={save} className="grid gap-4">
						<p className="text-[10px] font-bold tracking-[0.06em] uppercase text-muted">Edit details</p>
						<button type="button" className={button.secondary} onClick={scan} disabled={scanning || receipt.reimbursed}>
							{scanning ? <Icon name="spinner" size={15} className="animate-spin" /> : <Icon name="spark" size={15} />}
							{scanning ? 'Scanning…' : 'Scan with AI'}
						</button>
						<label className="grid gap-1.75 text-xs font-bold text-ink">
							Date
							<input type="date" value={form.date} onChange={(event) => setForm((prev) => ({ ...prev, date: event.target.value }))} className={input} />
						</label>
						<label className="grid gap-1.75 text-xs font-bold text-ink">
							Amount
							<div className="relative">
								<span className="absolute top-1/2 left-3 -translate-y-1/2 text-[13px] font-bold text-muted">RM</span>
								<input
									type="number"
									step="0.01"
									min="0"
									value={form.amount}
									onChange={(event) => setForm((prev) => ({ ...prev, amount: event.target.value }))}
									className={`${input} pl-9`}
									disabled={receipt.reimbursed}
								/>
							</div>
						</label>
						<label className="grid gap-1.75 text-xs font-bold text-ink">
							Label
							<input value={form.label} onChange={(event) => setForm((prev) => ({ ...prev, label: event.target.value }))} className={input} />
						</label>
						<label className="grid gap-1.75 text-xs font-bold text-ink">
							Notes
							<textarea value={form.notes} onChange={(event) => setForm((prev) => ({ ...prev, notes: event.target.value }))} className="min-h-24 rounded-lg border border-line bg-white px-3 py-2 text-[13px] font-normal text-ink outline-none transition-[border-color,box-shadow] focus:border-blue focus:shadow-[0_0_0_3px_var(--color-blue-ring)]" />
						</label>

						{aiNotice && <p className="text-xs text-brown">{aiNotice}</p>}
						{error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}

						<div className="flex flex-wrap items-center justify-end gap-3">
							{receipt.source === 'upload' && (
								<button type="button" className={button.dangerSoft} onClick={() => setConfirmDelete(true)}>Delete receipt</button>
							)}
							<button type="submit" className={button.primary} disabled={busy}>
								{busy && <Icon name="spinner" size={16} className="animate-spin" />}
								{busy ? 'Saving…' : 'Save details'}
							</button>
						</div>
					</form>
				</div>
			</div>

			<ConfirmModal
				open={confirmDelete}
				onClose={() => setConfirmDelete(false)}
				onConfirm={async () => {
					await receiptsApi.deleteReceipts([receipt.id])
					await onSaved()
					setConfirmDelete(false)
					onClose()
				}}
				title="Delete receipt"
				confirmLabel="Delete permanently"
				confirmVariant="danger"
			>
				<p className="text-[13px] leading-[1.55] text-muted">
					“{receipt.filename}” and its scan history are removed. This cannot be undone.
				</p>
			</ConfirmModal>
		</Modal>
	)
}

function AddReceiptModal({ orgId, teams, defaultTeamId, onClose, onAdded }) {
	const [file, setFile] = useState(null)
	const [form, setForm] = useState({ name: '', amount: '', description: '', teamId: defaultTeamId })
	const [error, setError] = useState('')
	const [busy, setBusy] = useState(false)
	const [scanning, setScanning] = useState(false)
	const [duplicateWarning, setDuplicateWarning] = useState(false)

	const onFile = (event) => {
		const picked = event.target.files?.[0] ?? null
		setFile(picked)
		setForm((prev) => ({ ...prev, name: picked ? picked.name : prev.name }))
		setDuplicateWarning(false)
	}

	const scan = async () => {
		if (!file) return
		setScanning(true)
		try {
			const result = await receiptsApi.scanReceipt('preview')
			setForm((prev) => ({
				...prev,
				amount: prev.amount === '' ? String(result.amount ?? '') : prev.amount,
				description: prev.description === '' ? (result.label ?? '') : prev.description,
			}))
		} finally {
			setScanning(false)
		}
	}

	const submit = async (event) => {
		event.preventDefault()
		if (!file) {
			setError('Choose a file first.')
			return
		}
		if (!form.teamId) {
			setError('Pick a team for the receipt.')
			return
		}
		setBusy(true)
		try {
			await receiptsApi.addReceipt(orgId, {
				filename: file.name,
				date: new Date().toISOString().slice(0, 10),
				amount: form.amount === '' ? null : Number(form.amount),
				label: form.description,
				notes: '',
				teamId: form.teamId,
			})
			onAdded()
		} catch (err) {
			const detail = err.response?.data?.detail ?? 'Could not upload the receipt.'
			if (detail.includes('already exists')) setDuplicateWarning(true)
			setError(detail)
		} finally {
			setBusy(false)
		}
	}

	return (
		<Modal open onClose={onClose} title="Add receipt" subtitle="Upload an image or PDF, optionally let AI read it, then save." size="lg" busy={busy}>
			<div className="grid gap-6 min-[720px]:grid-cols-2">
				<div className="grid content-start gap-4">
					<input
						type="file"
						accept="image/png,image/jpeg,image/webp,image/gif,application/pdf"
						onChange={onFile}
						className="w-full text-xs file:inline-flex file:cursor-pointer file:rounded-[7px] file:border-0 file:bg-blue-soft file:px-3 file:py-2 file:text-[13px] file:font-bold file:text-blue"
						aria-label="Choose a receipt file"
					/>
					<button type="button" className={button.secondary} onClick={scan} disabled={!file || scanning || duplicateWarning}>
						{scanning ? <Icon name="spinner" size={15} className="animate-spin" /> : <Icon name="spark" size={15} />}
						{scanning ? 'Scanning…' : 'Scan with AI'}
					</button>
					{file ? (
						<ZoomableImage src={URL.createObjectURL(file)} alt={file.name} heightClass="h-[38vh]" />
					) : (
						<div className="flex h-[38vh] flex-col items-center justify-center rounded-[14px] border border-dashed border-line text-center">
							<Icon name="receipt" size={32} className="text-muted opacity-40" />
							<p className="mt-3 text-xs text-muted">Choose a file to preview it here.</p>
						</div>
					)}
					{duplicateWarning && (
						<div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-700" role="alert">
							<Icon name="insight" size={14} />
							A receipt with this filename already exists.
						</div>
					)}
				</div>

				<form onSubmit={submit} noValidate className="grid content-start gap-4">
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Name
						<input value={form.name} onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))} className={input} />
					</label>
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Team
						<select value={form.teamId} onChange={(event) => setForm((prev) => ({ ...prev, teamId: event.target.value }))} className={input}>
							<option value="">Pick a team…</option>
							{teams.map((team) => (
								<option key={team.id} value={team.id}>{team.name}</option>
							))}
						</select>
					</label>
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Amount
						<div className="relative">
							<span className="absolute top-1/2 left-3 -translate-y-1/2 text-[13px] font-bold text-muted">RM</span>
							<input type="number" min="0" step="0.01" value={form.amount} onChange={(event) => setForm((prev) => ({ ...prev, amount: event.target.value }))} className={`${input} pl-9`} placeholder="Leave empty if the AI should decide" />
						</div>
					</label>
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Description
						<textarea value={form.description} onChange={(event) => setForm((prev) => ({ ...prev, description: event.target.value }))} className="min-h-24 rounded-lg border border-line bg-white px-3 py-2 text-[13px] font-normal text-ink outline-none transition-[border-color,box-shadow] focus:border-blue focus:shadow-[0_0_0_3px var(--color-blue-ring)]" />
					</label>
					{error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}
					<div className="flex justify-end gap-3">
						<button type="button" className={button.outline} onClick={onClose} disabled={busy}>Cancel</button>
						<button type="submit" className={button.primary} disabled={busy || duplicateWarning}>
							{busy && <Icon name="spinner" size={16} className="animate-spin" />}
							{busy ? 'Adding…' : 'Add receipt'}
						</button>
					</div>
				</form>
			</div>
		</Modal>
	)
}

function SetAmountsModal({ receipts, onClose, onSaved, onFillAll }) {
	const [index, setIndex] = useState(0)
	const [amount, setAmount] = useState('')
	const [busy, setBusy] = useState(false)
	const [aiRunning, setAiRunning] = useState(false)
	const [aiConfirm, setAiConfirm] = useState(false)

	const receipt = receipts[index]
	const remaining = receipts.length - index

	const saveNext = async () => {
		setBusy(true)
		try {
			if (amount !== '' && receipt) {
				await receiptsApi.updateReceipt(receipt.id, { amount: Number(amount) })
				await onSaved()
			}
			if (index + 1 < receipts.length) {
				setIndex(index + 1)
				setAmount('')
			} else {
				onClose()
			}
		} finally {
			setBusy(false)
		}
	}

	return (
		<Modal open onClose={onClose} title="Set missing amounts" subtitle={`${remaining} remaining · one receipt at a time`} size="2xl">
			{!receipt ? (
				<p className="py-8 text-center text-xs text-muted">Every receipt has an amount. Nothing to do.</p>
			) : (
				<div className="grid gap-6 min-[760px]:grid-cols-[1.3fr_1fr]">
					<ZoomableImage src={`/mock/receipts/${receipt.filename}`} alt={receipt.filename} heightClass="h-[52vh]" />
					<div className="grid content-start gap-4">
						<p className="text-[13px] font-bold text-ink">{receipt.filename}</p>
						<p className="text-xs text-muted">{receipt.date} · {receipt.label || 'No label'}</p>
						<label className="grid gap-1.75 text-xs font-bold text-ink">
							Amount
							<div className="relative">
								<span className="absolute top-1/2 left-3 -translate-y-1/2 text-[13px] font-bold text-muted">RM</span>
								<input type="number" min="0" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} className={`${input} pl-9`} autoFocus />
							</div>
						</label>
						{aiRunning ? (
							<button type="button" className={button.dangerSoft} onClick={() => { setAiRunning(false) }}>
								<Icon name="close" size={15} />
								Cancel AI run
							</button>
						) : (
							<button type="button" className={button.warning} onClick={() => setAiConfirm(true)}>
								<Icon name="spark" size={15} />
								Fill all with AI
							</button>
						)}
						<div className="flex items-center justify-end gap-3">
							<button type="button" className={button.quiet} onClick={() => (index + 1 < receipts.length ? (setIndex(index + 1), setAmount('')) : onClose())}>
								Skip
							</button>
							<button type="button" className={button.primary} onClick={saveNext} disabled={busy}>
								{busy && <Icon name="spinner" size={16} className="animate-spin" />}
								Save & next
							</button>
						</div>
					</div>
				</div>
			)}

			<ConfirmModal
				open={aiConfirm}
				onClose={() => setAiConfirm(false)}
				onConfirm={async () => {
					setAiConfirm(false)
					setAiRunning(true)
					await onFillAll()
					setAiRunning(false)
					onClose()
				}}
				title="Fill all missing amounts with AI"
				confirmLabel="Start AI run"
				confirmVariant="danger"
			>
				<div className="rounded-lg border border-red-200 bg-red-50 p-4">
					<p className="text-[13px] font-bold text-red-900">AI is not 100% accurate.</p>
					<p className="mt-1 text-xs leading-[1.55] text-red-900">
						It will read every receipt without an amount and save its best guess. You can still edit each one afterwards, but check them before reimbursing anyone.
					</p>
				</div>
			</ConfirmModal>
		</Modal>
	)
}

function GroupNameModal({ selectedCount, onClose, onConfirm }) {
	const [name, setName] = useState('')

	return (
		<Modal
			open
			onClose={onClose}
			title="Group receipts"
			subtitle={selectedCount > 0 ? `${selectedCount} receipts will share a label and budget line.` : 'Give the group a name.'}
			size="sm"
			footer={
				<>
					<button type="button" className={button.outline} onClick={onClose}>Cancel</button>
					<button
						type="button"
						className={button.primary}
						disabled={!name.trim()}
						onClick={() => onConfirm(name.trim())}
					>
						Create group
					</button>
				</>
			}
		>
			<form
				onSubmit={(event) => {
					event.preventDefault()
					if (name.trim()) onConfirm(name.trim())
				}}
			>
				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Group name
					<input value={name} onChange={(event) => setName(event.target.value)} className={input} placeholder="e.g. Ad campaign — October" autoFocus />
				</label>
			</form>
		</Modal>
	)
}
