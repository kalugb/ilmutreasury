import { useEffect, useState } from 'react'
import Modal from './Modal.jsx'
import ReceiptEditor from './ReceiptEditor.jsx'
import Icon from './Icon.jsx'
import { Pill } from './ui.jsx'
import { button } from './button.js'
import { aiHistoryAPI, TRIGGER_LABEL } from '../api/aiHistory.js'
import { fetchReceipts, receiptsAPI, toReceipt } from '../api/receipts.js'
import { useToast } from '../context/ToastContext.jsx'
import { formatMoney } from '../utils/format.js'

// AI history review modal (doc 16 §6). Exports the default modal and
// the Chip used by the history page rows. Overlay z-30; Esc is not
// wired (click backdrop / Close button).

const CHIP_TONES = {
	Succeeded: 'green',
	Finished: 'green',
	Failed: 'red-solid',
	Stopped: 'red-solid',
	'In Progress': 'blue',
	Cancelled: 'brown',
	Interrupted: 'brown',
}

export function Chip({ status }) {
	return (
		<Pill tone={CHIP_TONES[status] ?? 'neutral'}>{status}</Pill>
	)
}

const dt = (iso) => {
	if (!iso) return ''
	const date = new Date(iso)
	return Number.isNaN(date.getTime()) ? '' : date.toLocaleString()
}

export default function AIHistoryModal({ item, orgId, ownerId, onClose }) {
	return (
		<div className="fixed inset-0 z-30 flex items-center justify-center bg-black/45 p-4" onClick={onClose}>
			<div
				className="max-h-[92vh] w-full max-w-[1100px] overflow-y-auto rounded-[18px] bg-white p-6 shadow-2xl"
				onClick={(event) => event.stopPropagation()}
			>
				{item.kind === 'bulk_run' ? (
					<RunView item={item} orgId={orgId} ownerId={ownerId} onClose={onClose} />
				) : (
					<ScanView scan={item} ownerId={ownerId} onClose={onClose} />
				)}
			</div>
		</div>
	)
}

function Header({ onClose, children }) {
	return (
		<div className="mb-5 flex items-start justify-between gap-4">
			<div className="min-w-0">{children}</div>
			<button type="button" className={button.outline} onClick={onClose} aria-label="Close">
				<Icon name="close" size={16} />
			</button>
		</div>
	)
}

function ScanView({ scan, ownerId, onClose, onBack }) {
	const toast = useToast()
	const [receipts, setReceipts] = useState(null)
	const [missing, setMissing] = useState(false)
	const [editing, setEditing] = useState(false)
	const [resetKey, setResetKey] = useState(0)
	const receiptId = scan.receipt?.receiptId

	useEffect(() => {
		if (!receiptId || !scan.teamId) {
			// eslint-disable-next-line react-hooks/set-state-in-effect
			setReceipts([])
			if (receiptId == null) setMissing(false)
			return
		}
		let cancelled = false
		fetchReceipts(scan.teamId)
			.then((rows) => {
				if (cancelled) return
				setReceipts(rows)
				const found = rows.find((r) => r.id === receiptId || r.rawId === receiptId)
				if (!found) setMissing(true)
			})
			.catch(() => {
				if (!cancelled) {
					setReceipts([])
					setMissing(true)
				}
			})
		return () => {
			cancelled = true
		}
	}, [receiptId, scan.teamId, resetKey])

	const found = receipts?.find((r) => r.id === receiptId || r.rawId === receiptId) ?? null

	const save = async (patch) => {
		const updated = await receiptsAPI.updateReceipt(scan.teamId, receiptId, patch, { ownerId })
		toast.show('Receipt details saved.')
		setEditing(false)
		setReceipts((rows) => rows.map((r) => (r === found ? toReceipt(updated) : r)))
	}

	const result = scan.result
	const hasAnswer = result && (result.receiptName || result.receiptAmount != null || result.description)
	const applied = scan.applied

	return (
		<>
			<Header onClose={onClose}>
				{onBack && (
					<button type="button" className="mb-2 inline-flex items-center gap-1.5 text-xs font-bold text-blue" onClick={onBack}>
						← Back to run
					</button>
				)}
				<div className="flex flex-wrap items-center gap-3">
					<Chip status={scan.status} />
					<span className="text-xs font-bold text-muted">{TRIGGER_LABEL[scan.trigger] ?? scan.trigger}</span>
				</div>
				<p className="mt-2 text-xs text-muted">
					{dt(scan.startedAt)} · {scan.durationMs != null ? `${Math.round(scan.durationMs / 1000)}s` : ''} · {scan.provider ?? '—'} · read as {scan.input ?? '—'}
				</p>
				{scan.status === 'Failed' && scan.error && (
					<p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-700">
						{`The AI scan failed: ${scan.error}`}
					</p>
				)}
			</Header>

			<div className="grid gap-5">
				<div className="rounded-lg border border-line bg-paper p-4">
					<p className="text-[10px] font-bold tracking-[0.06em] uppercase text-muted">AI answered</p>
					{hasAnswer ? (
						<p className="mt-2 text-[13px] leading-[1.55] text-ink">
							{result.receiptName ?? '—'} · {result.receiptAmount != null ? formatMoney(result.receiptAmount) : '—'} · {result.description ?? '—'}
						</p>
					) : (
						<p className="mt-2 text-[13px] text-ink">Nothing found</p>
					)}
					{scan.trigger === 'bulk' && (
						<p className="mt-3 text-xs text-muted">
							{applied
								? `Saved by the run: amount ${applied.receiptAmount != null ? formatMoney(applied.receiptAmount) : '—'}, label "${applied.label ?? ''}"${applied.description ? `, ${applied.description}` : ''}`
								: 'nothing (the run did not save this result)'}
						</p>
					)}
					<p className="mt-3 text-[11px] text-muted">
						The AI can be wrong: check the receipt below. File: {scan.file?.filename ?? '—'} ({scan.file?.mimeType ?? '—'}).
					</p>
				</div>

				{receiptId == null ? (
					<p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-xs text-muted">
						This scan came from the upload form, before the receipt existed. The file itself is not kept.
					</p>
				) : missing || !found ? (
					<p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-xs text-muted">
						This receipt no longer exists, so only the AI result above is kept.
					</p>
				) : (
					<div className="rounded-[14px] border border-line p-4">
						<div className="mb-3 flex items-center justify-between gap-3">
							<p className="text-[10px] font-bold tracking-[0.06em] uppercase text-muted">Receipt</p>
							{!editing && (
								<button type="button" className={button.secondary} onClick={() => setEditing(true)}>
									Edit details
								</button>
							)}
						</div>
						<ReceiptEditor
							key={`${found.id}-${resetKey}`}
							receipt={found}
							readOnly={!editing}
							onSave={save}
							actions={editing ? (
								<button
									type="button"
									className={button.outline}
									onClick={() => {
										setEditing(false)
										setResetKey((n) => n + 1)
									}}
								>
									Cancel
								</button>
							) : null}
							onScan={async () => {
								const result = await receiptsAPI.scan(scan.teamId, receiptId, { ownerId })
								return result
							}}
						/>
					</div>
				)}
			</div>
		</>
	)
}

