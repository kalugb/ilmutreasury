import { useEffect, useRef, useState } from 'react'
import Modal from './Modal.jsx'
import ZoomableImage from './ZoomableImage.jsx'
import Icon from './Icon.jsx'
import { button } from './button.js'
import { input } from './ui.jsx'
import { receiptsAPI } from '../api/receipts.js'
import { pdfFirstPageToImageUrl } from '../api/pdfPreview.js'
import { scanReceipt } from '../api/agent.js'

const ACCEPT = 'image/*,application/pdf,.xlsx,.xls'

// Upload modal (doc 06 §4.6): file pick with AI scan and duplicate
// pre-check, PDF first-page preview, required name + amount.

export default function AddReceiptModal({ open, onClose, onUpload, scanContext }) {
	const [file, setFile] = useState(null)
	const [previewUrl, setPreviewUrl] = useState('')
	const [previewError, setPreviewError] = useState('')
	const [form, setForm] = useState({ name: '', amount: '', description: '' })
	const [error, setError] = useState('')
	const [duplicate, setDuplicate] = useState(null)
	const [busy, setBusy] = useState(false)
	const [scanning, setScanning] = useState(false)
	const pickedRef = useRef(0)

	useEffect(
		() => () => {
			if (previewUrl) URL.revokeObjectURL(previewUrl)
		},
		[previewUrl],
	)

	const resetPreview = () => {
		if (previewUrl) URL.revokeObjectURL(previewUrl)
		setPreviewUrl('')
		setPreviewError('')
	}

	const onFile = async (event) => {
		const picked = event.target.files?.[0] ?? null
		const pickId = ++pickedRef.current
		setFile(picked)
		setDuplicate(null)
		setError('')
		resetPreview()
		if (!picked) return
		if (picked.type.startsWith('image/')) {
			setPreviewUrl(URL.createObjectURL(picked))
		} else if (picked.type === 'application/pdf') {
			try {
				const url = await pdfFirstPageToImageUrl(picked)
				if (pickedRef.current === pickId) setPreviewUrl(url)
			} catch {
				setPreviewError('Could not render a preview of this PDF. You can still upload it.')
			}
		}
		if (scanContext?.teamId) {
			try {
				await receiptsAPI.checkDuplicate(scanContext.teamId, picked)
			} catch (err) {
				if (pickedRef.current === pickId && err?.response?.status === 409) {
					const detail = err.response.data?.detail
					if (detail?.code === 'duplicate_receipt') {
						setDuplicate(detail)
					}
				}
			}
		}
	}

	const scan = async () => {
		if (!file) return
		setScanning(true)
		setError('')
		try {
			const result = await scanReceipt(file, scanContext)
			let filled = 0
			setForm((prev) => {
				const next = { ...prev }
				if (!next.name && result.receiptName) {
					next.name = result.receiptName
					filled += 1
				}
				if (next.amount === '' && result.receiptAmount != null) {
					next.amount = String(result.receiptAmount)
					filled += 1
				}
				if (!next.description && result.description) {
					next.description = result.description
					filled += 1
				}
				return next
			})
			setError(
				filled > 0
					? `AI filled ${filled} field${filled === 1 ? '' : 's'}. Please review before saving.`
					: 'AI found nothing new to fill in.',
			)
		} catch {
			setError('Could not scan this receipt.')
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
		if (!form.name.trim()) {
			setError('Enter a receipt name.')
			return
		}
		if (form.amount === '' || Number(form.amount) < 0 || Number.isNaN(Number(form.amount))) {
			setError('Enter a valid non-negative amount.')
			return
		}
		const formData = new FormData()
		formData.append('file', file)
		formData.append('receiptName', form.name.trim())
		formData.append('receiptAmount', form.amount)
		if (form.description.trim()) formData.append('description', form.description.trim())
		setBusy(true)
		setError('')
		try {
			await onUpload(formData)
		} catch (err) {
			if (err?.response?.status === 409) {
				const detail = err.response.data?.detail
				if (detail?.code === 'duplicate_receipt') setDuplicate(detail)
				else setError(typeof detail === 'string' ? detail : 'Upload failed. Check the file type and try again.')
			} else {
				setError('Upload failed. Check the file type and try again.')
			}
		} finally {
			setBusy(false)
		}
	}

	if (!open) return null

	return (
		<Modal open onClose={onClose} title="Add receipt" subtitle="Upload an image, PDF or Excel file. AI can read the details before you save." size="lg" busy={busy}>
			<div className="grid gap-6 min-[720px]:grid-cols-2">
				<div className="grid content-start gap-4">
					<input
						type="file"
						accept={ACCEPT}
						onChange={onFile}
						className="w-full text-xs file:inline-flex file:cursor-pointer file:rounded-[7px] file:border-0 file:bg-blue-soft file:px-3 file:py-2 file:text-[13px] file:font-bold file:text-blue"
						aria-label="Choose a receipt file"
					/>
					<button
						type="button"
						className={button.secondary}
						onClick={scan}
						disabled={!file || scanning || Boolean(duplicate)}
					>
						{scanning ? <Icon name="spinner" size={15} className="animate-spin" /> : <Icon name="spark" size={15} />}
						{scanning ? 'Scanning…' : 'Scan with AI'}
					</button>
					{previewUrl ? (
						<ZoomableImage src={previewUrl} alt={file?.name ?? ''} heightClass="h-[38vh]" />
					) : previewError ? (
						<div className="flex h-[38vh] flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-line px-6 text-center">
							<Icon name="receipt" size={32} className="text-muted opacity-40" />
							<p className="text-xs text-muted">{previewError}</p>
						</div>
					) : file ? (
						<div className="flex h-[38vh] flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-line px-6 text-center">
							<Icon name="receipt" size={32} className="text-muted opacity-40" />
							<p className="text-xs text-muted">No preview for {file.name}.</p>
						</div>
					) : (
						<div className="flex h-[38vh] flex-col items-center justify-center rounded-[14px] border border-dashed border-line text-center">
							<Icon name="receipt" size={32} className="text-muted opacity-40" />
							<p className="mt-3 text-xs text-muted">Choose a file to preview it here.</p>
						</div>
					)}
					{duplicate && (
						<div
							className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-700"
							role="alert"
						>
							<Icon name="insight" size={14} />
							{`This file is already a receipt ("${duplicate.receiptName}"). It can't be added again.`}
						</div>
					)}
				</div>

				<form onSubmit={submit} noValidate className="grid content-start gap-4">
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Receipt name
						<input
							value={form.name}
							onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
							className={input}
							disabled={busy}
						/>
					</label>
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Amount
						<div className="relative">
							<span className="absolute top-1/2 left-3 -translate-y-1/2 text-[13px] font-bold text-muted">RM</span>
							<input
								type="number"
								min="0"
								step="0.01"
								value={form.amount}
								onChange={(event) => setForm((prev) => ({ ...prev, amount: event.target.value }))}
								className={`${input} pl-9`}
								placeholder="0.00"
								disabled={busy}
							/>
						</div>
					</label>
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Description (optional)
						<textarea
							value={form.description}
							onChange={(event) => setForm((prev) => ({ ...prev, description: event.target.value }))}
							className="min-h-24 rounded-lg border border-line bg-white px-3 py-2 text-[13px] font-normal text-ink outline-none transition-[border-color,box-shadow] focus:border-blue focus:shadow-[0_0_0_3px_var(--color-blue-ring)]"
							disabled={busy}
						/>
					</label>
					{error && (
						<p role="alert" className={`text-xs font-bold ${error.startsWith('AI filled') ? 'text-brown' : 'text-red-600'}`}>
							{error}
						</p>
					)}
					<div className="flex justify-end gap-3">
						<button type="button" className={button.outline} onClick={onClose} disabled={busy}>
							Cancel
						</button>
						<button type="submit" className={button.primary} disabled={busy || Boolean(duplicate)}>
							{busy && <Icon name="spinner" size={16} className="animate-spin" />}
							{busy ? 'Adding…' : 'Add receipt'}
						</button>
					</div>
				</form>
			</div>
		</Modal>
	)
}
