import { useState } from 'react'
import ZoomableImage from './ZoomableImage.jsx'
import Icon from './Icon.jsx'
import { button } from './button.js'
import { input } from './ui.jsx'
import { fieldOptional } from './fieldMarks.jsx'
import { receiptAmountText } from '../api/receipts.js'

// Shared receipt form (doc 06 §4.4): image left, editable details
// right. Callers must pass key={receipt.id} — the form is seeded once
// from the receipt (amount blank when 0 so unset does not look typed).

export default function ReceiptEditor({
	receipt,
	readOnly = false,
	onSave,
	onScan,
	actions,
	notice,
	submitLabel = 'Save details',
	readOnlyLabel,
	children,
}) {
	const [form, setForm] = useState({
		amount: receipt.amount === 0 || receipt.amount == null ? '' : String(receipt.amount),
		label: receipt.label ?? '',
		notes: receipt.description ?? '',
	})
	const [busy, setBusy] = useState(false)
	const [scanning, setScanning] = useState(false)
	const [aiNote, setAiNote] = useState('')
	const [error, setError] = useState('')

	const amountLocked = receipt.reimbursed
	const reimbursement = receipt.reimbursement

	const scan = async () => {
		if (!onScan) return
		setScanning(true)
		setError('')
		try {
			const result = await onScan()
			// Computed from the closure's `form` before setForm so
			// `filled` is known when setAiNote runs (a setForm updater
			// is deferred until the next render).
			const next = { ...form }
			let filled = 0
			if (result.receiptName && form.label === '') {
				next.label = result.receiptName
				filled += 1
			}
			if (result.receiptAmount != null && form.amount === '' && !amountLocked) {
				next.amount = String(result.receiptAmount)
				filled += 1
			}
			if (result.description && form.notes === '') {
				next.notes = result.description
				filled += 1
			}
			setForm(next)
			setAiNote(
				filled > 0
					? `AI filled ${filled} field${filled === 1 ? '' : 's'}. Review, then save.`
					: 'AI found nothing new to fill in.',
			)
		} catch (err) {
			setError(
				typeof err?.response?.data?.detail === 'string'
					? err.response.data.detail
					: 'Could not scan this receipt.',
			)
		} finally {
			setScanning(false)
		}
	}

	const submit = async (event) => {
		event.preventDefault()
		setError('')
		if (form.amount !== '' && (Number.isNaN(Number(form.amount)) || Number(form.amount) < 0)) {
			setError('Enter a valid non-negative amount.')
			return
		}
		const payload = {}
		if (!amountLocked) {
			payload.receiptAmount = form.amount === '' ? null : Number(form.amount)
		}
		payload.label = form.label.trim() || null
		payload.description = form.notes.trim() || null
		setBusy(true)
		try {
			await onSave(payload)
			setAiNote('')
		} catch (err) {
			setError(
				typeof err?.response?.data?.detail === 'string'
					? err.response.data.detail
					: 'Could not save. Try again.',
			)
		} finally {
			setBusy(false)
		}
	}

	return (
		<div className="grid gap-6 min-[760px]:grid-cols-[1.3fr_1fr]">
			<ZoomableImage
				src={receipt.thumbnail}
				alt={receipt.filename}
				heightClass="h-[52vh]"
				fallback={<Icon name="receipt" size={34} className="opacity-40" />}
			>
				{children}
			</ZoomableImage>

			<div className="grid content-start gap-4 self-start overflow-y-auto">
				<div className="grid grid-cols-2 gap-2 text-xs text-muted">
					<span>{receipt.date === '—' ? 'Date unknown' : receipt.date}</span>
					<span className="text-right font-bold text-ink">{receipt.category}</span>
					<span className="col-span-2 truncate font-bold text-ink">{receipt.filename}</span>
				</div>

				<div
					className={`flex items-center justify-between gap-3 rounded-lg px-3.5 py-2.5 text-xs ${
						reimbursement
							? reimbursement.status === 'Reimbursed'
								? 'bg-green-soft text-green'
								: 'bg-brown-soft text-brown'
							: 'bg-paper text-muted'
					}`}
				>
					{reimbursement ? (
						reimbursement.status === 'Reimbursed' ? (
							<span className="font-bold">Reimbursed · record &lsquo;{reimbursement.name}&rsquo;</span>
						) : (
							<span className="font-bold">Not reimbursed yet · pending in record &lsquo;{reimbursement.name}&rsquo;</span>
						)
					) : (
						<span className="font-bold">Not reimbursed · not in any reimbursement record</span>
					)}
				</div>

				{notice}

				<form onSubmit={submit} className="grid gap-4">
					<fieldset disabled={readOnly} className="grid gap-4 disabled:opacity-60">
						{onScan && (
							<div className="grid gap-1.75">
								<button type="button" className={button.secondary} onClick={scan} disabled={scanning || readOnly}>
									{scanning ? <Icon name="spinner" size={15} className="animate-spin" /> : <Icon name="spark" size={15} />}
									{scanning ? 'Scanning…' : 'Scan with AI'}
								</button>
								<p className="text-[11px] text-muted">AI reads the receipt and fills empty fields. Nothing is saved until you press Save.</p>
							</div>
						)}

						<label className="grid gap-1.75 text-xs font-bold text-ink">
							Amount ({receiptAmountText(receipt)}) {fieldOptional}
							<div className="relative">
								<span className="absolute top-1/2 left-3 -translate-y-1/2 text-[13px] font-bold text-muted">RM</span>
								<input
									type="number"
									min="0"
									step="0.01"
									value={form.amount}
									onChange={(event) => setForm((prev) => ({ ...prev, amount: event.target.value }))}
									className={`${input} pl-9`}
									disabled={amountLocked || readOnly}
								/>
							</div>
							{amountLocked && (
								<span className="text-[11px] font-bold text-brown">
									{`Locked: this receipt is reimbursed in record '${receipt.reimbursement?.name}'. Set the record to Not reimbursed to change it.`}
								</span>
							)}
						</label>

						<label className="grid gap-1.75 text-xs font-bold text-ink">
							Label (optional)
							<input
								value={form.label}
								onChange={(event) => setForm((prev) => ({ ...prev, label: event.target.value }))}
								className={input}
								disabled={readOnly}
							/>
						</label>

						<label className="grid gap-1.75 text-xs font-bold text-ink">
							Notes (optional)
							<textarea
								value={form.notes}
								onChange={(event) => setForm((prev) => ({ ...prev, notes: event.target.value }))}
								className="min-h-24 rounded-lg border border-line bg-white px-3 py-2 text-[13px] font-normal text-ink outline-none transition-[border-color,box-shadow] focus:border-blue focus:shadow-[0_0_0_3px_var(--color-blue-ring)]"
								disabled={readOnly}
							/>
						</label>

						{aiNote && <p className="text-xs text-brown">{aiNote}</p>}
						{error && (
							<p role="alert" className="text-xs font-bold text-red-600">
								{error}
							</p>
						)}

						{readOnly ? (
							readOnlyLabel && <p className="text-xs text-muted">{readOnlyLabel}</p>
						) : (
							<div className="flex flex-wrap items-center justify-end gap-3">
								{actions}
								<button type="submit" className={button.primary} disabled={busy}>
									{busy && <Icon name="spinner" size={16} className="animate-spin" />}
									{busy ? 'Saving…' : submitLabel}
								</button>
							</div>
						)}
					</fieldset>
				</form>
			</div>
		</div>
	)
}
