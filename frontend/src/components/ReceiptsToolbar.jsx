import Icon from './Icon.jsx'
import ExplainButton from './ExplainButton.jsx'
import { button } from './button.js'
import { toolbarControl } from './ui.jsx'

const selectCls = `${toolbarControl} w-full`

function Select({ label, value, onChange, children }) {
	return (
		<label className="grid gap-1.5 text-[11px] font-bold text-ink">
			{label}
			<select value={value} onChange={(event) => onChange(event.target.value)} className={selectCls}>
				{children}
			</select>
		</label>
	)
}

function SegmentButton({ active, children, ...props }) {
	return (
		<button
			type="button"
			aria-pressed={active}
			className={`min-h-8 rounded-md px-2.5 text-xs font-bold transition-colors duration-200 ease-out ${
				active ? 'bg-blue text-white' : 'text-muted hover:bg-blue-soft hover:text-blue'
			}`}
			{...props}
		>
			{children}
		</button>
	)
}

// Receipts toolbar (doc 06 §4.3). Unavailable actions are disabled,
// not removed, so buttons never shift while state changes.

export default function ReceiptsToolbar({
	count,
	filters,
	onFilter,
	onClear,
	duplicateCounts,
	groupOptions,
	groupView,
	onGroupView,
	selectableCount,
	allSelected,
	onSelectAll,
	readOnly = false,
	selecting,
	selectMode,
	selectedCount,
	deleting,
	refreshing,
	syncing,
	canSync,
	syncRequirements,
	unsetCount,
	localCount,
	onRefresh,
	onSync,
	onFillMissing,
	onSelect,
	onGroupSelect,
	onDelete,
	onGroup,
	onCancelSelect,
	onAdd,
	showFilters,
	onToggleFilters,
}) {
	const duplicatesActive =
		filters.duplicates !== 'all' || filters.search !== '' || filters.group !== 'all' || filters.reimbursed !== 'all'

	return (
		<div className="flex flex-col gap-0">
			<div className="flex flex-wrap items-center gap-3">
				<div className="flex items-center gap-2.5">
					<p className="text-[13px] font-bold text-ink">Team receipts</p>
					<span className="rounded-[20px] bg-blue-soft px-2.25 py-1.5 text-[11px] font-bold text-blue">
						{count} receipt{count === 1 ? '' : 's'}
					</span>
					<div className="inline-flex gap-1 rounded-lg border border-line bg-white p-1">
						<SegmentButton
							active={groupView}
							disabled={selecting}
							onClick={() => onGroupView(true)}
							title={selecting ? 'Exit selection to switch views' : 'Show receipts grouped'}
						>
							Grouped
						</SegmentButton>
						<SegmentButton
							active={!groupView}
							disabled={selecting}
							onClick={() => onGroupView(false)}
							title={selecting ? 'Exit selection to switch views' : 'Show one tile per receipt'}
						>
							One by one
						</SegmentButton>
					</div>
					<button type="button" className="text-xs font-bold text-blue" onClick={onToggleFilters}>
						{showFilters ? 'Hide filters' : 'Show filters'}
					</button>
				</div>

				<div className="ml-auto flex flex-wrap items-center gap-2">
					{!selecting ? (
						<>
							<button
								type="button"
								className={button.outline}
								onClick={onRefresh}
								disabled={refreshing}
								title="Re-read the stored receipts"
							>
								{refreshing ? <Icon name="spinner" size={15} className="animate-spin" /> : <Icon name="sync" size={15} />}
								{refreshing ? 'Refreshing…' : 'Refresh'}
							</button>
							{!readOnly && (
								<ExplainButton
									className={button.secondary}
									onClick={onSync}
									disabled={syncing || !canSync}
									title={
										canSync
											? "Pull new receipts from the team's Drive folder"
											: 'Google Drive is not connected, or this team has no folder ID set in Team Management'
									}
									why={
										syncing
											? 'A sync is already running for this team.'
											: 'Google Drive sync is not available for this team right now.'
									}
									what="Connect Google Drive in Settings and set this team's Drive folder ID in Team Management, then try again."
									requirements={syncRequirements}
								>
									<Icon name="sync" size={15} />
									{syncing ? 'Syncing…' : 'Sync Google Drive'}
								</ExplainButton>
							)}
							{!readOnly && (
								<ExplainButton
									className={button.warning}
									onClick={onFillMissing}
									disabled={unsetCount === 0}
									why={unsetCount === 0 ? 'Every receipt already has an amount set.' : undefined}
									what={unsetCount === 0 ? 'Nothing to fill — new receipts without amounts will make this available.' : 'Fill the missing amounts one by one with AI assistance.'}
								>
									Set missing amounts ({unsetCount})
								</ExplainButton>
							)}
							{!readOnly && (
								<ExplainButton
									className={button.outline}
									onClick={onGroup}
									disabled={count === 0 || selecting}
									why={count === 0 ? 'There are no receipts in this team to group.' : undefined}
									what={count === 0 ? 'Sync Google Drive or add a receipt first, then group them.' : undefined}
								>
									Group receipts
								</ExplainButton>
							)}
							{!readOnly && (
								<ExplainButton
									className={button.dangerSoft}
									onClick={onSelect}
									disabled={localCount === 0}
									why={localCount === 0 ? 'Only receipts uploaded by hand can be deleted here; Drive-synced ones are removed by sync.' : undefined}
									what={localCount === 0 ? 'Upload a receipt with Add receipt, or delete Drive receipts by syncing.' : 'Select local uploads to delete.'}
								>
									Select for deletion
								</ExplainButton>
							)}
							{!readOnly && (
								<button type="button" className={button.primary} onClick={onAdd}>
									<Icon name="plus" size={15} />
									Add receipt
								</button>
							)}
						</>
					) : (
						<>
							<button type="button" className={button.quiet} onClick={onSelectAll}>
								{allSelected ? `Clear selection` : `Select all (${selectableCount})`}
							</button>
							{selectMode === 'delete' ? (
								<button
									type="button"
									className={button.danger}
									disabled={selectedCount === 0 || deleting}
									onClick={onDelete}
								>
									{deleting && <Icon name="spinner" size={15} className="animate-spin" />}
									Delete ({selectedCount})
								</button>
							) : (
								<button
									type="button"
									className={button.primary}
									disabled={selectedCount === 0}
									onClick={onGroupSelect}
								>
									Group ({selectedCount})
								</button>
							)}
							<button type="button" className={button.outline} onClick={onCancelSelect}>
								Cancel
							</button>
						</>
					)}
				</div>
			</div>

			{showFilters && (
				<div className="mt-4 grid grid-cols-[1.5fr_repeat(5,minmax(0,1fr))auto] gap-3 border-t border-line pt-4 max-[900px]:grid-cols-2">
					<div className="relative">
						<input
							type="search"
							value={filters.search}
							onChange={(event) => onFilter('search', event.target.value)}
							placeholder="Search receipts…"
							aria-label="Search receipts"
							className={`${toolbarControl} w-full pr-8`}
						/>
						{filters.search && (
							<button
								type="button"
								aria-label="Clear search"
								onClick={() => onFilter('search', '')}
								className="absolute top-1/2 right-2 -translate-y-1/2 text-muted hover:text-ink"
							>
								<Icon name="close" size={13} />
							</button>
						)}
					</div>
					<Select label="Group" value={filters.group} onChange={(value) => onFilter('group', value)}>
						<option value="all">All receipts</option>
						<option value="none">No group</option>
						{groupOptions.map((g) => (
							<option key={g.key} value={g.key}>
								{g.name}
							</option>
						))}
					</Select>
					<Select label="Source" value={filters.source} onChange={(value) => onFilter('source', value)}>
						<option value="all">All sources</option>
						<option value="google">Google Drive</option>
						<option value="manual">Local upload</option>
					</Select>
					<Select label="Reimbursement" value={filters.reimbursed} onChange={(value) => onFilter('reimbursed', value)}>
						<option value="all">Any status</option>
						<option value="unreimbursed">Not reimbursed</option>
						<option value="reimbursed">Reimbursed</option>
					</Select>
					<Select label="Duplicates" value={filters.duplicates} onChange={(value) => onFilter('duplicates', value)}>
						<option value="all">All</option>
						<option value="pending">Needs review ({duplicateCounts.pending})</option>
						<option value="confirmed">Confirmed ({duplicateCounts.confirmed})</option>
						<option value="dismissed">Not duplicate ({duplicateCounts.dismissed})</option>
					</Select>
					<Select label="Sort by" value={filters.order} onChange={(value) => onFilter('order', value)}>
						<optgroup label="Date">
							<option value="desc">Newest first</option>
							<option value="asc">Oldest first</option>
						</optgroup>
						<optgroup label="Amount">
							<option value="amount-desc">Highest amount</option>
							<option value="amount-asc">Lowest amount</option>
						</optgroup>
					</Select>
					<button type="button" className={`${button.outline} h-9 min-h-9 px-2.5 text-[12px]`} onClick={onClear} disabled={!duplicatesActive}>
						Clear filters
					</button>
				</div>
			)}

			{duplicateCounts.pending > 0 && filters.duplicates !== 'pending' && (
				<div className="mt-4 flex items-center justify-between gap-4 rounded-lg border border-line bg-brown-soft px-4 py-3">
					<p className="text-[13px] font-bold text-brown">
						{duplicateCounts.pending} receipt{duplicateCounts.pending === 1 ? '' : 's'} need duplicate review.
					</p>
					<button
						type="button"
						className="text-xs font-bold text-brown-dark underline underline-offset-2"
						onClick={() => onFilter('duplicates', 'pending')}
					>
						Review them
					</button>
				</div>
			)}
		</div>
	)
}
