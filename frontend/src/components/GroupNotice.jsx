import Icon from './Icon.jsx'

// Group info strip in the receipt preview (doc 07 §4.2): which group
// the receipt belongs to, how it got there, and (unless read-only) the
// group actions: rename, remove this receipt, ungroup all.

const linkClass = 'font-bold underline underline-offset-2'

export default function GroupNotice({
	receipt,
	count = 1,
	readOnly = false,
	onRename,
	onRemove,
	onUngroupAll,
}) {
	if (!receipt.groupName) return null
	return (
		<div className="rounded-lg bg-blue-soft px-3.5 py-2.5 text-xs font-bold text-blue">
			<p className="flex items-center gap-2">
				<Icon name="folder" size={13} />
				<span className="truncate">
					Group: {receipt.groupName} · {count} receipt{count === 1 ? '' : 's'}
					{receipt.groupSource === 'folder' && ' · from a Drive folder'}
				</span>
			</p>
			{!readOnly && (
				<p className="mt-1 flex flex-wrap items-center gap-3 pl-[21px]">
					<button type="button" className={linkClass} onClick={onRename}>
						Rename group
					</button>
					<button type="button" className={linkClass} onClick={onRemove}>
						Remove from group
					</button>
					{count > 1 && (
						<button type="button" className={linkClass} onClick={onUngroupAll}>
							Ungroup all
						</button>
					)}
				</p>
			)}
		</div>
	)
}
