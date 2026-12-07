import { useCallback, useEffect, useRef, useState } from 'react'
import { PageHeader, Panel, EmptyState, IconTile, input, toolbarControl } from '../components/ui.jsx'
import { fieldRequired, fieldOptional } from '../components/fieldMarks.jsx'
import { button, rowButton } from '../components/button.js'
import Modal from '../components/Modal.jsx'
import Icon from '../components/Icon.jsx'
import useSelectedOrganization from '../hooks/useSelectedOrganization.js'
import { useToast } from '../context/ToastContext.jsx'
import * as teamsApi from '../api/teams.js'
import { listReceipts } from '../api/receipts.js'
import { formatMoney } from '../utils/format.js'

export default function TeamManagement() {
	const selected = useSelectedOrganization()
	const toast = useToast()
	const [teams, setTeams] = useState(null)
	const [usedByTeam, setUsedByTeam] = useState({})
	const [search, setSearch] = useState('')
	const [sortOrder, setSortOrder] = useState('newest')
	const [editing, setEditing] = useState(null)
	const [confirmDelete, setConfirmDelete] = useState(null)

	const load = (orgId) => teamsApi.getTeams(orgId)

	useEffect(() => {
		if (!selected) return
		let cancelled = false
		load(selected.id).then((list) => {
			if (cancelled) return
			setTeams(list)
			// Used spend is derived from receipts; a team without a
			// receipts backend yet counts 0.
			list.forEach((team) => {
				listReceipts(selected.id).then((receipts) => {
					if (cancelled) return
					const used = receipts
						.filter((receipt) => receipt.teamId === team.id && !receipt.duplicate?.excluded)
						.reduce((sum, receipt) => sum + (Number(receipt.amount) || 0), 0)
					setUsedByTeam((prev) => ({ ...prev, [team.id]: used }))
				}).catch(() => {
					if (!cancelled) setUsedByTeam((prev) => ({ ...prev, [team.id]: 0 }))
				})
			})
			const autoEditId = sessionStorage.getItem('autoEditTeamId')
			if (autoEditId) {
				sessionStorage.removeItem('autoEditTeamId')
				const target = list.find((team) => team.id === autoEditId)
				if (target) setEditing(target)
			}
			// Sent from the Organization page's "created" modal to add
			// the first team right away.
			if (sessionStorage.getItem('autoAddTeam') === '1') {
				sessionStorage.removeItem('autoAddTeam')
				if (editing === null) setEditing({ members: [] })
			}
		}).catch((err) => {
			if (cancelled) return
			if (err.response?.status === 403) toast.showError('Not authorized for this organization.')
			// 404 and not-yet-implemented endpoints: empty state, no toast.
			setTeams([])
		})
		return () => {
			cancelled = true
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [selected?.id])

	if (!selected) return null

	const refresh = () => {
		load(selected.id).then(setTeams).catch(() => toast.showError('Could not refresh teams.'))
	}

	const visible = (teams ?? [])
		.filter((team) => team.name.toLowerCase().includes(search.toLowerCase()))
		.slice()
		.sort((a, b) => {
			const at = a.createdAt ? new Date(a.createdAt).getTime() : 0
			const bt = b.createdAt ? new Date(b.createdAt).getTime() : 0
			return sortOrder === 'newest' ? bt - at : at - bt
		})

	const handleSaved = (team, created) => {
		setEditing(null)
		refresh()
		toast.show(`Team "${team.name}" ${created ? 'created' : 'updated'} successfully`)
	}

	return (
		<>
			<PageHeader
				eyebrow={`Finance / Team management - ${selected.orgName}`}
				title="Team management"
				subtitle="Budgets and Drive folders per team. Members can be picked from people in this workspace."
				action={
					<button type="button" className={button.primary} onClick={() => setEditing({ members: [] })}>
						<Icon name="plus" size={15} />
						Add team
					</button>
				}
			/>

			<div className="mb-4 flex items-center gap-3">
				<input
					type="search"
					value={search}
					onChange={(event) => setSearch(event.target.value)}
					placeholder="Search…"
					aria-label="Search teams"
					className={`${toolbarControl} w-56`}
				/>
				<select value={sortOrder} onChange={(event) => setSortOrder(event.target.value)} aria-label="Sort teams" className={toolbarControl}>
					<option value="newest">Sort by time · Newest first</option>
					<option value="oldest">Sort by time · Oldest first</option>
				</select>
			</div>

			{teams === null ? (
				<p className="py-10 text-center text-xs text-muted">Loading teams…</p>
			) : visible.length === 0 ? (
				<EmptyState
					icon="users"
					title={search ? 'No teams match your search.' : 'No teams yet'}
					hint={search ? 'Try a different search.' : 'Add a team to start budgeting and grouping receipts.'}
					action={
						search ? undefined : (
							<button type="button" className={button.primary} onClick={() => setEditing({ members: [] })}>
								<Icon name="plus" size={15} />
								Add team
							</button>
						)
					}
					className="rounded-[14px] border border-dashed border-line"
				/>
			) : (
				<div className="grid gap-3.5">
					{visible.map((team) => {
						const used = usedByTeam[team.id] ?? 0
						const over = team.budget > 0 && used > team.budget
						const percent = team.budget > 0 ? Math.min(Math.round((used / team.budget) * 100), 100) : 0
						return (
							<Panel key={team.id}>
								<div className="flex items-center gap-4 max-[560px]:flex-col max-[560px]:items-start">
									<IconTile icon="users" size={40} iconSize={19} />
									<div className="min-w-0 flex-1">
										<h3 className="font-display text-[18px] tracking-[-0.03em] text-ink">{team.name}</h3>
										<p className="mt-0.5 text-xs text-muted">
											{team.members.length} member{team.members.length === 1 ? '' : 's'} · {selected.orgName}
										</p>
									</div>
									<div className="flex gap-2">
										<button type="button" className={button.secondary} onClick={() => setEditing(team)}>Edit</button>
										<button type="button" className={button.dangerSoft} onClick={() => setConfirmDelete(team)}>Delete</button>
									</div>
								</div>
								<div className="mt-5 grid grid-cols-2 gap-5 border-t border-line pt-5 max-[700px]:grid-cols-1">
									<div>
										<p className="text-[10px] font-bold tracking-[0.06em] uppercase text-muted">Budget used</p>
										<p className="font-display mt-1.5 text-[20px] font-bold text-ink">
											{formatMoney(used)} <span className="text-muted">/ {formatMoney(team.budget)}</span>
										</p>
										<p className={`mt-1 text-xs font-bold ${percent >= 90 ? 'text-red-600' : 'text-blue'}`}>
											{over ? `Over by ${formatMoney(used - team.budget)}` : `${percent}% used`}
										</p>
										<div className="mt-2 h-2 rounded-full bg-paper">
											<div
												className={`h-full rounded-full ${over ? 'bg-red-600' : 'bg-brown'}`}
												style={{ width: `${percent}%` }}
											/>
										</div>
									</div>
									<div>
										<p className="text-[10px] font-bold tracking-[0.06em] uppercase text-muted">Team members</p>
										{team.members.length === 0 ? (
											<p className="mt-2 text-xs text-muted">No members yet - edit to add.</p>
										) : (
											<div className="mt-2 flex flex-wrap gap-1.5">
												{team.members.map((member, index) => (
													<span key={index} className="inline-flex rounded-full bg-paper px-2.5 py-1 text-[11px] font-bold text-ink">
														{member.name} · {member.role}
													</span>
												))}
											</div>
										)}
									</div>
								</div>
							</Panel>
						)
					})}
				</div>
			)}

			{editing !== null && (
				<TeamModal
					key={editing.id ?? 'new'}
					initial={editing}
					orgId={selected.id}
					teams={teams ?? []}
					onClose={() => setEditing(null)}
					onSaved={handleSaved}
				/>
			)}

			{confirmDelete !== null && (
				<ConfirmDeleteTeam
					key={confirmDelete.id}
					team={confirmDelete}
					orgName={selected.orgName}
					onClose={() => setConfirmDelete(null)}
					onDeleted={() => {
						setConfirmDelete(null)
						refresh()
						toast.show(`Team "${confirmDelete.name}" deleted`)
					}}
				/>
			)}
		</>
	)
}

function TeamModal({ initial, orgId, teams, onClose, onSaved }) {
	const [form, setForm] = useState({
		name: initial?.name ?? '',
		budget: initial?.budget ? String(initial.budget) : '',
		folderId: initial?.googleDriveFolderId ?? '',
		members: (initial?.members ?? []).map((member) => ({ ...member })),
	})
	const [users, setUsers] = useState([])
	const [serverError, setServerError] = useState('')
	const [error, setError] = useState('')
	const [busy, setBusy] = useState(false)
	const [folderWarning, setFolderWarning] = useState(false)
	const [confirmAnyway, setConfirmAnyway] = useState(false)
	const created = !initial?.id

	useEffect(() => {
		teamsApi.listUsers().then(setUsers).catch(() => setUsers([]))
	}, [])

	const set = (key) => (event) => setForm((prev) => ({ ...prev, [key]: event.target.value }))

	const addMember = () => setForm((prev) => ({ ...prev, members: [...prev.members, { userId: '', role: 'Member' }] }))
	const setMember = (index, patch) =>
		setForm((prev) => ({
			...prev,
			members: prev.members.map((member, i) => (i === index ? { ...member, ...patch } : member)),
		}))
	const removeMember = (index) =>
		setForm((prev) => ({ ...prev, members: prev.members.filter((_, i) => i !== index) }))

	const resetFolderWarning = () => {
		setFolderWarning(false)
		setConfirmAnyway(false)
	}

	const submit = async (event) => {
		event.preventDefault()
		setError('')
		const name = form.name.trim()
		if (!name) {
			setError('Team name is required.')
			return
		}
		const nameTaken = teams.some(
			(team) => team.id !== initial?.id && team.name.toLowerCase() === name.toLowerCase()
		)
		if (nameTaken) {
			setError('A team with this name already exists.')
			return
		}
		const budget = form.budget === '' ? 0 : Number(form.budget)
		if (Number.isNaN(budget) || budget < 0) {
			setError('Enter a budget of zero or more.')
			return
		}
		const members = form.members.filter((member) => member.userId)
		if (members.some((member) => !member.role?.trim())) {
			setError('Choose a user and role for every member.')
			return
		}
		if (!created && initial?.googleDriveFolderId && form.folderId.trim() && form.folderId.trim() !== initial.googleDriveFolderId) {
			if (!confirmAnyway) {
				const count = await driveReceiptCount(orgId, initial.id)
				if (count === null || count > 0) {
					setFolderWarning(true)
					return
				}
			}
		}
		setBusy(true)
		try {
			const payload = {
				name,
				budget,
				googleDriveFolderId: form.folderId.trim(),
				members: members.map((member) => {
					const user = users.find((entry) => String(entry.id) === String(member.userId))
					return { name: user?.displayName ?? member.name ?? String(member.userId), role: member.role.trim() }
				}),
			}
			const saved = created
				? await teamsApi.createTeam({ ...payload, orgId })
				: await teamsApi.updateTeam(initial.id, payload, orgId)
			onSaved(saved, created)
		} catch (err) {
			const detail = err.response?.data?.detail
			if (err.response?.status === 409) setServerError(detail)
			else setError(detail ?? 'Failed to save team.')
		} finally {
			setBusy(false)
		}
	}

	return (
		<Modal open onClose={onClose} title={created ? 'Add team' : 'Edit team'} size="md" busy={busy}>
			<form onSubmit={submit} noValidate className="grid gap-5">
				<div className="grid grid-cols-[1.2fr_1fr] gap-4 max-[560px]:grid-cols-1">
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Team name {fieldRequired}
						<input value={form.name} onChange={(event) => { set('name')(event); setServerError('') }} className={input} placeholder="e.g. Logistics" autoFocus />
					</label>
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Team budget {fieldOptional}
						<div className="relative">
							<span className="absolute top-1/2 left-3 -translate-y-1/2 text-[13px] font-bold text-muted">RM</span>
							<input type="number" min="0" step="0.01" value={form.budget} onChange={set('budget')} className={`${input} pl-9`} placeholder="0.00" />
						</div>
					</label>
				</div>

				<label className="grid gap-1.75 text-xs font-bold text-ink">
					<span className="flex items-center gap-1.5">
						Google Drive folder ID <span className="text-[10px] font-bold tracking-wide text-blue">Optional but recommended</span>
						<FolderIdHelpIcon />
					</span>
					<span className="text-[11px] font-normal text-muted">
						Receipts synced from this folder are assigned to the team. Find the id in the folder URL, e.g. https://drive.google.com/drive/folders/&lt;id&gt;.
					</span>
					<div className="flex gap-2">
						<input value={form.folderId} onChange={(event) => { set('folderId')(event); resetFolderWarning() }} className={input} placeholder="1AbC…xyz" />
						{form.folderId && (
							<button type="button" className={`${rowButton} h-auto border-red-200 bg-red-50 text-red-700`} onClick={() => { setForm((prev) => ({ ...prev, folderId: '' })); resetFolderWarning() }}>
								Remove
							</button>
						)}
					</div>
				</label>

				<div className="grid gap-2">
					<div className="flex items-center justify-between">
						<p className="text-xs font-bold text-ink">Team members {fieldOptional}</p>
						<button type="button" className={`${button.secondary} min-h-8 px-2.5 text-xs`} onClick={addMember}>
							<Icon name="plus" size={13} />
							Add member
						</button>
					</div>
					{form.members.map((member, index) => (
						<div key={index} className="flex items-center gap-2 rounded-lg border border-line bg-paper p-2.5">
							<select
								value={member.userId ?? ''}
								onChange={(event) => setMember(index, { userId: event.target.value })}
								aria-label="Pick member"
								className={`${toolbarControl} min-w-0 flex-1`}
							>
								<option value="">Pick a person…</option>
								{users.map((user) => (
									<option key={user.id} value={user.id}>{user.displayName}</option>
								))}
							</select>
							<select
								value={['Lead', 'Co-Lead', 'Member'].includes(member.role) ? member.role : 'Custom'}
								onChange={(event) => setMember(index, { role: event.target.value === 'Custom' ? '' : event.target.value })}
								aria-label="Pick role"
								className={`${toolbarControl} w-32`}
							>
								<option>Lead</option>
								<option>Co-Lead</option>
								<option>Member</option>
								<option value="Custom">Custom role</option>
							</select>
							{!['Lead', 'Co-Lead', 'Member'].includes(member.role) && (
								<input
									value={member.role ?? ''}
									onChange={(event) => setMember(index, { role: event.target.value })}
									placeholder="Custom role"
									aria-label="Custom role"
									className={`${toolbarControl} w-28`}
								/>
							)}
							<button type="button" aria-label={`Remove member ${index + 1}`} className="rounded-md p-1.5 text-muted transition-colors hover:text-red-600" onClick={() => removeMember(index)}>
								<Icon name="close" size={13} />
							</button>
						</div>
					))}
					{form.members.length === 0 && <p className="text-xs text-muted">No members assigned yet.</p>}
				</div>

				{folderWarning && (
					<div className="rounded-lg border border-red-200 bg-red-50 p-4">
						<p className="text-[13px] font-bold text-red-900">This changes the Google Drive folder for the team.</p>
						<p className="mt-1 text-xs text-red-900">
							Receipts synced from the old folder will be deleted on the next sync, with their amounts, labels, notes and groups. This can&apos;t be undone. Receipts uploaded by hand stay. Press the button again to save anyway.
						</p>
					</div>
				)}

				{serverError && <p role="alert" className="text-xs font-bold text-red-600">{serverError}</p>}
				{error && !serverError && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}

				<div className="flex justify-end gap-3">
					<button type="button" className={button.outline} onClick={onClose} disabled={busy}>Cancel</button>
					{folderWarning ? (
						<button
							type="button"
							className={button.danger}
							disabled={busy}
							onClick={() => (confirmAnyway ? submit({ preventDefault() {} }) : setConfirmAnyway(true))}
						>
							Save anyway
						</button>
					) : (
						<button type="submit" className={button.primary} disabled={busy}>
							{busy && <Icon name="spinner" size={16} className="animate-spin" />}
							{busy ? 'Saving…' : 'Save team'}
						</button>
					)}
				</div>
			</form>
		</Modal>
	)
}

async function driveReceiptCount(orgId, teamId) {
	try {
		const receipts = await listReceipts(orgId)
		return receipts.filter(
			(receipt) => receipt.teamId === teamId && receipt.source === 'google'
		).length
	} catch {
		return null
	}
}

function ConfirmDeleteTeam({ team, onClose, onDeleted }) {
	const [impact, setImpact] = useState(null)
	const [impactError, setImpactError] = useState(false)
	const [typed, setTyped] = useState('')
	const [busy, setBusy] = useState(false)
	const toast = useToast()

	const loadImpact = useCallback(() => {
		setImpactError(false)
		teamsApi.deleteImpact(team.id, team.orgId).then(setImpact).catch(() => setImpactError(true))
	}, [team.id, team.orgId])

	useEffect(() => {
		const timer = setTimeout(loadImpact, 0)
		return () => clearTimeout(timer)
	}, [loadImpact])

	const remove = async () => {
		setBusy(true)
		try {
			await teamsApi.deleteTeam(team.id, team.orgId, (impact?.records ?? 0) > 0)
			onDeleted()
		} catch (err) {
			toast.showError(err.response?.data?.detail ?? 'Failed to delete team.')
		} finally {
			setBusy(false)
		}
	}

	return (
		<Modal open onClose={onClose} title={`Delete "${team.name}"`} busy={busy}>
			<div className="grid gap-4">
				{impactError ? (
					<div className="rounded-lg border border-red-200 bg-red-50 p-4">
						<p className="text-xs font-bold text-red-900">Couldn&apos;t check what deleting this team would remove.</p>
						<button type="button" className={`${button.secondary} mt-2`} onClick={loadImpact}>Retry</button>
					</div>
				) : impact === null ? (
					<p className="py-4 text-center text-xs text-muted"><Icon name="spinner" size={16} className="animate-spin" /> Checking impact…</p>
				) : (
					<div className="rounded-lg border border-red-200 bg-red-50 p-4">
						<p className="text-[13px] font-bold text-red-900">This cannot be undone.</p>
						<ul className="mt-2 grid gap-1 text-xs text-red-900">
							<li>
								{impact.receipts} receipt{impact.receipts === 1 ? '' : 's'} will be deleted, including uploaded files.
							</li>
							<li>
								{impact.records} reimbursement record{impact.records === 1 ? '' : 's'} will be deleted
								{impact.reimbursedRecords > 0
									? ` (${impact.reimbursedRecords} already reimbursed, totalling ${formatMoney(impact.reimbursedAmount)})`
									: ''}.
							</li>
						</ul>
					</div>
				)}
				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Type the team name to confirm
					<input
						value={typed}
						onChange={(event) => setTyped(event.target.value)}
						className={input}
						placeholder={team.name}
						autoComplete="off"
						aria-invalid={typed.length > 0 && typed !== team.name}
					/>
				</label>
				<div className="flex justify-end gap-3">
					<button type="button" className={button.outline} onClick={onClose} disabled={busy}>Cancel</button>
					<button
						type="button"
						className={button.danger}
						disabled={typed !== team.name || impact === null || impactError || busy}
						onClick={remove}
					>
						{busy && <Icon name="spinner" size={16} className="animate-spin" />}
						{busy ? 'Deleting…' : 'Delete team'}
					</button>
				</div>
			</div>
		</Modal>
	)
}

// Help for the Google Drive folder ID field: a small info icon that
// opens a mini panel (hover or click) with the Drive-connect
// prerequisite, step-by-step instructions, and literal examples.
function FolderIdHelpIcon() {
	const [open, setOpen] = useState(false)
	const hideTimer = useRef(null)

	const show = () => {
		clearTimeout(hideTimer.current)
		setOpen(true)
	}
	const hide = () => {
		hideTimer.current = setTimeout(() => setOpen(false), 150)
	}
	useEffect(() => () => clearTimeout(hideTimer.current), [])

	return (
		<span className="relative inline-flex">
			<button
				type="button"
				aria-label="How to get the Google Drive folder ID"
				aria-expanded={open}
				className="rounded-full p-0.5 text-muted transition-colors hover:text-blue"
				onMouseEnter={show}
				onMouseLeave={hide}
				onFocus={show}
				onBlur={hide}
				onClick={(event) => {
					event.preventDefault()
					setOpen((value) => !value)
				}}
			>
				<Icon name="info" size={14} />
			</button>
			{open && (
				<div
					role="note"
					className="animate-fade-slide absolute top-full right-0 z-20 mt-2 mr-[-120px] w-[440px] max-w-[min(440px,calc(100vw-6rem))] rounded-[12px] border border-line bg-white p-4 text-left shadow-xl"
					onMouseEnter={show}
					onMouseLeave={hide}
				>
					<div className="grid max-h-72 grid-cols-2 gap-4 overflow-y-auto max-[560px]:grid-cols-1">
						<div className="min-w-0">
							<p className="text-xs font-bold text-ink">How to get the folder ID</p>
							<ol className="mt-1 grid gap-1 text-[11px] leading-[1.55] text-muted [list-style:decimal] pl-4">
								<li>Open <code className="rounded bg-paper px-1 font-bold text-ink">drive.google.com</code> and go to the folder you want this team to sync from.</li>
								<li>Copy the URL from the address bar.</li>
								<li>The folder ID is the part after <code className="rounded bg-paper px-1 font-bold text-ink">/folders/</code> — paste that here.</li>
							</ol>
							<p className="mt-2 text-[11px] text-muted">Example</p>
							<p className="mt-0.5 text-[11px] leading-[1.55] text-muted [overflow-wrap:anywhere]">
								URL: <code className="rounded bg-paper px-1 font-bold text-ink [overflow-wrap:anywhere]">https://drive.google.com/drive/folders/1a2B3c4D5e6F7g8H9i0JkLmNoPqRsTuVw</code>
							</p>
							<p className="mt-0.5 text-[11px] leading-[1.55] text-muted [overflow-wrap:anywhere]">
								Folder ID: <code className="rounded bg-paper px-1 font-bold text-ink [overflow-wrap:anywhere]">1a2B3c4D5e6F7g8H9i0JkLmNoPqRsTuVw</code>
							</p>
						</div>
						<div className="min-w-0 border-l border-line pl-4">
							<p className="text-xs font-bold text-ink">How to connect Google Drive</p>
							<ol className="mt-1 grid gap-1 text-[11px] leading-[1.55] text-muted [list-style:decimal] pl-4">
								<li>Open <strong className="font-bold text-ink">Settings</strong> from the sidebar.</li>
								<li>Find the <strong className="font-bold text-ink">Google</strong> card and press <strong className="font-bold text-ink">Connect Google</strong>.</li>
								<li>Sign in with the Google account that owns the folder and allow Drive access.</li>
							</ol>
							<p className="mt-2 text-[11px] leading-[1.55] text-muted">
								The folder must belong to that connected account, or sync will not find it.
							</p>
						</div>
					</div>
				</div>
			)}
		</span>
	)
}
