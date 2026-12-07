import { useEffect, useState } from 'react'
import Modal from './Modal.jsx'
import Icon from './Icon.jsx'
import ZoomableImage from './ZoomableImage.jsx'
import { button } from './button.js'
import { input } from './ui.jsx'
import { fieldRequired, fieldOptional } from './fieldMarks.jsx'
import { create, update, detailText } from '../api/cashin.js'

const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const IMAGE_TOO_LARGE = 'The proof image is larger than 10 MB.'

// Add/edit cash in (doc 10 §2.6). Mounted only while open, so every
// open starts with fresh state. Sends multipart FormData; `orgId` is
// appended here on create (doc 10 §6). Errors keep the modal open.
export default function AddCashInModal({ initial, orgId, ownerId, onClose, onSaved }) {
	const [form, setForm] = useState({
		name: initial?.name ?? '',
		source: initial?.source ?? '',
		amount: initial?.amount != null ? String(initial.amount) : '',
		date: initial?.date ?? new Date().toISOString().slice(0, 10),
	})
	// null = no proof; {existing: true} keeps the stored image; a File
	// replaces it. `removed` marks Remove-image-with-Undo (doc 10 §2.6).
	const [file, setFile] = useState(
		initial?.hasImage ? { name: initial.imageMetadata?.fileName ?? 'proof', existing: true } : null,
	)
	const [removed, setRemoved] = useState(false)
	const [error, setError] = useState('')
	const [busy, setBusy] = useState(false)
	const [objectUrl, setObjectUrl] = useState(null)

	const set = (key) => (event) => setForm((prev) => ({ ...prev, [key]: event.target.value }))

	// Object URLs are created on pick and revoked on change/unmount
	// so previews never leak.
	useEffect(() => () => {
		if (objectUrl) URL.revokeObjectURL(objectUrl)
	}, [objectUrl])

	const pickFile = (picked) => {
		setError('')
		if (picked && picked.size > MAX_IMAGE_BYTES) {
			setError(IMAGE_TOO_LARGE)
			return
		}
		if (objectUrl) URL.revokeObjectURL(objectUrl)
		setObjectUrl(picked ? URL.createObjectURL(picked) : null)
		setRemoved(false)
		setFile(picked ?? null)
	}

	const submit = async (event) => {
		event.preventDefault()
		if (!form.name.trim()) {
			setError('Give the record a name.')
			return
		}
		if (!form.source.trim()) {
			setError('Give the record a source.')
			return
		}
		setBusy(true)
		try {
			const formData = new FormData()
			formData.append('name', form.name.trim())
			formData.append('source', form.source.trim())
			formData.append('amount', String(Number(form.amount || 0)))
			formData.append('date', form.date)
			if (file && !file.existing) formData.append('file', file)
			if (initial?.id && removed && !file) formData.append('removeImage', 'true')
			if (initial?.id) await update(initial.id, formData, ownerId)
			else {
				formData.append('orgId', orgId)
				await create(formData, ownerId)
			}
			onSaved()
		} catch (err) {
			setError(detailText(err))
		} finally {
			setBusy(false)
		}
	}

	return (
		<Modal open onClose={onClose} title={initial?.id ? 'Edit cash in' : 'Add cash in'} busy={busy}>
			<form onSubmit={submit} noValidate className="grid gap-4">
				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Name {fieldRequired}
					<input value={form.name} onChange={set('name')} maxLength={200} className={input} placeholder="e.g. Sponsorship — TechCorp" autoFocus />
				</label>
				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Source {fieldRequired}
					<input value={form.source} onChange={set('source')} maxLength={200} className={input} placeholder="e.g. Sponsor, Bursary, Members" />
				</label>
				<div className="grid grid-cols-2 gap-4 max-[560px]:grid-cols-1">
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Amount {fieldOptional}
						<div className="relative">
							<span className="absolute top-1/2 left-3 -translate-y-1/2 text-[13px] font-bold text-muted">RM</span>
							<input type="number" min="0" step="0.01" value={form.amount} onChange={set('amount')} className={`${input} pl-9`} />
						</div>
					</label>
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Date
						<input type="date" value={form.date} onChange={set('date')} className={input} />
					</label>
				</div>

				<div className="grid gap-1.75 text-xs font-bold text-ink">
					Proof image {fieldOptional}
					<span className="text-[11px] font-normal text-muted">PNG, JPEG, WebP or GIF, up to 10 MB. Stored privately.</span>
					<input
						type="file"
						accept="image/png,image/jpeg,image/webp,image/gif"
						onChange={(event) => pickFile(event.target.files?.[0] ?? null)}
						className="w-full text-xs file:cursor-pointer file:rounded-[7px] file:border-0 file:bg-blue-soft file:px-3 file:py-2 file:text-[13px] file:font-bold file:text-blue"
						aria-label="Choose proof image"
					/>
				</div>
				{(file || (initial?.id && removed)) && (
					<div className="grid gap-2">
						{file?.existing ? (
							<ZoomableImage key={initial.id} src={initial.imageUrl} alt="Proof preview" heightClass="h-40" />
						) : objectUrl && file ? (
							<ZoomableImage key={objectUrl} src={objectUrl} alt="Proof preview" heightClass="h-40" />
						) : (
							<p className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-xs text-muted">
								The proof image will be removed when you save.
							</p>
						)}
						{initial?.id && (
							<div className="flex items-center gap-3">
								<button
									type="button"
									className="text-xs font-bold text-red-600 underline underline-offset-2"
									onClick={() => {
										setRemoved(true)
										setFile(null)
									}}
								>
									Remove image
								</button>
								{removed && (
									<button
										type="button"
										className="text-xs font-bold text-blue underline underline-offset-2"
										onClick={() => {
											setFile({ name: initial.imageMetadata?.fileName ?? 'proof', existing: true })
											setRemoved(false)
										}}
									>
										Undo
									</button>
								)}
							</div>
						)}
					</div>
				)}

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
	)
}
