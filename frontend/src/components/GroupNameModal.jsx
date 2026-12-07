import { useState } from 'react'
import Modal from './Modal.jsx'
import { button } from './button.js'
import { input } from './ui.jsx'
import { fieldRequired } from './fieldMarks.jsx'

// Ask for a group name and apply it to the selected receipts (doc 07
// §4.2). Used for both "Group k receipts" and "Rename group"; mount it
// only while open so each open starts from `initial`.

const FORM_ID = 'group-name-form'

export default function GroupNameModal({
	title,
	initial = '',
	existingNames = [],
	submitLabel = 'Save group',
	busy = false,
	onClose,
	onSubmit,
}) {
	const [name, setName] = useState(initial)
	const [error, setError] = useState('')

	const submit = async () => {
		const trimmed = name.trim()
		if (!trimmed || busy) return
		try {
			await onSubmit(trimmed)
		} catch (err) {
			setError(err?.response?.data?.detail || 'Could not save the group.')
		}
	}

	return (
		<Modal
			open
			onClose={busy ? undefined : onClose}
			title={title}
			size="sm"
			footer={
				<>
					<button type="button" className={button.outline} onClick={onClose} disabled={busy}>
						Cancel
					</button>
					<button
						type="submit"
						form={FORM_ID}
						className={button.primary}
						disabled={!name.trim() || busy}
					>
						{submitLabel}
					</button>
				</>
			}
		>
			<form
				id={FORM_ID}
				onSubmit={(event) => {
					event.preventDefault()
					submit()
				}}
			>
				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Group name {fieldRequired}
					<input
						value={name}
						onChange={(event) => {
							setName(event.target.value)
							setError('')
						}}
						className={input}
						maxLength={80}
						list="receipt-group-names"
						placeholder="e.g. Trip to KL"
						autoFocus
					/>
				</label>
				<datalist id="receipt-group-names">
					{existingNames.map((existing) => (
						<option key={existing} value={existing} />
					))}
				</datalist>
				<p className="mt-2 text-xs text-ink/60">
					Pick an existing name to add to that group. Each receipt keeps its own amount.
				</p>
				{error && <p className="mt-2 text-xs font-bold text-red-600">{error}</p>}
			</form>
		</Modal>
	)
}
