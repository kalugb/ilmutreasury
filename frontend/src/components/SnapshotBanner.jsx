import Icon from './Icon.jsx'
import { button } from './button.js'
import { useSnapshotMode } from '../context/SnapshotModeContext.jsx'

// Sticky read-only banner shown whenever a snapshot is being viewed
// (doc 6.3). Everything writeable hides itself while this is up.
export default function SnapshotBanner() {
	const { snapshot, exit } = useSnapshotMode()
	if (!snapshot) return null
	return (
		<div className="sticky top-3 z-10 mb-8 flex flex-wrap items-center gap-4 rounded-[14px] border border-blue bg-blue-soft p-4 shadow-sm max-[820px]:flex-col max-[820px]:items-start">
			<div className="flex size-9 shrink-0 items-center justify-center rounded-[12px] bg-white shadow-sm">
				<Icon name="snapshot" size={18} className="text-blue" />
			</div>
			<div className="min-w-0 flex-1">
				<p className="text-[10px] font-bold tracking-widest uppercase text-blue">
					Viewing snapshot · Read-only
				</p>
				<p className="mt-0.5 text-[15px] font-bold text-ink">{snapshot.name}</p>
				<p className="mt-0.5 text-xs text-muted">
					Saved {snapshot.savedAt} · nothing can be changed until you exit
				</p>
			</div>
			<button type="button" className={button.primary} onClick={exit}>
				Exit snapshot
			</button>
		</div>
	)
}
