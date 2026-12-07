import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PageHeader, Panel, EmptyState, toolbarControl } from '../components/ui.jsx'
import { button } from '../components/button.js'
import Modal, { ConfirmModal } from '../components/Modal.jsx'
import Icon from '../components/Icon.jsx'
import ReceiptsToolbar from '../components/ReceiptsToolbar.jsx'
import ReceiptEditor from '../components/ReceiptEditor.jsx'
import AddReceiptModal from '../components/AddReceiptModal.jsx'
import SetAmountsModal from '../components/SetAmountsModal.jsx'
import GroupNameModal from '../components/GroupNameModal.jsx'
import GroupNotice from '../components/GroupNotice.jsx'
import DuplicateReview from '../components/DuplicateReview.jsx'
import SyncStatusPill from '../components/SyncStatusPill.jsx'
import { OrganizationRequiredEmptyState } from '../components/OrganizationContext.jsx'
import useSelectedOrganization from '../hooks/useSelectedOrganization.js'
import { useGoogleIntegration } from '../hooks/useGoogleIntegration.js'
import { useToast } from '../context/ToastContext.jsx'
import { useSyncStatus } from '../context/syncStatus.js'
import { useBulkScan } from '../context/BulkScanContext.jsx'
import {
	receiptsAPI,
	fetchReceipts,
	toReceipt,
	isExcluded,
	isUnset,
	needsDuplicateReview,
	receiptAmountText,
	compareReceipts,
	groupKey,
	groupReceipts,
	memberCollator,
} from '../api/receipts.js'
import * as teamsApi from '../api/teams.js'
import { formatMoney } from '../utils/format.js'

const FILTER_KEYS = {
	source: 'receipts:source',
	dateOrder: 'receipts:dateOrder',
	reimbursed: 'receipts:reimbursed',
	groupView: 'receipts:groupView',
	team: 'receipts:team',
	showFilters: 'receipts:showFilters',
}

const stored = (key, fallback) => {
	const value = localStorage.getItem(FILTER_KEYS[key])
	return value === null ? fallback : value
}

const replaceIn = (list, receipt) => list.map((r) => (r.id === receipt.id ? receipt : r))

// "Receipts management" page (doc 06 §4.2): team-scoped grid, filters,
// sync, AI scan, duplicates and groups.

