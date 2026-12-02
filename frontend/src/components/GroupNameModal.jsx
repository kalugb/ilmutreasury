import { useState } from 'react'
import Modal from './Modal.jsx'
import { button } from './button.js'
import { input } from './ui.jsx'

// Ask for a group name and create the group for the selected receipts.

export default function GroupNameModal({ selectedCount, onClose, onConfirm }) {
	const [name, setName] = useState('')

	return (
		<Modal
			open
			onClose={onClose}
			title="Group receipts"
			subtitle={
				selectedCount > 0
					? `${selectedCount} receipts will share a label and budget line.`
					: 'Give the group a name.'
			}
			size="sm"
			footer={
				<>
					<button type="button" className={button.outline} onClick={onClose}>
						Cancel
					</button>
					<button
						type="button"
						className={button.primary}
						disabled={!name.trim()}
						onClick={() => onConfirm(name.trim())}
					>
						Create group
					</button>
				</>
			}
		>
			<form
				onSubmit={(event) => {
					event.preventDefault()
					if (name.trim()) onConfirm(name.trim())
				}}
			>
				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Group name
					<input
						value={name}
						onChange={(event) => setName(event.target.value)}
						className={input}
						placeholder="e.g. Ad campaign — October"
						autoFocus
					/>
				</label>
			</form>
		</Modal>
	)
}
