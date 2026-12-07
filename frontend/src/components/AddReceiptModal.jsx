import { useEffect, useRef, useState } from 'react'
import Modal from './Modal.jsx'
import ZoomableImage from './ZoomableImage.jsx'
import Icon from './Icon.jsx'
import { button } from './button.js'
import { input } from './ui.jsx'
import { fieldRequired } from './fieldMarks.jsx'
import { receiptsAPI } from '../api/receipts.js'
import { pdfFirstPageToImageUrl } from '../api/pdfPreview.js'
import { scanReceipt } from '../api/agent.js'

const ACCEPT = 'image/*,application/pdf,.xlsx,.xls'

const EXCEL_TYPES = [
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	'application/vnd.ms-excel',
]

const isImageFile = (file) => file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(file.name)

const isPdfFile = (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name)

const isAcceptedFile = (file) => isImageFile(file) || isPdfFile(file) || EXCEL_TYPES.includes(file.type) || /\.(xlsx|xls)$/i.test(file.name)

// Folder picks: only files directly inside the chosen root are kept
// ("root/file.png" → 2 path segments); nested subfolders are ignored.
const isDirectChild = (file) => {
	const rel = file.webkitRelativePath
	if (!rel) return true
	return rel.split('/').filter(Boolean).length <= 2
}

const nameWithoutExt = (filename) => filename.replace(/\.[^.]+$/, '')

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

const validateRow = (row) => {
	if (!row.name.trim()) return 'Enter a receipt name.'
	if (row.amount === '' || Number.isNaN(Number(row.amount)) || Number(row.amount) < 0) {
		return 'Enter a valid non-negative amount.'
	}
	return ''
}

// Upload modal (doc 06 §4.6) with batch support: pick one or many receipt
// files (or a whole folder — subfolders are ignored). The left column
// lists the picked files with a preview of the selected one; the form on
// the right edits the selected file. One submit uploads every file.