function RunView({ item, orgId, ownerId, onClose }) {
	const [run, setRun] = useState(item)
	const [scans, setScans] = useState(null)
	const [openScan, setOpenScan] = useState(null)
	const [error, setError] = useState('')

	useEffect(() => {
		let cancelled = false
		aiHistoryAPI.get(item.id, orgId, ownerId)
			.then((data) => {
				if (cancelled) return
				setScans(data.scans ?? [])
				const { scans: _, ...rest } = data
				setRun(rest)
			})
			.catch(() => {
				if (!cancelled) setError('Could not load the run detail.')
			})
		return () => {
			cancelled = true
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [item.id])

	if (openScan) {
		return (
			<ScanView
				scan={openScan}
				ownerId={ownerId}
				onClose={onClose}
				onBack={() => setOpenScan(null)}
			/>
		)
	}

	const summaryParts = [`Filled ${run.filled ?? 0} of ${run.total ?? 0} · scanned ${run.scanned ?? 0}`]
	if (run.notSaved > 0) summaryParts.push(`${run.notSaved} not saved`)
	if (run.failed > 0) summaryParts.push(`${run.failed} failed`)

	return (
		<>
			<Header onClose={onClose}>
				<div className="flex flex-wrap items-center gap-3">
					<Chip status={run.status} />
					<span className="text-xs font-bold text-muted">{run.teamName || run.teamId || '—'}</span>
				</div>
				<p className="mt-2 text-xs text-muted">{dt(run.startedAt)} → {dt(run.endedAt)}</p>
				<p className="mt-1 text-xs text-muted">{summaryParts.join(' · ')}</p>
				{run.lastError && (
					<p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-700">
						{run.lastError}
					</p>
				)}
				{run.status === 'Interrupted' && (
					<p className="mt-3 text-xs font-bold text-brown">
						The page was closed or reloaded during this run. What was saved before that is listed below.
					</p>
				)}
			</Header>

			{error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}

			<div className="grid gap-2">
				{scans === null ? (
					<p className="py-6 text-center text-xs text-muted">Loading scans…</p>
				) : scans.length === 0 ? (
					<p className="py-6 text-center text-xs text-muted">No scans in this run.</p>
				) : (
					scans.map((scan) => (
						<button
							key={scan.id}
							type="button"
							onClick={() => setOpenScan(scan)}
							className="flex items-center justify-between gap-3 rounded-lg border border-line px-3.5 py-2.5 text-left transition-colors duration-200 ease-out hover:bg-blue-soft/40"
						>
							<div className="min-w-0">
								<p className="truncate text-xs font-bold text-ink">
									{scan.receipt?.name || scan.file?.filename || 'AI scan'}
								</p>
								<p className="mt-0.5 truncate text-[11px] text-muted">
									{scan.status === 'Failed'
										? scan.error
										: scan.result?.receiptAmount != null
											? `AI read ${formatMoney(scan.result.receiptAmount)}`
											: 'Nothing found'}
								</p>
							</div>
							{scan.applied ? (
								<Pill tone="green" className="shrink-0">Saved by AI</Pill>
							) : (
								<span className="flex shrink-0 items-center gap-2">
									<Chip status={scan.status} />
									<span className="text-[10px] font-bold text-muted">Not saved</span>
								</span>
							)}
						</button>
					))
				)}
			</div>
		</>
	)
}
