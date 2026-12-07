import { useEffect, useState } from 'react'
import { PageHeader, Panel, EmptyState, IconTile } from '../components/ui.jsx'
import { button } from '../components/button.js'
import Icon from '../components/Icon.jsx'
import AIHistoryModal, { Chip } from '../components/AIHistoryModal.jsx'
import useSelectedOrganization from '../hooks/useSelectedOrganization.js'
import { useToast } from '../context/ToastContext.jsx'
import { aiHistoryAPI, TRIGGER_LABEL } from '../api/aiHistory.js'

// AI history page (doc 16 §6): 14-day audit trail of receipt scans and
// "Fill all with AI" runs. List is newest first, 20 per page.

const PAGE_SIZE = 20

const FILTERS = [
	{ id: 'all', label: 'All' },
	{ id: 'scan', label: 'Scans' },
	{ id: 'bulk_run', label: 'Bulk runs' },
]

const triggerLabel = (entry) =>
	entry.kind === 'bulk_run'
		? 'Fill all with AI'
		: (TRIGGER_LABEL[entry.trigger] ?? entry.trigger)

const rowTitle = (entry) =>
	entry.kind === 'bulk_run'
		? `Bulk AI run · ${entry.teamName || entry.teamId || '—'}`
		: (entry.receipt?.name || entry.file?.filename || 'AI scan')

const rowDetail = (entry) => {
	if (entry.kind === 'bulk_run') {
		const parts = [`Filled ${entry.filled ?? 0} of ${entry.total ?? 0}`]
		if (entry.failed > 0) parts.push(`${entry.failed} failed`)
		return parts.join(' · ')
	}
	if (entry.status === 'Failed') return entry.error || 'Failed'
	if (entry.result?.receiptAmount != null) {
		return `AI read RM${Number(entry.result.receiptAmount).toLocaleString('en-MY', {
			minimumFractionDigits: 2,
			maximumFractionDigits: 2,
		})}`
	}
	return 'Nothing found'
}

export default function AIHistory({ goTo }) {
	const selected = useSelectedOrganization()
	const toast = useToast()
	const [kind, setKind] = useState('all')
	const [loaded, setLoaded] = useState(null) // {key, items, hasMore}
	const [loadingMore, setLoadingMore] = useState(false)
	const [open, setOpen] = useState(null)
	const [refreshTick, setRefreshTick] = useState(0)

	const orgId = selected?.id
	const ownerId = selected?.ownerId
	const key = `${orgId}|${kind}`

	useEffect(() => {
		if (!orgId) return
		let cancelled = false
		// eslint-disable-next-line react-hooks/set-state-in-effect
		setLoaded(null)
		aiHistoryAPI.list(orgId, ownerId, { kind })
			.then((data) => {
				if (!cancelled) setLoaded({ key, items: data.items, hasMore: data.hasMore })
			})
			.catch((err) => {
				if (!cancelled) {
					setLoaded({ key, items: [], hasMore: false })
					toast.showError(errorText(err, 'Could not load the AI history.'))
				}
			})
		return () => {
			cancelled = true
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [key, refreshTick])

	if (!selected) return null

	const more = async () => {
		if (!loaded || loadingMore) return
		setLoadingMore(true)
		try {
			const data = await aiHistoryAPI.list(orgId, ownerId, {
				kind,
				offset: loaded.items.length,
			})
			setLoaded({ key, items: [...loaded.items, ...data.items], hasMore: data.hasMore })
		} catch (err) {
			toast.showError(errorText(err, 'Could not load more.'))
		} finally {
			setLoadingMore(false)
		}
	}

	const entries = loaded?.key === key ? loaded.items : null

	return (
		<>
			<PageHeader
				eyebrow="AI / History"
				title="AI Scan Usage History."
				subtitle="Every receipt scan and 'fill all with AI' run. Entries are kept for 14 days. Open one to see the receipt and what the AI answered."
			/>

			<Panel>
				<div className="mb-4 flex items-center justify-between gap-4">
					<div className="inline-flex gap-1 rounded-lg border border-line bg-white p-1">
						{FILTERS.map((filter) => (
							<button
								key={filter.id}
								type="button"
								aria-pressed={kind === filter.id}
								onClick={() => setKind(filter.id)}
								className={`min-h-8 rounded-md px-2.5 text-xs font-bold transition-colors duration-200 ease-out ${kind === filter.id ? 'bg-blue text-white' : 'text-muted hover:bg-blue-soft hover:text-blue'}`}
							>
								{filter.label}
							</button>
						))}
					</div>
					<button type="button" className={button.outline} onClick={() => setRefreshTick((n) => n + 1)}>
						<Icon name="sync" size={15} />
						Refresh
					</button>
				</div>

				{entries === null ? (
					<p className="py-10 text-center text-xs text-muted">Loading AI usage…</p>
				) : entries.length === 0 ? (
					<EmptyState
						icon="insight"
						title="No AI scan usage yet"
						hint="Scans happen on the Receipts page — open a receipt or use the bulk AI fill there."
						action={
							goTo ? (
								<button type="button" className={button.primary} onClick={() => goTo('folders')}>
									Go to receipts
								</button>
							) : undefined
						}
						className="rounded-[14px] border border-dashed border-line"
					/>
				) : (
					<div className="grid">
						{entries.map((entry) => (
							<button
								key={entry.id}
								type="button"
								onClick={() => setOpen(entry)}
								className="flex items-center gap-4 border-t border-line py-4 text-left transition-colors duration-200 ease-out first:border-t-0 hover:bg-blue-soft/40"
							>
								<IconTile icon={entry.kind === 'bulk_run' ? 'sync' : 'receipt'} />
								<div className="min-w-0 flex-1">
									<p className="truncate font-display text-[15px] font-bold text-ink">{rowTitle(entry)}</p>
									<p className="mt-0.5 truncate text-xs text-muted">
										{new Date(entry.startedAt).toLocaleString()} · {triggerLabel(entry)}
										{entry.kind !== 'bulk_run' && entry.teamName ? ` · ${entry.teamName}` : ''}
									</p>
									<p className="mt-1 truncate text-xs text-muted">{rowDetail(entry)}</p>
								</div>
								<Chip status={entry.kind === 'bulk_run' ? entry.status : entry.status} className="shrink-0" />
							</button>
						))}
					</div>
				)}

				{loaded?.key === key && loaded.hasMore && (
					<div className="mt-4 flex justify-center">
						<button type="button" className={button.outline} onClick={more} disabled={loadingMore}>
							{loadingMore ? 'Loading…' : 'Load more'}
						</button>
					</div>
				)}
			</Panel>

			{open && (
				<AIHistoryModal
					key={open.id}
					item={open}
					orgId={orgId}
					ownerId={ownerId}
					onClose={() => setOpen(null)}
				/>
			)}
		</>
	)
}

function errorText(err, fallback) {
	const detail = err?.response?.data?.detail
	return typeof detail === 'string' && detail ? detail : fallback
}
