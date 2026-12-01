import { useEffect, useState } from 'react'
import { PageHeader, Panel, PanelHead, EmptyState, IconTile, input, toolbarControl } from '../components/ui.jsx'
import { button, rowButton } from '../components/button.js'
import Modal from '../components/Modal.jsx'
import Icon from '../components/Icon.jsx'
import { useSelectedOrganization } from '../context/OrganizationContext.jsx'
import { useToast } from '../context/ToastContext.jsx'
import { useSnapshotMode } from '../context/SnapshotModeContext.jsx'
import * as teamsApi from '../api/teams.js'
import { formatMoney } from '../utils/format.js'

export default function TeamManagement() {
	const { selected } = useSelectedOrganization()
	const { isSnapshotMode } = useSnapshotMode()
	const toast = useToast()
	const [teams, setTeams] = useState(null)
	const [search, setSearch] = useState('')
	const [sortOrder, setSortOrder] = useState('newest')
	const [editing, setEditing] = useState(null)
	const [confirmDelete, setConfirmDelete] = useState(null)

	useEffect(() => {
		if (!selected) return
		let cancelled = false
		teamsApi.listTeams(selected.id).then((list) => {
			if (!cancelled) setTeams(list)
		}).catch(() => toast.showError('Could not load teams.'))
		return () => {
			cancelled = true
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [selected?.id])

	if (!selected) return null

	const refresh = () => teamsApi.listTeams(selected.id).then(setTeams)
		.catch(() => toast.showError('Could not refresh teams.'))

	const visible = (teams ?? [])
		.filter((team) => team.name.toLowerCase().includes(search.toLowerCase()))
		.slice()
		.sort((a, b) => (sortOrder === 'newest' ? b.id.localeCompare(a.id) : a.id.localeCompare(b.id)))

	const handleSaved = () => {
		setEditing(null)
		refresh()
		toast.show('Team saved.')
	}

	return (
		<>
			<PageHeader
				eyebrow="Finance / Team management"
				title="Team Management"
				subtitle="Budgets and Drive folders per team. Members can be picked from people in this workspace."
				action={
					!isSnapshotMode && (
						<button type="button" className={button.primary} onClick={() => setEditing({ members: [] })}>
							<Icon name="plus" size={15} />
							Add team
						</button>
					)
				}
			/>

			<div className="mb-4 flex items-center gap-3">
				<input
					type="search"
					value={search}
					onChange={(event) => setSearch(event.target.value)}
					placeholder="Search teams…"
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
					title={search ? 'No matching teams' : 'No teams yet'}
					hint={search ? 'Try a different search.' : 'Add a team to start budgeting and grouping receipts.'}
					className="rounded-[14px] border border-dashed border-line"
				/>
			) : (
				<div className="grid gap-3.5">
					{visible.map((team) => {
						const used = team.spent
						const over = used > team.budget
						const percent = team.budget > 0 ? Math.min((used / team.budget) * 100, 100) : 0
						return (
							<Panel key={team.id}>
								<div className="flex items-center gap-4 max-[560px]:flex-col max-[560px]:items-start">
									<IconTile icon="users" size={40} iconSize={19} />
									<div className="min-w-0 flex-1">
										<h3 className="font-display text-[18px] tracking-[-0.03em] text-ink">{team.name}</h3>
										<p className="mt-0.5 text-xs text-muted">
											{team.members.length} member{team.members.length === 1 ? '' : 's'} · {selected.name}
										</p>
									</div>
									{!isSnapshotMode && (
										<div className="flex gap-2">
											<button type="button" className={button.secondary} onClick={() => setEditing(team)}>Edit</button>
											<button type="button" className={button.dangerSoft} onClick={() => setConfirmDelete(team)}>Delete</button>
										</div>
									)}
								</div>
								<div className="mt-5 grid grid-cols-2 gap-5 border-t border-line pt-5 max-[700px]:grid-cols-1">
									<div>
										<p className="text-[10px] font-bold tracking-[0.06em] uppercase text-muted">Budget used</p>
										<p className="font-display mt-1.5 text-[20px] font-bold text-ink">
											{formatMoney(used)} <span className="text-muted">/ {formatMoney(team.budget)}</span>
										</p>
										<p className={`mt-1 text-xs font-bold ${percent >= 90 ? 'text-red-600' : 'text-blue'}`}>
											{over ? `Over by ${formatMoney(used - team.budget)}` : `${Math.round(percent)}% used`}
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
											<p className="mt-2 text-xs text-muted">No members yet.</p>
										) : (
											<div className="mt-2 flex flex-wrap gap-1.5">
												{team.members.map((member) => (
													<span key={member.userId} className="inline-flex rounded-full bg-paper px-2.5 py-1 text-[11px] font-bold text-ink">
														{member.name ?? member.userId} · {member.role}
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
					onClose={() => setEditing(null)}
					onSaved={handleSaved}
				/>
			)}

			{confirmDelete !== null && (
				<ConfirmDeleteTeam
					key={confirmDelete.id}
					team={confirmDelete}
					orgName={selected.name}
					onClose={() => setConfirmDelete(null)}
					onDeleted={() => {
						setConfirmDelete(null)
						refresh()
						toast.show('Team deleted.')
					}}
				/>
			)}
		</>
	)
}

function TeamModal({ initial, orgId, onClose, onSaved }) {
	const [form, setForm] = useState({
		name: initial?.name ?? '',
		budget: initial?.budget ? String(initial.budget) : '',
		folderId: initial?.folderId ?? '',
		members: initial?.members ?? [],
	})
	const [users, setUsers] = useState([])
	const [error, setError] = useState('')
	const [busy, setBusy] = useState(false)
	const [folderWarning, setFolderWarning] = useState(false)
	const [confirmAnyway, setConfirmAnyway] = useState(false)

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

	const submit = async (event) => {
		event.preventDefault()
		if (!form.name.trim()) {
			setError('Give the team a name.')
			return
		}
		const folderChanged = initial?.folderId && form.folderId !== initial.folderId
		if (folderChanged && !confirmAnyway) {
			setFolderWarning(true)
			return
		}
		setBusy(true)
		try {
			const payload = {
				name: form.name.trim(),
				budget: form.budget ? Number(form.budget) : 0,
				folderId: form.folderId.trim() || null,
				members: form.members.filter((member) => member.userId),
			}
			if (initial?.id) await teamsApi.updateTeam(initial.id, payload)
			else await teamsApi.createTeam(orgId, payload)
			onSaved()
		} catch (err) {
			setError(err.response?.data?.detail ?? 'Could not save the team.')
		} finally {
			setBusy(false)
		}
	}

	return (
		<Modal open onClose={onClose} title={initial?.id ? 'Edit team' : 'Add team'} size="md" busy={busy}>
			<form onSubmit={submit} noValidate className="grid gap-5">
				<div className="grid grid-cols-[1.2fr_1fr] gap-4 max-[560px]:grid-cols-1">
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Team name
						<input value={form.name} onChange={set('name')} className={input} placeholder="e.g. Logistics" autoFocus />
					</label>
					<label className="grid gap-1.75 text-xs font-bold text-ink">
						Budget
						<div className="relative">
							<span className="absolute top-1/2 left-3 -translate-y-1/2 text-[13px] font-bold text-muted">RM</span>
							<input type="number" min="0" step="0.01" value={form.budget} onChange={set('budget')} className={`${input} pl-9`} placeholder="0.00" />
						</div>
					</label>
				</div>

				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Google Drive folder ID
					<span className="text-[11px] font-normal text-muted">
						Receipts synced from this folder are assigned to the team. Find it in the folder URL.
					</span>
					<div className="flex gap-2">
						<input value={form.folderId} onChange={set('folderId')} className={input} placeholder="1AbC…xyz" />
						{form.folderId && (
							<button type="button" className={`${rowButton} h-auto border-red-200 bg-red-50 text-red-700`} onClick={() => setForm((prev) => ({ ...prev, folderId: '' }))}>
								Remove
							</button>
						)}
					</div>
				</label>

				<div className="grid gap-2">
					<div className="flex items-center justify-between">
						<p className="text-xs font-bold text-ink">Team members</p>
						<button type="button" className={`${button.secondary} min-h-8 px-2.5 text-xs`} onClick={addMember}>
							<Icon name="plus" size={13} />
							Add member
						</button>
					</div>
					{form.members.map((member, index) => (
						<div key={index} className="flex items-center gap-2 rounded-lg border border-line bg-paper p-2.5">
							<select
								value={member.userId}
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
								value={['Lead', 'Member', 'Custom'].includes(member.role) ? member.role : 'Custom'}
								onChange={(event) => setMember(index, { role: event.target.value })}
								aria-label="Pick role"
								className={`${toolbarControl} w-32`}
							>
								<option>Lead</option>
								<option>Member</option>
								<option value="Custom">Custom role…</option>
							</select>
							{!['Lead', 'Member'].includes(member.role) && (
								<input
									value={member.role}
									onChange={(event) => setMember(index, { role: event.target.value })}
									placeholder="Role"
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
						<p className="text-[13px] font-bold text-red-900">Changing the Drive folder re-routes future syncs.</p>
						<p className="mt-1 text-xs text-red-900">
							Receipts already assigned to this team stay where they are. Press “Save anyway” twice to confirm.
						</p>
					</div>
				)}

				{error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}

				<div className="flex justify-end gap-3">
					<button type="button" className={button.outline} onClick={onClose} disabled={busy}>Cancel</button>
					{folderWarning ? (
						<button
							type="button"
							className={button.danger}
							disabled={busy}
							onClick={() => (confirmAnyway ? submit({ preventDefault() {} }) : setConfirmAnyway(true))}
						>
							{confirmAnyway ? 'Save anyway (confirm)' : 'Save anyway'}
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

function ConfirmDeleteTeam({ team, orgName, onClose, onDeleted }) {
	const [typed, setTyped] = useState('')
	const [busy, setBusy] = useState(false)

	const remove = async () => {
		setBusy(true)
		try {
			await teamsApi.deleteTeam(team.id)
			onDeleted()
		} finally {
			setBusy(false)
		}
	}

	return (
		<Modal open onClose={onClose} title={`Delete "${team.name}"`} busy={busy}>
			<div className="grid gap-4">
				<div className="rounded-lg border border-red-200 bg-red-50 p-4">
					<p className="text-[13px] font-bold text-red-900">This cannot be undone.</p>
					<ul className="mt-2 grid gap-1 text-xs text-red-900">
						<li>The team is removed from {orgName}.</li>
						<li>Its {team.spent > 0 ? formatMoney(team.spent) : 'receipts are deleted too, together with their history'}.</li>
					</ul>
				</div>
				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Type the team name to confirm
					<input
						value={typed}
						onChange={(event) => setTyped(event.target.value)}
						className={input}
						placeholder={team.name}
						autoComplete="off"
						aria-invalid={typed.length > 0 && typed.trim() !== team.name}
					/>
				</label>
				<div className="flex justify-end gap-3">
					<button type="button" className={button.outline} onClick={onClose} disabled={busy}>Cancel</button>
					<button type="button" className={button.danger} disabled={typed.trim() !== team.name || busy} onClick={remove}>
						{busy && <Icon name="spinner" size={16} className="animate-spin" />}
						{busy ? 'Deleting…' : 'Delete permanently'}
					</button>
				</div>
			</div>
		</Modal>
	)
}
