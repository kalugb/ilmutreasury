import { useEffect, useState } from 'react'
import { PageHeader, Panel, PanelHead, Pill, IconTile, EmptyState } from '../components/ui.jsx'
import { button } from '../components/button.js'
import Modal from '../components/Modal.jsx'
import Icon from '../components/Icon.jsx'
import useSelectedOrganization from '../hooks/useSelectedOrganization.js'
import { useToast } from '../context/ToastContext.jsx'
import * as agentApi from '../api/agent.js'

const STATUS_TONES = {
	succeeded: 'green',
	finished: 'green',
	failed: 'red-solid',
	stopped: 'red-solid',
	'in-progress': 'blue',
	cancelled: 'brown',
	interrupted: 'brown',
}

const FILTERS = [
	{ id: 'all', label: 'All' },
	{ id: 'scan', label: 'Scans' },
	{ id: 'bulk', label: 'Bulk runs' },
]

export default function AIHistory() {
	const selected = useSelectedOrganization()
	const toast = useToast()
	const [entries, setEntries] = useState(null)
	const [filter, setFilter] = useState('all')
	const [shown, setShown] = useState(5)
	const [openEntry, setOpenEntry] = useState(null)

	useEffect(() => {
		if (!selected) return
		let cancelled = false
		agentApi.listAiHistory(selected.id).then((list) => {
			if (!cancelled) setEntries(list)
		}).catch(() => {
			// Endpoint not implemented yet: empty state, not an error.
			if (!cancelled) setEntries([])
		})
		return () => {
			cancelled = true
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [selected?.id])

	if (!selected) return null

	const load = () => agentApi.listAiHistory(selected.id).then(setEntries)
		.catch(() => toast.showError('Could not refresh AI history.'))

	const visible = (entries ?? []).filter((entry) => filter === 'all' || entry.kind === filter)

	return (
		<>
			<PageHeader
				eyebrow="AI / History"
				title="AI Scan History."
				subtitle="What the AI read, what it answered, and what it changed. Every entry is kept for review."
				action={
					<button type="button" className={button.outline} onClick={load}>
						<Icon name="sync" size={15} />
						Refresh
					</button>
				}
			/>

			<Panel>
				<PanelHead
					title="Usage"
					subtitle="Scans fill receipt details. Bulk runs fill many at once."
					action={
						<div className="inline-flex gap-1 rounded-lg border border-line bg-white p-1">
							{FILTERS.map((entry) => (
								<button
									key={entry.id}
									type="button"
									aria-pressed={filter === entry.id}
									onClick={() => setFilter(entry.id)}
									className={`min-h-8 rounded-md px-2.5 text-xs font-bold transition-colors duration-200 ease-out ${filter === entry.id ? 'bg-blue text-white' : 'text-muted hover:bg-blue-soft hover:text-blue'}`}
								>
									{entry.label}
								</button>
							))}
						</div>
					}
				/>

				{entries === null ? (
					<p className="py-10 text-center text-xs text-muted">Loading AI usage…</p>
				) : visible.length === 0 ? (
					<EmptyState
						icon="insight"
						title="No AI usage yet"
						hint="Scan a receipt or run a bulk fill and it will appear here."
						className="rounded-[14px] border border-dashed border-line"
					/>
				) : (
					<div className="grid">
						{visible.slice(0, shown).map((entry) => (
							<button
								key={entry.id}
								type="button"
								onClick={() => setOpenEntry(entry)}
								className="flex items-center gap-4 border-t border-line py-4 text-left transition-colors duration-200 ease-out first:border-t-0 hover:bg-blue-soft/40"
							>
								<IconTile icon={entry.kind === 'bulk' ? 'sync' : 'receipt'} />
								<div className="min-w-0 flex-1">
									<p className="truncate font-display text-[15px] font-bold text-ink">{entry.title}</p>
									<p className="mt-0.5 truncate text-xs text-muted">
										{entry.date} · {entry.trigger} · {entry.teamId === 'all' ? 'All teams' : entry.teamId}
									</p>
									<p className="mt-1 truncate text-xs text-muted">{entry.result}</p>
								</div>
								<Pill tone={STATUS_TONES[entry.status] ?? 'neutral'} className="shrink-0 capitalize">
									{entry.status.replace('-', ' ')}
								</Pill>
							</button>
						))}
					</div>
				)}

				{visible.length > shown && (
					<div className="mt-4 flex justify-center">
						<button type="button" className={button.outline} onClick={() => setShown((n) => n + 20)}>Load more</button>
					</div>
				)}
			</Panel>

			<HistoryEntryModal entry={openEntry} onClose={() => setOpenEntry(null)} />
		</>
	)
}

function HistoryEntryModal({ entry, onClose }) {
	if (!entry) return null
	return (
		<Modal open onClose={onClose} title={entry.title} subtitle={`${entry.date} · ${entry.trigger}`} size="lg">
			<div className="grid gap-5">
				<div className="flex items-center gap-3">
					<Pill tone={STATUS_TONES[entry.status] ?? 'neutral'} className="capitalize">
						{entry.status.replace('-', ' ')}
					</Pill>
					{entry.kind === 'bulk' ? (
						<p className="text-xs text-muted">{entry.receiptIds?.length ?? 0} receipts in this run</p>
					) : (
						<p className="text-xs text-muted">Single receipt scan</p>
					)}
				</div>

				<div className="rounded-lg border border-line bg-paper p-4">
					<p className="text-[10px] font-bold tracking-[0.06em] uppercase text-muted">What the AI answered</p>
					<p className="mt-2 text-[13px] leading-[1.55] text-ink">{entry.result}</p>
				</div>

				{entry.receiptId && (
					<div className="rounded-[14px] border border-line p-4">
						<p className="text-[10px] font-bold tracking-[0.06em] uppercase text-muted">Receipt</p>
						<p className="mt-2 text-[13px] font-bold text-ink">{entry.title}</p>
						<p className="mt-1 text-xs text-muted">Read-only here. Open the Receipts page to edit it.</p>
					</div>
				)}

				{entry.kind === 'bulk' && entry.receiptIds && (
					<div className="grid gap-2">
						<p className="text-[10px] font-bold tracking-[0.06em] uppercase text-muted">Receipts in this run</p>
						{entry.receiptIds.map((id) => (
							<div key={id} className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2">
								<span className="truncate text-xs text-ink">{id}</span>
								<span className="text-[11px] font-bold text-blue">Filled</span>
							</div>
						))}
					</div>
				)}
			</div>
		</Modal>
	)
}
