import { useEffect, useMemo, useState } from 'react'
import Modal from './Modal.jsx'
import Icon from './Icon.jsx'
import { button } from './button.js'
import { toolbarControl } from './ui.jsx'
import { fetchReceipts, isExcluded, receiptAmountText } from '../api/receipts.js'

const SOURCE_FILTERS = [
	{ id: 'all', label: 'All' },
	{ id: 'google', label: 'Google Drive' },
	{ id: 'manual', label: 'Local upload' },
]

const rank = (receipt, blocked) => {
	if (receipt.reimbursement && receipt.reimbursement.status === 'Reimbursed') return 2
	return blocked ? 1 : 0
}

const dateValue = (receipt) => (receipt.date && receipt.date !== '—' ? receipt.date : '')

export default function ReceiptPickerModal({ teamId, selectedIds, recordId, onClose, onConfirm }) {
	const [receipts, setReceipts] = useState(null)
	const [error, setError] = useState('')
	const [source, setSource] = useState('all')
	const [sort, setSort] = useState('newest')
	const [picked, setPicked] = useState(() => new Set(selectedIds))

	useEffect(() => {
		let cancelled = false
		fetchReceipts(teamId)
			.then((rows) => {
				if (!cancelled) setReceipts(rows)
			})
			.catch(() => {
				if (!cancelled) {
					setReceipts([])
					setError('Could not load receipts.')
				}
			})
		return () => {
			cancelled = true
		}
	}, [teamId])

	const blocked = (receipt) =>
		(receipt.reimbursement && receipt.reimbursement.id !== recordId) ||
		(isExcluded(receipt) && !selectedIds.includes(receipt.id))

	const rows = useMemo(() => {
		if (!receipts) return []
		const filtered = receipts.filter(
			(receipt) => source === 'all' || receipt.source === source,
		)
		const direction = sort === 'newest' ? -1 : 1
		return [...filtered].sort((a, b) => {
			const rankDiff = rank(a, blocked(a)) - rank(b, blocked(b))
			if (rankDiff !== 0) return rankDiff
			const aDate = dateValue(a)
			const bDate = dateValue(b)
			if (!aDate && bDate) return 1
			if (aDate && !bDate) return -1
			return aDate === bDate ? 0 : direction * aDate.localeCompare(bDate)
		})
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [receipts, source, sort, recordId, selectedIds])

	const selectable = rows.filter((receipt) => !blocked(receipt))
	const allSelected = selectable.length > 0 && selectable.every((receipt) => picked.has(receipt.id))

	if (receipts === null) {
		return (
			<Modal open onClose={onClose} title="Choose receipts" size="xl">
				<p className="py-10 text-center text-xs text-muted">Loading receipts…</p>
			</Modal>
		)
	}

	const toggle = (receipt) => {
		if (blocked(receipt)) return
		setPicked((prev) => {
			const next = new Set(prev)
			if (next.has(receipt.id)) next.delete(receipt.id)
			else next.add(receipt.id)
			return next
		})
	}

	const confirm = () => {
		const chosen = receipts.filter(
			(receipt) => picked.has(receipt.id) && !blocked(receipt),
		)
		onConfirm(chosen)
	}

	return (
		<Modal
			open
			onClose={onClose}
			title="Choose receipts"
			subtitle="Pickable receipts first, then ones held by other records or duplicates."
			size="xl"
			footer={
				<>
					<button type="button" className={button.outline} onClick={onClose}>Cancel</button>
					<button type="button" className={button.primary} onClick={confirm}>
						Use {picked.size} receipt{picked.size === 1 ? '' : 's'}
					</button>
				</>
			}
		>
			<div className="mb-4 flex flex-wrap items-center gap-3">
				<div className="inline-flex gap-1 rounded-lg border border-line bg-white p-1">
					{SOURCE_FILTERS.map((entry) => (
						<button
							key={entry.id}
							type="button"
							aria-pressed={source === entry.id}
							onClick={() => setSource(entry.id)}
							className={`min-h-8 rounded-md px-2.5 text-xs font-bold transition-colors duration-200 ease-out ${source === entry.id ? 'bg-blue text-white' : 'text-muted hover:bg-blue-soft hover:text-blue'}`}
						>
							{entry.label}
						</button>
					))}
				</div>
				<select value={sort} onChange={(event) => setSort(event.target.value)} aria-label="Sort receipts" className={toolbarControl}>
					<option value="newest">Newest first</option>
					<option value="oldest">Oldest first</option>
				</select>
				<div className="ml-auto flex gap-2">
					<button
						type="button"
						className={`${button.secondary} min-h-8 px-2.5 text-xs`}
						disabled={allSelected || selectable.length === 0}
						onClick={() => setPicked((prev) => new Set([...prev, ...selectable.map((r) => r.id)]))}
					>
						Select all
					</button>
					<button
						type="button"
						className={`${button.secondary} min-h-8 px-2.5 text-xs`}
						disabled={picked.size === 0}
						onClick={() => setPicked(new Set())}
					>
						Clear selection
					</button>
				</div>
			</div>

			{error && <p role="alert" className="mb-3 text-xs font-bold text-red-600">{error}</p>}

			{rows.length === 0 ? (
				<p className="py-10 text-center text-xs text-muted">No receipts in this team yet.</p>
			) : (
				<div className="grid grid-cols-2 gap-4 min-[900px]:grid-cols-4">
					{rows.map((receipt) => {
						const held = blocked(receipt)
						const isPicked = picked.has(receipt.id)
						const link = receipt.reimbursement
						return (
							<button
								key={receipt.id}
								type="button"
								aria-pressed={isPicked}
								aria-label={`${receipt.filename}, ${receiptAmountText(receipt)}${held ? ', unavailable' : ''}`}
								disabled={held}
								onClick={() => toggle(receipt)}
								className={`relative flex flex-col overflow-hidden rounded-[14px] border text-left transition-[transform,box-shadow,border-color] duration-200 ease-out ${isPicked ? 'border-blue ring-[3px] ring-blue-ring' : 'border-line'} ${held ? 'opacity-40' : 'hover:-translate-y-0.5 hover:border-blue hover:shadow-md'}`}
							>
								{link && (
									<span className={`absolute top-2 left-2 z-10 rounded-full px-2 py-0.5 text-[10px] font-bold ${receipt.reimbursed ? 'bg-green-soft text-green' : 'bg-brown-soft text-brown'}`}>
										{receipt.reimbursed ? 'Reimbursed' : 'Pending'}
									</span>
								)}
								<div className="relative flex aspect-[1.15] items-center justify-center bg-paper text-muted">
									<Icon name="receipt" size={30} className="opacity-40" />
									{held && (
										<span className="absolute inset-x-2 bottom-2 truncate rounded-full bg-[rgb(28_35_36/70%)] px-2 py-0.5 text-[10px] font-bold text-white">
											{isExcluded(receipt) ? 'Duplicate (excluded)' : `In "${link?.name ?? 'another record'}"`}
										</span>
									)}
								</div>
								<div className="p-3">
									<p className="truncate text-[13px] font-bold text-ink">{receipt.filename}</p>
									<p className="mt-0.5 text-[11px] text-muted">{receiptAmountText(receipt)}</p>
								</div>
							</button>
						)
					})}
				</div>
			)}
		</Modal>
	)
}
