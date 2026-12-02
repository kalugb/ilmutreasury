import { useEffect, useState } from 'react'
import Modal, { ConfirmModal } from './Modal.jsx'
import ReceiptEditor from './ReceiptEditor.jsx'
import Icon from './Icon.jsx'
import { button } from './button.js'
import { isUnset } from '../api/receipts.js'

// "Set missing amounts" queue (doc 06 §4.7). The queue is fixed at
// open time; each render resolves the live list so receipts removed
// by a sync drop out.

export default function SetAmountsModal({ open, allReceipts, onClose, onSave, onFillAll, readOnly = false }) {
	const [index, setIndex] = useState(0)
	const [done, setDone] = useState(0)
	const [running, setRunning] = useState(false)
	const [aiConfirm, setAiConfirm] = useState(false)

	// Queue captured once when the modal opens.
	const [captured, setCaptured] = useState(null)
	useEffect(() => {
		/* eslint-disable react-hooks/set-state-in-effect */
		if (open && captured === null) {
			setCaptured(allReceipts.filter(isUnset).map((r) => r.id))
		}
		if (!open && captured !== null) {
			setCaptured(null)
			setIndex(0)
			setDone(0)
		}
		/* eslint-enable react-hooks/set-state-in-effect */
	}, [open, allReceipts, captured])

	const queue = (captured ?? [])
		.map((id) => allReceipts.find((r) => r.id === id))
		.filter(Boolean)
	const current = queue[index]
	const unsetNow = allReceipts.filter(isUnset)

	const advance = () => {
		setIndex((prev) => prev + 1)
	}

	const handleSave = async (patch) => {
		if (patch.receiptAmount == null && patch.label == null && patch.description == null) {
			// Nothing filled behaves like Skip (no PATCH).
			advance()
			return
		}
		await onSave(current, patch)
		setDone((prev) => prev + 1)
		advance()
	}

	if (!open) return null

	const finished = index >= queue.length

	return (
		<Modal
			open
			onClose={onClose}
			title={finished ? 'Missing amounts' : 'Set missing amounts'}
			subtitle={
				finished
					? `${done} of ${queue.length + done} set, ${unsetNow.length} still without an amount`
					: `${queue.length - index} remaining`
			}
			size="2xl"
		>
			{!current ? (
				<div className="grid gap-4">
					<p className="py-8 text-center text-xs text-muted">
						{queue.length === 0
							? 'Every receipt has an amount. Nothing to do.'
							: `${done} of ${queue.length} set, ${unsetNow.length} still without an amount.`}
					</p>
					<div className="flex items-center justify-end gap-3">
						{!readOnly && (
							<button
								type="button"
								className={running ? button.dangerSoft : button.warning}
								onClick={() => setAiConfirm(true)}
								disabled={running || unsetNow.length === 0}
							>
								<Icon name="spark" size={15} />
								Fill all with AI
							</button>
						)}
						<button type="button" className={button.outline} onClick={onClose}>
							Close
						</button>
					</div>
				</div>
			) : (
				<ReceiptEditor
					key={current.id}
					receipt={current}
					readOnly={readOnly}
					onSave={handleSave}
					submitLabel="Save & next"
					notice={
						!readOnly && (
							<div className="flex items-center justify-end">
								{running ? (
									<button type="button" className={button.dangerSoft} onClick={() => setRunning(false)}>
										<Icon name="close" size={15} />
										Cancel AI run
									</button>
								) : (
									<button type="button" className={button.warning} onClick={() => setAiConfirm(true)}>
										<Icon name="spark" size={15} />
										Fill all with AI
									</button>
								)}
							</div>
						)
					}
					actions={
						<button type="button" className={button.quiet} onClick={advance}>
							Skip
						</button>
					}
				/>
			)}

			<ConfirmModal
				open={aiConfirm}
				onClose={() => setAiConfirm(false)}
				onConfirm={async () => {
					setAiConfirm(false)
					setRunning(true)
					try {
						await onFillAll(unsetNow)
					} finally {
						setRunning(false)
					}
				}}
				title="Fill all missing amounts with AI"
				confirmLabel="Start AI run"
				confirmVariant="danger"
			>
				<div className="rounded-lg border border-red-200 bg-red-50 p-4">
					<p className="text-[13px] font-bold text-red-900">AI is not 100% accurate.</p>
					<p className="mt-1 text-xs leading-[1.55] text-red-900">
						It will read every receipt without an amount and save its best guess. You can still edit each one
						afterwards, but check them before reimbursing anyone. Don&rsquo;t reload the page while it runs.
					</p>
				</div>
			</ConfirmModal>
		</Modal>
	)
}
