import { useState } from 'react'
import Modal from './Modal.jsx'
import Icon from './Icon.jsx'
import { button } from './button.js'
import { input } from './ui.jsx'
import { fieldRequired, fieldOptional } from './fieldMarks.jsx'
import ReceiptPickerModal from './ReceiptPickerModal.jsx'
import { detailText, update as updateReimbursement, create as createReimbursement } from '../api/reimbursement.js'

// A receipt is shown as a chip while it stays chosen. Missing ones
// (deleted or removed by a sync) can't be re-picked but stay listed
// until the user removes them (doc 11 §2.2).
const chipFor = (receipt, missing) => ({
	id: receipt.id,
	filename: receipt.filename,
	amount: receipt.amount,
	missing,
})

const MISSING_SUFFIX = '(no longer exists)'

export default function AddReimbursementModal({ initial, onClose, onSave, teams, orgId, ownerId }) {
	// teamChoice: 'unset' (nothing picked yet), a team id, or 'others'.
	const [form, setForm] = useState(() => ({
		name: initial?.name ?? '',
		teamChoice: initial
			? (initial.teamInvolvedId ?? 'others')
			: 'unset',
		customTeam: initial?.teamInvolved && !initial?.teamInvolvedId ? initial.teamInvolved : '',
		amount: initial?.amount != null ? String(initial.amount) : '',
		date: initial?.date ?? new Date().toISOString().slice(0, 10),
		status: initial?.status ?? 'Not reimbursed',
	}))
	const [chosen, setChosen] = useState(() => {
		const involved = initial?.receiptInvolved ?? {}
		const ids = involved.receiptIds ?? []
		const names = involved.receiptNames ?? []
		const missingIds = involved.missingReceiptIds ?? []
		const missingNames = involved.missingReceiptNames ?? []
		const rows = []
		ids.forEach((id, index) => {
			const missing = missingIds.includes(id)
			rows.push({
				id,
				filename: missing
					? (missingNames[missingIds.indexOf(id)] || names[index] || id)
					: (names[index] || id),
				amount: null,
				missing,
			})
		})
		return rows
	})
	// Legacy records saved names only: read-only until receipts are touched.
	const legacyNames = (initial?.receiptInvolved?.receiptIds?.length ?? 0) === 0
		&& Array.isArray(initial?.receiptInvolved?.receiptNames)
		&& initial.receiptInvolved.receiptNames.length > 0
		? initial.receiptInvolved.receiptNames
		: []
	const [legacyActive, setLegacyActive] = useState(legacyNames.length > 0)
	const [receiptsTouched, setReceiptsTouched] = useState(false)
	const [pickerOpen, setPickerOpen] = useState(false)
	const [error, setError] = useState('')
	const [busy, setBusy] = useState(false)

	const realTeam = form.teamChoice !== 'others' && form.teamChoice !== 'unset'
	const teamOptions = [...teams.map((team) => ({ id: team.id, name: team.name })), { id: 'others', name: 'Others' }]

	const changeTeam = (value) => {
		setForm((prev) => ({ ...prev, teamChoice: value, customTeam: value === 'others' ? prev.customTeam : '' }))
		setReceiptsTouched(true)
		setChosen([])
		setLegacyActive(false)
	}

	const applyPicked = (picked) => {
		// Missing receipts stay in the list; they can't be re-picked.
		const keptMissing = chosen.filter((row) => row.missing)
		const merged = [...keptMissing]
		for (const receipt of picked) {
			if (!merged.some((row) => row.id === receipt.id)) {
				merged.push(chipFor(receipt, false))
			}
		}
		setChosen(merged)
		setReceiptsTouched(true)
		setLegacyActive(false)
		setForm((prev) => ({
			...prev,
			name: prev.name.trim() === '' && picked[0] ? picked[0].filename : prev.name,
			amount: prev.amount === '' && picked.length
				? String(Math.round(picked.reduce((sum, r) => sum + (r.amount || 0), 0) * 100) / 100)
				: prev.amount,
		}))
	}

	const removeReceipt = (id) => {
		setChosen((prev) => prev.filter((row) => row.id !== id))
		setReceiptsTouched(true)
	}

	const submit = async (event) => {
		event.preventDefault()
		setError('')
		if (!form.name.trim()) {
			setError('Give the record a name.')
			return
		}
		if (form.teamChoice === 'unset') {
			setError('Pick a team, or choose Others and name it.')
			return
		}
		if (!realTeam && !form.customTeam.trim()) {
			setError('Enter a team name, or pick a team of this organization.')
			return
		}
		const amount = Number(form.amount || 0)
		if (!Number.isFinite(amount) || amount < 0) {
			setError('Enter a valid non-negative amount.')
			return
		}
		const payload = {
			name: form.name.trim().slice(0, 200),
			date: form.date,
			amount,
			status: form.status,
			teamInvolvedId: realTeam ? form.teamChoice : null,
			teamInvolved: realTeam ? null : form.customTeam.trim().slice(0, 200),
		}
		// Only send receiptInvolved when the user touched the receipts
		// (or the record has no legacy names), so an untouched legacy
		// record is left unchanged by the server (doc 11 §2.2).
		if (receiptsTouched || !legacyActive) {
			payload.receiptInvolved = realTeam && chosen.length
				? { receiptIds: chosen.map((row) => row.id) }
				: null
		}
		setBusy(true)
		try {
			let saved
			if (initial?.id) saved = await updateReimbursement(initial.id, payload, ownerId)
			else saved = await createReimbursement({ ...payload, orgId }, ownerId)
			onSave(saved)
		} catch (err) {
			setError(detailText(err))
		} finally {
			setBusy(false)
		}
	}

	return (
		<>
			<Modal open onClose={onClose} title={initial?.id ? 'Edit reimbursement' : 'Add reimbursement'} busy={busy}>
				<form onSubmit={submit} noValidate className="grid gap-4">
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Name {fieldRequired}
						<input
							value={form.name}
							maxLength={200}
							onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
							className={input}
							placeholder="e.g. Kevin — hardware run"
							autoFocus
						/>
					</label>

					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Team {fieldRequired}
						<select
							value={form.teamChoice}
							onChange={(event) => changeTeam(event.target.value)}
							className={input}
						>
							<option value="unset" disabled>Pick a team…</option>
							{teamOptions.map((team) => (
								<option key={team.id} value={team.id}>{team.name}</option>
							))}
						</select>
						{form.teamChoice === 'others' && (
							<input
								value={form.customTeam}
								maxLength={200}
								onChange={(event) => setForm((prev) => ({ ...prev, customTeam: event.target.value }))}
								placeholder="Custom team name"
								className={`${input} mt-1.75`}
							/>
						)}
					</label>

					{realTeam && (
						<div className="grid gap-1.75 text-xs font-bold text-ink">
							Receipts involved {fieldOptional}
							<div className="flex flex-wrap items-center gap-1.5">
								{chosen.length === 0 && !legacyActive && (
									<span className="text-[11px] font-normal text-muted">None chosen yet.</span>
								)}
								{chosen.map((row) => (
									<span
										key={row.id}
										className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold ${row.missing ? 'bg-red-soft text-red-700' : 'bg-blue-soft text-blue'}`}
										title={row.filename}
									>
										{row.missing && '⚠ '}
										{row.filename}
										{row.missing && ` ${MISSING_SUFFIX}`}
										<button
											type="button"
											aria-label={`Remove ${row.filename}`}
											className="opacity-60 hover:opacity-100"
											onClick={() => removeReceipt(row.id)}
										>
											<Icon name="close" size={11} />
										</button>
									</span>
								))}
								<button type="button" className={`${button.secondary} min-h-8 px-2.5 text-xs`} onClick={() => setPickerOpen(true)}>
									<Icon name="receipt" size={13} />
									{chosen.length > 0 ? `Change receipts (${chosen.length})` : 'Choose receipts'}
								</button>
							</div>
							<p className="text-[11px] font-normal text-muted">
								Receipts marked as reimbursed can't have their amount edited afterwards.
							</p>
						</div>
					)}

					{legacyActive && (
						<div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-[11px] leading-[1.55] text-amber-900">
							<strong>Saved before receipts were tracked, so they aren't linked:</strong>{' '}
							{legacyNames.join(', ')}. Choosing receipts replaces them.
						</div>
					)}

					<div className="grid grid-cols-2 gap-4 max-[560px]:grid-cols-1">
						<label className="grid gap-1.75 text-xs font-bold text-ink">
							Amount {fieldOptional}
							<div className="relative">
								<span className="absolute top-1/2 left-3 -translate-y-1/2 text-[13px] font-bold text-muted">RM</span>
								<input
									type="number"
									min="0"
									step="0.01"
									value={form.amount}
									onChange={(event) => setForm((prev) => ({ ...prev, amount: event.target.value }))}
									className={`${input} pl-9`}
								/>
							</div>
						</label>
						<label className="grid gap-1.75 text-xs font-bold text-ink">
							Date
							<input
								type="date"
								value={form.date}
								onChange={(event) => setForm((prev) => ({ ...prev, date: event.target.value }))}
								className={input}
							/>
						</label>
					</div>

					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Status
						<select
							value={form.status}
							onChange={(event) => setForm((prev) => ({ ...prev, status: event.target.value }))}
							className={input}
						>
							<option value="Not reimbursed">Not reimbursed</option>
							<option value="Reimbursed">Reimbursed</option>
						</select>
					</label>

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

			{pickerOpen && (
				<ReceiptPickerModal
					teamId={form.teamChoice}
					selectedIds={chosen.filter((row) => !row.missing).map((row) => row.id)}
					recordId={initial?.id ?? null}
					onClose={() => setPickerOpen(false)}
					onConfirm={(picked) => {
						applyPicked(picked)
						setPickerOpen(false)
					}}
				/>
			)}
		</>
	)
}