export default function Folders({ goTo }) {
	const selected = useSelectedOrganization()
	const toast = useToast()
	const { status: syncStatus, teamId: syncTeamId, completedAt, startSync } = useSyncStatus()
	const bulk = useBulkScan()
	const drive = useGoogleIntegration()

	const [teams, setTeams] = useState([])
	// Holds the selected team's ID (persisted), not an index — the
	// selection survives leaving and re-entering the page.
	const [teamId, setTeamId] = useState(() => stored('team', ''))
	const [receipts, setReceipts] = useState(null)
	const [refreshing, setRefreshing] = useState(false)

	const [filters, setFilters] = useState({
		source: stored('source', 'all'),
		dateOrder: stored('dateOrder', 'desc'),
		reimbursed: stored('reimbursed', 'all'),
		search: '',
		duplicates: 'all',
		group: 'all',
	})
	const [groupView, setGroupView] = useState(() => stored('groupView', 'grouped') === 'grouped')
	const [showFilters, setShowFilters] = useState(() => stored('showFilters', 'true') === 'true')

	const [preview, setPreview] = useState(null) // index into previewList
	const [previewGroup, setPreviewGroup] = useState(null) // open group's key
	const [renameGroup, setRenameGroup] = useState(null) // { ids, name } while renaming
	const [groupBusy, setGroupBusy] = useState(false)
	const [previewList, setPreviewList] = useState([])
	const currentPreviewReceipt = preview != null ? previewList[preview] : null
	const [addOpen, setAddOpen] = useState(false)
	const [amountsOpen, setAmountsOpen] = useState(false)
	const [selecting, setSelecting] = useState(false)
	const [selectMode, setSelectMode] = useState('delete') // 'delete' | 'group'
	const [selectedIds, setSelectedIds] = useState(new Set())
	const [groupDialog, setGroupDialog] = useState(false)
	const [deleteTargets, setDeleteTargets] = useState(null)
	const [deleting, setDeleting] = useState(false)

	const teamIndex = teams.findIndex((t) => t.id === teamId)
	const team = teamIndex >= 0 ? teams[teamIndex] : (teams[0] ?? null)

	// --- loading ---------------------------------------------------------

	const loadTeams = useCallback(async () => {
		if (!selected) return
		const list = await teamsApi.getTeams(selected.id).catch(() => [])
		setTeams(list)
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [selected?.id])

	const loadReceipts = useCallback(
		async (teamId, refresh = false) => {
			if (!teamId) {
				setReceipts([])
				return
			}
			try {
				const list = await fetchReceipts(teamId, refresh)
				setReceipts(list)
			} catch {
				setReceipts([])
			}
		},
		[],
	)

	useEffect(() => {
		// eslint-disable-next-line react-hooks/set-state-in-effect
		loadTeams()
	}, [loadTeams])

	// Restore the stored team when the team list lands (if still
	// present); otherwise fall back to the first team. Skipped while
	// the list is still empty so the stored id isn't wiped before the
	// fetch completes.
	useEffect(() => {
		if (teams.length === 0) return
		/* eslint-disable react-hooks/set-state-in-effect */
		setTeamId((prev) => {
			if (prev !== '' && teams.some((t) => t.id === prev)) return prev
			return teams[0].id
		})
		/* eslint-enable react-hooks/set-state-in-effect */
	}, [teams])

	// On team change: fetch receipts, reset selection/modals/preview.
	useEffect(() => {
		/* eslint-disable react-hooks/set-state-in-effect */
		setPreview(null)
		setPreviewGroup(null)
		setSelecting(false)
		setSelectedIds(new Set())
		setGroupDialog(false)
		setAmountsOpen(false)
		/* eslint-enable react-hooks/set-state-in-effect */
		loadReceipts(team?.id)
	}, [team?.id, loadReceipts])

	// Persist filters.
	useEffect(() => {
		localStorage.setItem(FILTER_KEYS.groupView, groupView ? 'grouped' : 'flat')
		localStorage.setItem(FILTER_KEYS.showFilters, String(showFilters))
		if (team?.id) localStorage.setItem(FILTER_KEYS.team, team.id)
		localStorage.setItem(FILTER_KEYS.source, filters.source)
		localStorage.setItem(FILTER_KEYS.reimbursed, filters.reimbursed)
		localStorage.setItem(FILTER_KEYS.dateOrder, filters.dateOrder)
	}, [groupView, showFilters, team?.id, filters.source, filters.reimbursed, filters.dateOrder])

	// Refetch when a sync for the viewed team completes (or fails — a
	// sync may have partially upserted). Keyed ONLY on completedAt so
	// the pill resetting status to idle right after done cannot cancel
	// the refetch.
	const handledSyncRef = useRef(completedAt)
	useEffect(() => {
		if (handledSyncRef.current === completedAt) return
		handledSyncRef.current = completedAt
		if (syncTeamId && team && syncTeamId === team.id) {
			// eslint-disable-next-line react-hooks/set-state-in-effect
			loadReceipts(team.id)
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [completedAt, syncTeamId, team?.id, loadReceipts])

	// Bulk AI run: live-replace updated receipts, one refetch at the end.
	const handledBulkRef = useRef(bulk.completed)
	useEffect(() => {
		if (handledBulkRef.current === bulk.completed) return
		handledBulkRef.current = bulk.completed
		if (team?.id) {
			// eslint-disable-next-line react-hooks/set-state-in-effect
			loadReceipts(team.id)
		}
	}, [bulk.completed, team?.id, loadReceipts])

	const applyBulkUpdate = useCallback((update) => {
		setReceipts((prev) => (prev ? replaceIn(prev, update.receipt) : prev))
	}, [])

	useEffect(() => {
		// eslint-disable-next-line react-hooks/set-state-in-effect
		if (bulk.lastUpdate) applyBulkUpdate(bulk.lastUpdate)
	}, [bulk.lastUpdate, applyBulkUpdate])

	// --- derived ---------------------------------------------------------

	const allReceipts = useMemo(() => receipts ?? [], [receipts])

	const filtered = useMemo(() => {
		let list = allReceipts
		if (filters.source !== 'all') list = list.filter((r) => r.source === filters.source)
		if (filters.reimbursed !== 'all') {
			list = list.filter((r) => (filters.reimbursed === 'reimbursed' ? r.reimbursed : !r.reimbursed))
		}
		if (filters.duplicates !== 'all') {
			list = list.filter((r) => (r.duplicate?.status ?? 'none') === filters.duplicates)
		}
		if (filters.group === 'none') list = list.filter((r) => !groupKey(r))
		else if (filters.group !== 'all') {
			const chosen = filters.group
			list = list.filter((r) => groupKey(r) === chosen)
		}
		if (filters.search) {
			const query = filters.search.toLowerCase()
			list = list.filter(
				(r) =>
					r.filename.toLowerCase().includes(query) ||
					(r.label ?? '').toLowerCase().includes(query),
			)
		}
		return list.slice().sort(compareReceipts(filters.dateOrder))
	}, [allReceipts, filters])

	const groupOptions = useMemo(() => {
		const names = new Map()
		for (const r of allReceipts) {
			if (r.groupName) names.set(r.groupName, { key: groupKey(r), name: r.groupName })
		}
		return [...names.values()].sort((a, b) => memberCollator.compare(a.name, b.name))
	}, [allReceipts])

	// A stored group filter whose group no longer exists falls back to
	// 'all' (doc 07 §4.2).
	useEffect(() => {
		/* eslint-disable react-hooks/set-state-in-effect */
		if (
			filters.group !== 'all' &&
			filters.group !== 'none' &&
			!groupOptions.some((g) => g.key === filters.group)
		) {
			setFilters((prev) => ({ ...prev, group: 'all' }))
		}
		/* eslint-enable react-hooks/set-state-in-effect */
	}, [filters.group, groupOptions])

	// Members of the currently previewed receipt's group (whole team).
	const previewGroupMembers = useMemo(() => {
		if (!previewGroup || !currentPreviewReceipt?.groupName) return []
		return allReceipts.filter((r) => groupKey(r) === previewGroup)
	}, [previewGroup, currentPreviewReceipt, allReceipts])

	const duplicateCounts = useMemo(() => {
		const counts = { pending: 0, confirmed: 0, dismissed: 0 }
		for (const r of allReceipts) {
			const s = r.duplicate?.status
			if (s && s in counts) counts[s] += 1
		}
		return counts
	}, [allReceipts])

	// Budget summary (doc 06 §4.2 step 3): used excludes confirmed
	// duplicates; remaining is unclamped.
	const used = allReceipts
		.filter((r) => !isExcluded(r))
		.reduce((sum, r) => sum + (r.amount ?? 0), 0)
	const budget = team?.budget ?? 0
	const remaining = budget - used
	const hasBudget = budget > 0
	const budgetAlert = hasBudget && (remaining / budget) * 100 < 10

	const unsetCount = allReceipts.filter(isUnset).length
	const localCount = allReceipts.filter((r) => r.source === 'manual').length

	const selectableIds = useMemo(() => {
		if (!selecting) return []
		if (selectMode === 'delete') return filtered.filter((r) => r.source === 'manual').map((r) => r.id)
		return filtered.map((r) => r.id)
	}, [selecting, selectMode, filtered])

	const showDriveBanner =
		!drive.loading &&
		!drive.connected &&
		allReceipts.some((r) => r.source === 'google') &&
		drive.accountEmail !== null || (!drive.loading && !drive.connected && allReceipts.some((r) => r.source === 'google'))

	// --- handlers --------------------------------------------------------

	const onFilter = (key, value) => setFilters((prev) => ({ ...prev, [key]: value }))

	const clearFilters = () =>
		setFilters((prev) => ({ ...prev, search: '', group: 'all', source: 'all', reimbursed: 'all', duplicates: 'all' }))

	const handleRefresh = async () => {
		if (!team) return
		setRefreshing(true)
		try {
			await loadReceipts(team.id, true)
			toast.show('Receipts refreshed.')
		} catch {
			toast.showError('Refresh failed.')
		} finally {
			setRefreshing(false)
		}
	}

	const handleSync = () => {
		if (!team) return
		startSync(team.id)
	}

	const handleSaveReceipt = async (fileId, patch) => {
		const updated = await receiptsAPI.updateReceipt(team.id, fileId, patch, {
			ownerId: selected?.ownerId,
		})
		const mapped = toReceipt(updated)
		setReceipts((prev) => replaceIn(prev, mapped))
		setPreviewList((prev) => replaceIn(prev, mapped))
		toast.show('Receipt details saved.')
	}

	const handleScanReceipt = () =>
		receiptsAPI.scan(team.id, currentPreviewReceipt?.id, {
			ownerId: selected?.ownerId,
		})

	const handleReviewDuplicate = async (status) => {
		const updated = await receiptsAPI.reviewDuplicate(team.id, currentPreviewReceipt.id, status)
		const mapped = toReceipt(updated)
		setReceipts((prev) => replaceIn(prev, mapped))
		setPreviewList((prev) => replaceIn(prev, mapped))
		toast.show(
			status === 'confirmed'
				? 'Marked as a duplicate. It no longer counts in totals.'
				: status === 'dismissed'
					? 'Marked as not a duplicate.'
					: 'Decision cleared.',
		)
	}

	const handleUploadReceipt = async (formData, { silent = false } = {}) => {
		const created = await receiptsAPI.upload(team.id, formData)
		const mapped = toReceipt(created)
		setReceipts((prev) => [mapped, ...(prev ?? [])])
		if (!silent) toast.show('Receipt uploaded.')
	}

	const openDeleteConfirm = () => {
		const targets = allReceipts.filter((r) => selectedIds.has(r.id))
		setDeleteTargets(targets)
	}

	const handleDelete = async () => {
		const targets = deleteTargets ?? []
		const targetIds = new Set(targets.map((r) => r.id))
		setDeleting(true)
		try {
			await receiptsAPI.remove(
				team.id,
				targets.map((r) => r.id),
				targets.some((r) => r.reimbursement),
			)
			// Filter by the confirmed targets (works for both the select
			// flow and a single delete from the preview modal).
			setReceipts((prev) => prev.filter((r) => !targetIds.has(r.id)))
			setPreviewList((prev) => prev.filter((r) => !targetIds.has(r.id)))
			setDeleteTargets(null)
			exitSelection()
			setPreview(null)
			toast.show(`Deleted ${targets.length} receipt${targets.length === 1 ? '' : 's'}.`)
		} catch (err) {
			const detail = err?.response?.data?.detail
			if (err?.response?.status === 409) {
				toast.showError(typeof detail === 'string' ? detail : 'Linked to reimbursement records. Confirm to delete anyway.')
				setDeleteTargets(null)
				await loadReceipts(team.id)
				exitSelection()
			} else {
				toast.showError(typeof detail === 'string' ? detail : 'Could not delete the receipts.')
			}
		} finally {
			setDeleting(false)
		}
	}

	const exitSelection = () => {
		setSelecting(false)
		setSelectMode('delete')
		setSelectedIds(new Set())
	}

	const toggleSelect = (id) => {
		setSelectedIds((prev) => {
			const next = new Set(prev)
			if (next.has(id)) next.delete(id)
			else next.add(id)
			return next
		})
	}

	// Apply a group (or ungroup when name is null) to ids and update
	// local state from the response spelling (doc 07 §4.2).
	const applyGroup = async (ids, name) => {
		setGroupBusy(true)
		try {
			const res = await receiptsAPI.group(team.id, ids, name)
			const groupName = res.groupName ?? null
			const idSet = new Set(ids)
			setReceipts((prev) =>
				prev.map((r) =>
					idSet.has(r.id) ? { ...r, groupName, groupSource: 'manual' } : r,
				),
			)
			setPreviewList((prev) =>
				prev.map((r) =>
					idSet.has(r.id) ? { ...r, groupName, groupSource: 'manual' } : r,
				),
			)
			return groupName
		} finally {
			setGroupBusy(false)
		}
	}

	const handleCreateGroup = async (name) => {
		const ids = [...selectedIds]
		if (ids.length === 0) return
		try {
			const groupName = await applyGroup(ids, name)
			setGroupDialog(false)
			exitSelection()
			setPreview(null)
			setPreviewGroup(null)
			toast.show(`Grouped as "${groupName}".`)
		} catch (err) {
			toast.showError(err?.response?.data?.detail || 'Could not create the group.')
		}
	}

	// Group actions from the preview notice (doc 07 §4.2): the group
	// paged through may no longer exist afterwards, so close preview.
	const changeGroupFromPreview = async (ids, message) => {
		try {
			await applyGroup(ids, null)
			setPreview(null)
			setPreviewGroup(null)
			toast.show(message)
		} catch (err) {
			toast.showError(err?.response?.data?.detail || 'Could not change the group.')
		}
	}

	const handleRenameGroup = async (name) => {
		const ids = renameGroup.ids
		try {
			const groupName = await applyGroup(ids, name)
			setRenameGroup(null)
			toast.show(`Grouped as "${groupName}".`)
		} catch (err) {
			toast.showError(err?.response?.data?.detail || 'Could not save the group.')
			throw err
		}
	}

	const handleFillAll = async (unsetNow) => {
		// Progress and completion are shown by the live bottom-right pill.
		await bulk.start(team.id, unsetNow, { ownerId: selected?.ownerId, orgId: selected?.id })
	}

	const handleAmountsSave = async (receipt, patch) => {
		await receiptsAPI.updateReceipt(team.id, receipt.id, patch, { ownerId: selected?.ownerId })
	}

	// Preview list: the opened group's members, else all filtered.
	const openPreview = (receipt, group = null) => {
		setPreviewGroup(group?.key ?? null)
		if (group) {
			const members = group.members.slice().sort(compareReceipts(filters.dateOrder))
			setPreviewList(members)
			setPreview(Math.max(0, members.indexOf(receipt)))
		} else {
			setPreviewList(filtered)
			setPreview(filtered.indexOf(receipt))
		}
	}

	// Keep the preview in sync as the underlying list changes (edits,
	// sync refetch, bulk updates).
	useEffect(() => {
		/* eslint-disable react-hooks/set-state-in-effect */
		if (preview == null) return
		setPreviewList((prevList) => {
			const current = prevList[preview]
			if (!current) return prevList
			const refreshed = allReceipts.find((r) => r.id === current.id)
			return refreshed ? replaceIn(prevList, refreshed) : prevList
		})
		/* eslint-enable react-hooks/set-state-in-effect */
	}, [allReceipts, preview])

	// --- render ----------------------------------------------------------

	if (!selected) {
		return (
			<>
				<SyncStatusPill />
				<OrganizationRequiredEmptyState onGoToOrganization={() => goTo?.('organization')} />
			</>
		)
	}

	if (teams.length === 0 && receipts === null) {
		return (
			<>
				<SyncStatusPill />
				<p className="py-10 text-center text-xs text-muted">Loading…</p>
			</>
		)
	}

	return (
		<>
			<SyncStatusPill />
			<PageHeader
				eyebrow="Finance / Receipts management"
				title="Receipts"
				subtitle="Every receipt synced from Drive or uploaded here. AI can read amounts, you approve every save."
				action={
					<select
						value={team?.id ?? ''}
						onChange={(event) => setTeamId(event.target.value)}
						aria-label="Filter by team"
						className={`${toolbarControl} h-10.5 min-w-44`}
					>
						{teams.length === 0 && <option value="">No teams yet</option>}
						{teams.map((t) => (
							<option key={t.id} value={t.id}>
								{t.name}
							</option>
						))}
					</select>
				}
			/>

			{teams.length === 0 ? (
				<EmptyState
					icon="folder"
					title="Create a team to manage receipts"
					hint="Receipts belong to a team. Create your first team, then sync Drive or upload files."
					action={
						<button type="button" className={button.primary} onClick={() => goTo?.('teams')}>
							Create a team
						</button>
					}
					className="rounded-[14px] border border-dashed border-line"
				/>
			) : !team ? null : (
				<>
					{hasBudget && (
						<div
							className={`mb-4 flex flex-wrap items-center justify-between gap-4 rounded-[14px] border p-5.5 max-[560px]:p-4 ${
								budgetAlert ? 'border-red-200 bg-red-50 text-red-900' : 'border-line bg-white text-ink'
							}`}
						>
							<div>
								<p className={`text-[10px] font-bold tracking-[0.06em] uppercase ${budgetAlert ? 'text-red-700' : 'text-muted'}`}>
									{team.name} · Budget summary
								</p>
								<p className="font-display mt-1.5 text-[24px] font-bold tracking-tighter">{formatMoney(used)}</p>
							</div>
							<div className="text-right">
								<p className={`text-[10px] font-bold tracking-[0.06em] uppercase ${budgetAlert ? 'text-red-700' : 'text-muted'}`}>
									Remaining budget
								</p>
								<p className="font-display mt-1.5 text-[20px] font-bold">{formatMoney(remaining)}</p>
							</div>
							{budgetAlert && (
								<p className="flex w-full items-center gap-1.5 text-xs font-bold">
									<Icon name="insight" size={15} />
									{remaining < 0
										? `Over budget by ${formatMoney(-remaining)}: spending is above this team's ${formatMoney(budget)} budget.`
										: 'Less than 10% of this team\'s budget remains.'}
								</p>
							)}
						</div>
					)}

					{showDriveBanner && (
						<div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-line bg-white px-5 py-4">
							<p className="text-[13px] font-bold text-ink">
								{`Google Drive is disconnected${drive.accountEmail ? ` (was ${drive.accountEmail})` : ''}. Your Drive receipts and their details are kept, but previews, AI scan and sync won't work until you reconnect.`}
							</p>
							<button type="button" className={button.outline} onClick={() => goTo?.('settings')}>
								Reconnect in Settings
							</button>
						</div>
					)}

					<Panel className="mb-4">
						<ReceiptsToolbar
							count={filtered.length}
							filters={filters}
							onFilter={onFilter}
							onClear={clearFilters}
							duplicateCounts={duplicateCounts}
							groupOptions={groupOptions}
							groupView={groupView}
							onGroupView={setGroupView}
							selectableCount={selectableIds.length}
							allSelected={selectableIds.length > 0 && selectableIds.every((id) => selectedIds.has(id))}
							onSelectAll={() => setSelectedIds(new Set(selectableIds))}
							selecting={selecting}
							selectMode={selectMode}
							selectedCount={selectedIds.size}
							deleting={deleting}
							refreshing={refreshing}
							syncing={syncStatus === 'syncing' && syncTeamId === team.id}
							canSync={!drive.loading && drive.connected && Boolean(team.googleDriveFolderId)}
							syncRequirements={[
								{ met: !drive.loading, label: 'Google connection checked', fix: 'Wait a moment — the connection status is being checked.' },
								{ met: drive.connected, label: 'Google Drive connected in Settings', fix: 'Go to Settings → the Google card → Connect Google.' },
								{ met: Boolean(team.googleDriveFolderId), label: `Team "${team.name}" has a Drive folder ID`, fix: 'Set it in Team Management — edit this team and paste the folder ID.' },
							]}
							unsetCount={unsetCount}
							localCount={localCount}
							onRefresh={handleRefresh}
							onSync={handleSync}
							onFillMissing={() => setAmountsOpen(true)}
							onSelect={() => {
								setSelecting(true)
								setSelectMode('delete')
								setSelectedIds(new Set())
							}}
							onGroupSelect={() => setGroupDialog(true)}
							onDelete={openDeleteConfirm}
							onGroup={() => {
								setSelecting(true)
								setSelectMode('group')
								setSelectedIds(new Set())
							}}
							onCancelSelect={exitSelection}
							onAdd={() => setAddOpen(true)}
							showFilters={showFilters}
							onToggleFilters={() => setShowFilters((value) => !value)}
						/>
					</Panel>

					{receipts === null ? (
						<p className="py-10 text-center text-xs text-muted">Loading receipts…</p>
					) : filters.source === 'google' && !team.googleDriveFolderId ? (
						<EmptyState
							icon="folder"
							title="Google Drive not connected"
							hint="Set this team's Drive folder in Team Management, then sync."
							action={
								<button
									type="button"
									className={button.primary}
									onClick={() => {
										sessionStorage.setItem('autoEditTeamId', team.id)
										goTo?.('teams')
									}}
								>
									Set up folder ID
								</button>
							}
							className="rounded-[14px] border border-dashed border-line"
						/>
				) : filtered.length === 0 ? (
					<EmptyState
						icon="folder"
						title={allReceipts.length === 0 ? 'No receipts yet' : 'No matching receipts'}
						hint={
							allReceipts.length === 0
								? 'Sync Google Drive or add a receipt to get started.'
								: 'The filters removed everything. Clear them to see the receipts again.'
						}
						action={
							allReceipts.length === 0 ? (
								<button type="button" className={button.primary} onClick={() => setAddOpen(true)}>
									<Icon name="plus" size={15} />
									Add receipt
								</button>
							) : (
								<button type="button" className={button.outline} onClick={clearFilters}>
									Clear filters
								</button>
							)
						}
						className="rounded-[14px] border border-dashed border-line"
					/>
				) : (
						<div className="grid grid-cols-2 gap-4 min-[700px]:grid-cols-3 min-[1050px]:grid-cols-5">
							{groupView && !selecting
								? groupReceipts(filtered).map((item) =>
										item.type === 'group' ? (
											<GroupCard key={item.key} group={item} onOpen={(receipt) => openPreview(receipt, item)} />
										) : (
											<ReceiptTile
												key={item.receipt.id}
												receipt={item.receipt}
												onOpen={() => openPreview(item.receipt)}
											/>
										),
									)
								: filtered.map((receipt) => (
										<ReceiptTile
											key={receipt.id}
											receipt={receipt}
											selecting={selecting}
											selected={selectedIds.has(receipt.id)}
											selectable={selectMode === 'group' || receipt.source === 'manual'}
											onToggle={() => toggleSelect(receipt.id)}
											onOpen={() => openPreview(receipt)}
										/>
									))}
						</div>
					)}
				</>
			)}

			{preview != null && currentPreviewReceipt && (
				<Modal
					open
					onClose={() => {
						setPreview(null)
						setPreviewGroup(null)
					}}
					title={currentPreviewReceipt.label || currentPreviewReceipt.filename}
					subtitle={`RECEIPT PREVIEW · ${(preview ?? 0) + 1} / ${previewList.length}`}
					size="2xl"
				>
					<ReceiptEditor
						key={currentPreviewReceipt.id}
						receipt={currentPreviewReceipt}
						onSave={(patch) => handleSaveReceipt(currentPreviewReceipt.id, patch)}
						onScan={() => handleScanReceipt()}
						notice={
							<>
								<GroupNotice
									receipt={currentPreviewReceipt}
									count={previewGroupMembers.length}
									onRename={() =>
										setRenameGroup({
											ids: previewGroupMembers.map((r) => r.id),
											name: currentPreviewReceipt.groupName,
										})
									}
									onRemove={() =>
										changeGroupFromPreview([currentPreviewReceipt.id], 'Removed from the group.')
									}
									onUngroupAll={() =>
										changeGroupFromPreview(
											previewGroupMembers.map((r) => r.id),
											'Group removed. The receipts are on their own again.',
										)
									}
								/>
								<DuplicateReview
									duplicate={currentPreviewReceipt.duplicate}
									onReview={handleReviewDuplicate}
								/>
							</>
						}
						actions={
							currentPreviewReceipt.source === 'manual' ? (
								<button
									type="button"
									className={button.dangerSoft}
									onClick={() => {
										setDeleteTargets([currentPreviewReceipt])
									}}
								>
									Delete receipt
								</button>
							) : null
						}
					>
						{preview > 0 && (
							<button
								type="button"
								aria-label="Previous receipt"
								onClick={() => setPreview((p) => Math.max(0, (p ?? 0) - 1))}
								className="absolute top-1/2 left-3 z-20 flex size-9 -translate-y-1/2 items-center justify-center rounded-full bg-white text-ink shadow-md transition-transform duration-200 ease-out hover:-translate-y-[calc(50%+1px)]"
							>
								<Icon name="chevron" size={15} className="rotate-180" />
							</button>
						)}
						{preview < previewList.length - 1 && (
							<button
								type="button"
								aria-label="Next receipt"
								onClick={() => setPreview((p) => (p ?? 0) + 1)}
								className="absolute top-1/2 right-3 z-20 flex size-9 -translate-y-1/2 items-center justify-center rounded-full bg-white text-ink shadow-md"
							>
								<Icon name="chevron" size={15} />
							</button>
						)}
					</ReceiptEditor>
				</Modal>
			)}

				{addOpen && team && (
					<AddReceiptModal
						open
						onClose={() => setAddOpen(false)}
						onUpload={async (formData) => {
							await handleUploadReceipt(formData, { silent: true })
						}}
						onComplete={({ uploaded, failed, attempted }) => {
							if (uploaded === attempted && uploaded > 0) toast.show('Receipt uploaded.')
							else if (uploaded > 0) toast.show(`Uploaded ${uploaded} of ${attempted} receipts — ${failed} failed.`)
							else toast.showError('No receipts were uploaded.')
						}}
						scanContext={{ ownerId: selected.ownerId, orgId: selected.id, teamId: team.id }}
					/>
				)}

			{amountsOpen && team && (
				<SetAmountsModal
					open
					allReceipts={allReceipts}
					onClose={() => setAmountsOpen(false)}
					onSave={handleAmountsSave}
					onFillAll={handleFillAll}
				/>
			)}

			{groupDialog && (
				<GroupNameModal
					title={`Group ${selectedIds.size} receipt${selectedIds.size === 1 ? '' : 's'}`}
					existingNames={groupOptions.map((g) => g.name)}
					busy={groupBusy}
					onClose={() => setGroupDialog(false)}
					onSubmit={handleCreateGroup}
				/>
			)}

			{renameGroup && (
				<GroupNameModal
					title="Rename group"
					initial={renameGroup.name}
					existingNames={groupOptions.map((g) => g.name)}
					busy={groupBusy}
					onClose={() => setRenameGroup(null)}
					onSubmit={handleRenameGroup}
				/>
			)}

			<ConfirmModal
				open={deleteTargets !== null && deleteTargets.length > 0}
				onClose={() => setDeleteTargets(null)}
				onConfirm={handleDelete}
				title={`Delete ${deleteTargets?.length ?? 0} receipt${deleteTargets?.length === 1 ? '' : 's'}`}
				confirmLabel="Delete permanently"
				confirmVariant="danger"
				busy={deleting}
			>
				<p className="text-[13px] leading-[1.55] text-muted">This cannot be undone. The receipts and their scan history are removed.</p>
				<ul className="mt-3 grid max-h-48 gap-1.5 overflow-y-auto rounded-lg border border-line p-3 text-xs">
					{(deleteTargets ?? []).map((receipt) => (
						<li key={receipt.id} className="flex items-center justify-between gap-3">
							<span className="truncate text-muted">{receipt.filename}</span>
							<span className="font-bold text-ink">{receiptAmountText(receipt)}</span>
						</li>
					))}
				</ul>
				{(deleteTargets ?? []).some((r) => r.reimbursement) && (
					<div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3">
						{(deleteTargets ?? [])
							.filter((r) => r.reimbursement)
							.map((r) => (
								<p key={r.id} className="text-xs font-bold text-red-700">
									{`“${r.label || r.filename}” is in record “${r.reimbursement.name}” and is marked ${
										r.reimbursement.status === 'Reimbursed' ? 'Reimbursed' : '(not reimbursed yet)'
									}.`}
								</p>
							))}
						<p className="mt-1 text-xs text-red-700">
							The records keep their entries but will show a warning that the receipt no longer exists.
						</p>
					</div>
				)}
			</ConfirmModal>
		</>
	)
}

// --- tiles ----------------------------------------------------------------

function ReceiptTile({ receipt, selecting, selected, selectable, onToggle, onOpen }) {
	const [imageFailed, setImageFailed] = useState(false)
	return (
		<button
			type="button"
			aria-pressed={selecting ? selected : undefined}
			onClick={() => (selecting && selectable ? onToggle() : onOpen())}
			className={`group relative flex flex-col overflow-hidden rounded-[14px] border bg-white text-left shadow-sm transition-[transform,box-shadow,border-color] duration-200 ease-out hover:-translate-y-0.5 hover:shadow-md ${
				selected ? 'border-blue ring-[3px] ring-blue-ring' : 'border-line hover:border-blue'
			} ${isExcluded(receipt) ? 'opacity-50' : ''} ${selecting && !selectable ? 'opacity-40' : ''}`}
		>
			<div className="relative">
				<div className="flex aspect-[1.15] w-full items-center justify-center bg-paper text-muted">
					{!imageFailed && (
						<img
							src={receipt.thumbnail}
							alt=""
							loading="lazy"
							onError={() => setImageFailed(true)}
							className="h-full w-full object-cover"
						/>
					)}
					{imageFailed && <Icon name="receipt" size={34} className="opacity-40" />}
				</div>
				{receipt.reimbursement && (
					<span
						className={`absolute top-2 left-2 rounded-full px-2 py-0.5 text-[10px] font-bold ${
							receipt.reimbursed ? 'bg-green-soft text-green' : 'bg-brown-soft text-brown'
						}`}
					>
						{receipt.reimbursed ? 'Reimbursed' : 'Pending'}
					</span>
				)}
				{receipt.duplicate && receipt.duplicate.status !== 'dismissed' && (
					<span
						className={`absolute right-2 bottom-2 rounded-full px-2 py-0.5 text-[10px] font-bold ${
							isExcluded(receipt) ? 'bg-red-600 text-white' : 'bg-brown-soft text-brown'
						}`}
					>
						{isExcluded(receipt) ? 'Duplicate (excluded)' : 'Duplicate? Review'}
					</span>
				)}
				{selecting && receipt.source === 'google' && (
					<span className="absolute bottom-2 left-2 rounded-full bg-[rgb(28_35_36/70%)] px-2 py-0.5 text-[10px] font-bold text-white">
						Drive
					</span>
				)}
				{selecting && (
					<span
						className={`absolute top-2 right-2 flex size-6 items-center justify-center rounded-md border-2 ${
							selected ? 'border-blue bg-blue text-white' : 'border-white bg-[rgb(28_35_36/70%)] text-transparent'
						}`}
					>
						<Icon name="check" size={12} />
					</span>
				)}
			</div>
			<div className="p-3">
				<p className="truncate text-[13px] font-bold text-ink">{receipt.filename}</p>
				<p className="mt-0.5 truncate text-[11px] text-muted">
					{receipt.date} · {receiptAmountText(receipt)}
				</p>
				{receipt.groupName && (
					<p className="mt-1.5 flex items-center gap-1 truncate text-[11px] font-bold text-blue">
						<Icon name="folder" size={12} />
						{receipt.groupName}
					</p>
				)}
			</div>
		</button>
	)
}

function GroupCard({ group, onOpen }) {
	const [imageFailed, setImageFailed] = useState(false)
	const cover = group.members.find((m) => m.thumbnail) ?? group.members[0]
	const needsReview = group.members.some(needsDuplicateReview)
	return (
		<button
			type="button"
			aria-label={`Open group ${group.name}, ${group.members.length} receipts`}
			onClick={() => onOpen(group.members[0])}
			className="group relative flex flex-col overflow-hidden rounded-[14px] border border-line bg-white text-left shadow-sm transition-[transform,box-shadow,border-color] duration-200 ease-out hover:-translate-y-0.5 hover:shadow-md hover:border-blue"
		>
			<div className="relative aspect-[1.15]">
				<div className="absolute inset-0 translate-x-2 rounded-[14px] border border-line bg-paper" />
				<div className="absolute inset-0 translate-x-1 rounded-[14px] border border-line bg-white" />
				{!imageFailed ? (
					<img
						src={cover.thumbnail}
						alt=""
						loading="lazy"
						onError={() => setImageFailed(true)}
						className="absolute inset-0 h-full w-full rounded-[14px] object-cover"
					/>
				) : (
					<div className="absolute inset-0 flex items-center justify-center rounded-[14px] bg-paper text-muted">
						<Icon name="folder" size={34} className="opacity-40" />
					</div>
				)}
				<span className="absolute top-2 right-2 rounded-full bg-blue px-2 py-0.5 text-[10px] font-bold text-white">
					{group.members.length} receipts
				</span>
				{needsReview && (
					<span className="absolute bottom-2 left-2 rounded-full bg-brown-soft px-2 py-0.5 text-[10px] font-bold text-brown">
						Duplicate? Review
					</span>
				)}
			</div>
			<div className="p-3">
				<p className="flex items-center gap-1 truncate text-[13px] font-bold text-blue">
					<Icon name="folder" size={13} />
					{group.name}
				</p>
				<p className="mt-0.5 truncate text-[11px] text-muted">
					{formatMoney(group.total)}
					{group.unset > 0 && ` · ${group.unset} not set`}
				</p>
			</div>
		</button>
	)
}
