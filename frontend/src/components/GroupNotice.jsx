import Icon from './Icon.jsx'

// Group info strip shown in the receipt preview (doc 07): which group
// the receipt belongs to and how it got there.

export default function GroupNotice({ receipt }) {
	if (!receipt.groupName) return null
	return (
		<div className="flex items-center gap-2 rounded-lg bg-blue-soft px-3.5 py-2.5 text-xs font-bold text-blue">
			<Icon name="folder" size={13} />
			<span className="truncate">
				Belongs to group “{receipt.groupName}”
				{receipt.groupSource === 'manual' ? ' (manual grouping)' : ' (from Drive folders)'}
			</span>
		</div>
	)
}