export default function AddReceiptModal({ open, onClose, onUpload, onComplete, scanContext }) {
	const [rows, setRows] = useState([])
	const [activeId, setActiveId] = useState(null)
	const [notice, setNotice] = useState('')
	const [error, setError] = useState('')
	const [busy, setBusy] = useState(false)
	const [scanning, setScanning] = useState(false)
	const [pdfError, setPdfError] = useState('')
	const uidRef = useRef(0)
	const folderRef = useRef(null)
	const urlsRef = useRef([])

	const activeRow = rows.find((r) => r.id === activeId) ?? null

	useEffect(() => {
		// React doesn't know the non-standard directory-picker attribute.
		if (folderRef.current) folderRef.current.setAttribute('webkitdirectory', '')
	}, [])

	useEffect(
		() => () => {
			urlsRef.current.forEach((url) => URL.revokeObjectURL(url))
			urlsRef.current = []
		},
		[],
	)

	const patchRow = (id, patch) => {
		setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)))
	}

	const onPick = (event, { fromFolder = false } = {}) => {
		const picked = Array.from(event.target.files ?? [])
		event.target.value = ''
		const accepted = picked.filter(isAcceptedFile)
		const direct = fromFolder ? accepted.filter(isDirectChild) : accepted
		const nested = fromFolder ? accepted.length - direct.length : 0
		const unsupported = picked.length - accepted.length
		const parts = []
		if (unsupported > 0) parts.push(`Skipped ${plural(unsupported, 'unsupported file')}.`)
		if (nested > 0) parts.push(`Ignored ${plural(nested, 'file')} in subfolders.`)
		setNotice(parts.join(' '))
		if (direct.length === 0) return
		const added = direct.map((file) => {
			// Image previews are cheap object URLs made up front; PDF pages
			// are rasterized on demand when the file becomes the selected one.
			const previewUrl = isImageFile(file) ? URL.createObjectURL(file) : ''
			if (previewUrl) urlsRef.current.push(previewUrl)
			return {
				id: ++uidRef.current,
				file,
				name: nameWithoutExt(file.name),
				amount: '0',
				description: '',
				status: scanContext?.teamId ? 'checking' : 'ready',
				error: '',
				hint: '',
				duplicateName: '',
				previewUrl,
			}
		})
		setRows((prev) => [...prev, ...added])
		setActiveId(added[0].id)
		setError('')
		if (!scanContext?.teamId) return
		;(async () => {
			for (const row of added) {
				try {
					await receiptsAPI.checkDuplicate(scanContext.teamId, row.file)
				} catch (err) {
					const detail = err?.response?.status === 409 ? err.response.data?.detail : null
					if (detail?.code === 'duplicate_receipt') {
						patchRow(row.id, { status: 'duplicate', duplicateName: detail.receiptName })
					}
				}
				setRows((prev) =>
					prev.map((r) => (r.id === row.id && r.status === 'checking' ? { ...r, status: 'ready' } : r)),
				)
			}
		})()
	}

	// Selecting a PDF rasterizes its first page once and caches it on the
	// row; images already carry an object URL from pick time.
	useEffect(() => {
		const row = activeRow
		if (!row || row.previewUrl || !isPdfFile(row.file)) return undefined
		let cancelled = false
		;(async () => {
			try {
				const url = await pdfFirstPageToImageUrl(row.file)
				if (cancelled) {
					URL.revokeObjectURL(url)
					return
				}
				urlsRef.current.push(url)
				patchRow(row.id, { previewUrl: url })
			} catch {
				if (!cancelled) setPdfError('Could not render a preview of this PDF. You can still upload it.')
			}
		})()
		return () => {
			cancelled = true
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [activeId])

	const removeRow = (id) => {
		const row = rows.find((r) => r.id === id)
		if (row?.previewUrl) URL.revokeObjectURL(row.previewUrl)
		setRows((prev) => prev.filter((r) => r.id !== id))
		if (activeId === id) {
			const next = rows.find((r) => r.id !== id)
			setActiveId(next?.id ?? null)
		}
	}

	const scan = async () => {
		if (!activeRow) return
		setScanning(true)
		setError('')
		try {
			const result = await scanReceipt(activeRow.file, scanContext)
			let filled = 0
			const patch = {}
			if (!activeRow.name && result.receiptName) {
				patch.name = result.receiptName
				filled += 1
			}
			if (activeRow.amount === '' && result.receiptAmount != null) {
				patch.amount = String(result.receiptAmount)
				filled += 1
			}
			if (!activeRow.description && result.description) {
				patch.description = result.description
				filled += 1
			}
			patchRow(activeRow.id, patch)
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
		const pending = rows.filter((r) => r.status === 'ready' || r.status === 'error')
		if (pending.length === 0) {
			setError('Choose a file first.')
			return
		}
		const validated = pending.map((r) => ({ ...r, error: validateRow(r) }))
		if (validated.some((r) => r.error)) {
			setRows((prev) =>
				prev.map((r) => {
					const match = validated.find((v) => v.id === r.id)
					return match ? { ...r, error: match.error } : r
				}),
			)
			setError('Some receipts need a name or a valid amount before uploading.')
			return
		}
		setBusy(true)
		setError('')
		let uploaded = 0
		let failed = 0
		for (const row of pending) {
			patchRow(row.id, { status: 'uploading', error: '', hint: '' })
			const formData = new FormData()
			formData.append('file', row.file)
			formData.append('receiptName', row.name.trim())
			formData.append('receiptAmount', row.amount)
			if (row.description.trim()) formData.append('description', row.description.trim())
			try {
				await onUpload(formData)
				uploaded += 1
				patchRow(row.id, { status: 'done' })
			} catch (err) {
				const detail = err?.response?.status === 409 ? err.response.data?.detail : null
				if (detail?.code === 'duplicate_receipt') {
					patchRow(row.id, { status: 'duplicate', duplicateName: detail.receiptName })
				} else {
					failed += 1
					patchRow(row.id, {
						status: 'error',
						error: typeof detail === 'string' && detail ? detail : 'Upload failed. Check the file type and try again.',
					})
				}
			}
		}
		setBusy(false)
		onComplete?.({ uploaded, failed, attempted: pending.length })
		if (uploaded === pending.length && uploaded > 0) onClose()
		else if (uploaded < pending.length) setError('Some receipts could not be uploaded. Fix them and try again.')
	}

	if (!open) return null

	const uploadable = rows.filter((r) => r.status === 'ready' || r.status === 'error').length
	const checking = rows.some((r) => r.status === 'checking')
	const activeDuplicate = activeRow?.status === 'duplicate'
	const formLocked = busy || !activeRow || activeRow.status === 'done' || activeRow.status === 'uploading' || activeDuplicate

	return (
		<Modal
			open
			onClose={onClose}
			title="Add receipt"
			subtitle="Upload images, PDFs or Excel files. Pick several files or a folder — AI can read the details before you save."
			size="lg"
			busy={busy}
		>
			<div className="grid gap-6 min-[720px]:grid-cols-2">
				<div className="grid content-start gap-4">
					<div className="flex flex-wrap items-center gap-3">
						<label className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-blue-soft bg-blue-soft px-3.75 py-2.5 text-[13px] font-bold text-blue transition-[transform,background-color] duration-200 ease-out hover:-translate-y-0.25 focus-within:outline-[3px] focus-within:outline-blue-ring focus-within:outline-offset-2">
							<Icon name="plus" size={15} />
							Choose files
							<input
								type="file"
								accept={ACCEPT}
								multiple
								className="sr-only"
								tabIndex={-1}
								aria-hidden="true"
								onChange={(event) => onPick(event)}
							/>
						</label>
						<button
							type="button"
							className={button.outline}
							onClick={() => folderRef.current?.click()}
							disabled={busy}
						>
							<Icon name="folder" size={15} />
							Choose folder
						</button>
						<input
							ref={folderRef}
							type="file"
							className="hidden"
							tabIndex={-1}
							aria-hidden="true"
							onChange={(event) => onPick(event, { fromFolder: true })}
						/>
					</div>
					{notice && <p className="text-xs font-bold text-brown">{notice}</p>}
					{rows.length > 0 && (
						<ul className="grid max-h-44 gap-1.5 overflow-y-auto pr-1">
							{rows.map((row) => {
								const isActive = row.id === activeId
								return (
									<li key={row.id}>
										<div
											className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition-colors ${
												isActive ? 'border-blue bg-blue-soft/40 text-ink' : 'border-line bg-white text-ink'
											}`}
										>
											<button
												type="button"
												className="flex min-w-0 flex-1 items-center gap-2 text-left"
												onClick={() => {
													setActiveId(row.id)
													setPdfError('')
												}}
												disabled={busy}
											>
												<span className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-md border border-line bg-paper">
													{row.previewUrl ? (
														<img src={row.previewUrl} alt="" className="h-full w-full object-cover" />
													) : (
														<Icon name={isPdfFile(row.file) ? 'receipt' : 'summary'} size={13} className="text-muted" />
													)}
												</span>
												<span className="truncate">{row.name || row.file.name}</span>
												{row.status === 'checking' && (
													<span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-muted">
														<Icon name="spinner" size={12} className="animate-spin" />
														Checking…
													</span>
												)}
												{row.status === 'uploading' && (
													<span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-blue">
														<Icon name="spinner" size={12} className="animate-spin" />
														Uploading…
													</span>
												)}
												{row.status === 'done' && (
													<span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-green-700">
														<Icon name="check" size={12} />
														Uploaded
													</span>
												)}
												{row.status === 'duplicate' && (
													<span className="ml-auto shrink-0 text-[11px] font-bold text-red-600">Duplicate</span>
												)}
												{row.error && (
													<span className="ml-auto shrink-0 text-[11px] font-bold text-red-600" title={row.error}>
														<Icon name="insight" size={12} />
													</span>
												)}
											</button>
											<button
												type="button"
												className="shrink-0 text-muted transition-colors hover:text-ink focus-visible:outline-[3px] focus-visible:outline-blue-ring focus-visible:outline-offset-2"
												onClick={() => removeRow(row.id)}
												disabled={busy || row.status === 'uploading'}
												title="Remove"
												aria-label={`Remove ${row.file.name}`}
											>
												<Icon name="close" size={13} />
											</button>
										</div>
										{row.error && isActive && (
											<p role="alert" className="mt-1 pl-2.5 text-[11px] font-bold text-red-600">
												{row.error}
											</p>
										)}
									</li>
								)
							})}
						</ul>
					)}
					<button
						type="button"
						className={button.secondary}
						onClick={scan}
						disabled={!activeRow || scanning || activeDuplicate || busy}
					>
						{scanning ? <Icon name="spinner" size={15} className="animate-spin" /> : <Icon name="spark" size={15} />}
						{scanning ? 'Scanning…' : 'Scan with AI'}
					</button>
					{activeRow?.previewUrl ? (
						<ZoomableImage src={activeRow.previewUrl} alt={activeRow.file.name} heightClass="h-[38vh]" />
					) : pdfError ? (
						<div className="flex h-[38vh] flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-line px-6 text-center">
							<Icon name="receipt" size={32} className="text-muted opacity-40" />
							<p className="text-xs text-muted">{pdfError}</p>
						</div>
					) : activeRow ? (
						<div className="flex h-[38vh] flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-line px-6 text-center">
							<Icon name="spinner" size={22} className="animate-spin text-muted" />
							<p className="text-xs text-muted">Rendering preview of {activeRow.file.name}…</p>
						</div>
					) : (
						<div className="flex h-[38vh] flex-col items-center justify-center rounded-[14px] border border-dashed border-line text-center">
							<Icon name="receipt" size={32} className="text-muted opacity-40" />
							<p className="mt-3 text-xs text-muted">Choose a file to preview it here.</p>
						</div>
					)}
					{activeDuplicate && (
						<div
							className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-700"
							role="alert"
						>
							<Icon name="insight" size={14} />
							{`This file is already a receipt ("${activeRow.duplicateName}"). It can't be added again.`}
						</div>
					)}
				</div>

				<form onSubmit={submit} noValidate className="grid content-start gap-4">
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Receipt name {fieldRequired}
						<input
							value={activeRow?.name ?? ''}
							onChange={(event) => activeRow && patchRow(activeRow.id, { name: event.target.value })}
							className={input}
							disabled={formLocked}
						/>
					</label>
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Amount {fieldRequired}
						<div className="relative">
							<span className="absolute top-1/2 left-3 -translate-y-1/2 text-[13px] font-bold text-muted">RM</span>
							<input
								type="number"
								min="0"
								step="0.01"
								value={activeRow?.amount ?? ''}
								onChange={(event) => activeRow && patchRow(activeRow.id, { amount: event.target.value })}
								className={`${input} pl-9`}
								placeholder="0.00"
								disabled={formLocked}
							/>
						</div>
					</label>
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Description (optional)
						<textarea
							value={activeRow?.description ?? ''}
							onChange={(event) => activeRow && patchRow(activeRow.id, { description: event.target.value })}
							className="min-h-24 rounded-lg border border-line bg-white px-3 py-2 text-[13px] font-normal text-ink outline-none transition-[border-color,box-shadow] focus:border-blue focus:shadow-[0_0_0_3px_var(--color-blue-ring)]"
							disabled={formLocked}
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
						<button type="submit" className={button.primary} disabled={busy || checking || uploadable === 0}>
							{busy && <Icon name="spinner" size={16} className="animate-spin" />}
							{busy
								? 'Adding…'
								: uploadable === 1
									? 'Add receipt'
									: `Add ${uploadable} receipts`}
						</button>
					</div>
				</form>
			</div>
		</Modal>
	)
}
