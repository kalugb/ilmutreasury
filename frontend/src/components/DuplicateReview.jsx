import Icon from './Icon.jsx'
import { button } from './button.js'

// Duplicate review panel (doc 08): shows the pending decision, the
// original it matches (`receipt.duplicate.of`), and the two actions.

export default function DuplicateReview({ duplicate, onReview, disabled }) {
	if (!duplicate || duplicate.status === 'dismissed') return null
	const of = duplicate.of

	if (duplicate.status === 'confirmed') {
		return (
			<div className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-700">
				<span className="flex items-center gap-1.5">
					<Icon name="insight" size={14} />
					Marked as a duplicate. It no longer counts in totals.
				</span>
				<button type="button" className={button.quiet} onClick={() => onReview('dismissed')} disabled={disabled}>
					Not a duplicate
				</button>
			</div>
		)
	}

	return (
		<div className="rounded-lg border border-line bg-brown-soft p-4">
			<p className="text-[13px] font-bold text-brown">
				{of
					? `Possible duplicate of “${of.receiptName}” (${of.reimbursement ? of.reimbursement.status : 'not in a record'}).`
					: 'This file matches another receipt.'}
			</p>
			<div className="mt-3 flex gap-2">
				<button type="button" className={button.secondary} onClick={() => onReview('dismissed')} disabled={disabled}>
					Not a duplicate
				</button>
				<button type="button" className={button.warning} onClick={() => onReview('confirmed')} disabled={disabled}>
					It is a duplicate
				</button>
			</div>
		</div>
	)
}
