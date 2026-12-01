import { useEffect, useState } from 'react'
import { PageHeader, Panel, PanelHead, KpiCard, Pill, th, td, EmptyState } from '../components/ui.jsx'
import { button } from '../components/button.js'
import Icon from '../components/Icon.jsx'
import { useSelectedOrganization } from '../context/OrganizationContext.jsx'
import { useSnapshotMode } from '../context/SnapshotModeContext.jsx'
import * as teamsApi from '../api/teams.js'
import * as receiptsApi from '../api/receipts.js'
import * as cashflowApi from '../api/cashflow.js'
import { formatMoney } from '../utils/format.js'

const cache = new Map()

export default function Dashboard({ goTo }) {
	const { selected } = useSelectedOrganization()
	const { isSnapshotMode } = useSnapshotMode()
	const [data, setData] = useState(null)
	const [updating, setUpdating] = useState(false)
	const [stale, setStale] = useState(false)

	useEffect(() => {
		if (!selected) return
		let cancelled = false
		const cached = cache.get(selected.id)
		const load = async () => {
			try {
				const [teams, receipts, cashIn, reimbursements] = await Promise.all([
					teamsApi.listTeams(selected.id),
					receiptsApi.listReceipts(selected.id),
					cashflowApi.listCashIn(selected.id),
					cashflowApi.listReimbursements(selected.id),
				])
				const next = { teams, receipts, cashIn, reimbursements }
				cache.set(selected.id, next)
				if (!cancelled) {
					setData(next)
					setStale(false)
				}
			} catch {
				if (!cancelled) setStale(true)
			} finally {
				if (!cancelled) setUpdating(false)
			}
		}
		/* eslint-disable react-hooks/set-state-in-effect */
		if (cached) setData(cached)
		else setUpdating(true)
		/* eslint-enable react-hooks/set-state-in-effect */
		load()
		return () => {
			cancelled = true
		}
	}, [selected])

	if (!selected) return null

	if (isSnapshotMode) {
		return (
			<>
				<PageHeader eyebrow="Finance / Overview" title={`${selected.name} overview`} />
				<EmptyState
					icon="snapshot"
					title="You are viewing a snapshot"
					hint="The live overview is hidden while the snapshot is open. Exit the snapshot to see current figures."
					action={
						<button type="button" className={button.primary} onClick={() => goTo('snapshots')}>
							Back to snapshots
						</button>
					}
					className="rounded-[14px] border border-line"
				/>
			</>
		)
	}

	if (!data) return <p className="py-10 text-center text-xs text-muted">Loading overview…</p>

	const today = new Date().toLocaleDateString('en-MY', {
		weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
	})

	const counted = data.receipts.filter((receipt) => receipt.duplicateStatus !== 'confirmed')
	const totalSpent = counted.reduce((sum, receipt) => sum + (receipt.amount ?? 0), 0)
	const totalBudget = data.teams.reduce((sum, team) => sum + team.budget, 0)
	const remainingBudget = totalBudget - totalSpent
	const overBudget = remainingBudget < 0

	const totalCashIn = data.cashIn.reduce((sum, entry) => sum + entry.amount, 0)
	const totalReimbursed = data.reimbursements
		.filter((record) => record.status === 'reimbursed')
		.reduce((sum, record) => sum + record.amount, 0)
	const cashBalance = totalCashIn - totalReimbursed

	const missingAmounts = counted.filter((receipt) => receipt.amount == null)
	const pendingReview = counted.filter((receipt) => receipt.duplicateStatus === 'pending')
	const pendingReimbursements = data.reimbursements.filter((record) => record.status !== 'reimbursed')

	const recentReceipts = counted
		.slice()
		.sort((a, b) => b.date.localeCompare(a.date))
		.slice(0, 5)

	const recentFlow = [
		...data.cashIn.map((entry) => ({ id: entry.id, name: entry.name, date: entry.date, kind: 'Cash in', detail: entry.source, amount: entry.amount, positive: true })),
		...data.reimbursements.map((record) => ({ id: record.id, name: record.name, date: record.date, kind: 'Reimbursement', detail: record.status, amount: record.amount, positive: false })),
	]
		.sort((a, b) => b.date.localeCompare(a.date))
		.slice(0, 5)

	return (
		<>
			<PageHeader
				eyebrow={today}
				title={`${selected.name} overview`}
				subtitle={
					updating
						? 'Updating…'
						: stale
							? 'Showing the last loaded figures (refresh failed).'
							: 'Spending, budgets and cash at a glance.'
				}
				action={
					<button type="button" className={button.primary} onClick={() => goTo('agent')}>
						<Icon name="spark" size={15} />
						Ask AI Agent
					</button>
				}
			/>

			<div className="grid grid-cols-3 gap-3.5 max-[820px]:grid-cols-1">
				<KpiCard
					state={overBudget ? 'alert' : 'hero'}
					label="Total spent"
					value={formatMoney(totalSpent)}
					helper={
						overBudget
							? `Over budget by ${formatMoney(Math.abs(remainingBudget))}.`
							: `${formatMoney(remainingBudget)} of ${formatMoney(totalBudget)} left.`
					}
					helperIcon={overBudget ? 'insight' : 'receipt'}
				>
					{totalBudget > 0 && (
						<div className="mt-4 h-1.25 w-full overflow-hidden rounded-full bg-white/25">
							<div
								className="h-full rounded-full bg-white"
								style={{ width: `${Math.min((totalSpent / totalBudget) * 100, 100)}%` }}
							/>
						</div>
					)}
				</KpiCard>
				<KpiCard
					state={cashBalance < 0 ? 'alert' : 'neutral'}
					label="Cash balance"
					value={formatMoney(cashBalance)}
					helper={cashBalance < 0 ? 'Negative balance — reimbursements exceed cash in.' : 'Cash in minus reimbursements paid.'}
					helperIcon={cashBalance < 0 ? 'insight' : 'trend'}
				>
					<div className="mt-4 flex gap-4 text-xs">
						<div>
							<p className="text-[10px] font-bold tracking-widest uppercase text-muted">Cash in</p>
							<p className="font-bold text-green">{formatMoney(totalCashIn)}</p>
						</div>
						<div>
							<p className="text-[10px] font-bold tracking-widest uppercase text-muted">Reimbursed</p>
							<p className="font-bold text-red-600">{formatMoney(totalReimbursed)}</p>
						</div>
					</div>
				</KpiCard>
				<Panel className="min-h-37.5">
					<PanelHead title="Needs attention" className="mb-3" />
					<div className="grid">
						<AttentionRow label="Receipts without an amount" count={missingAmounts.length} onClick={() => goTo('folders')} />
						<AttentionRow label="Possible duplicates" count={pendingReview.length} onClick={() => goTo('folders')} />
						<AttentionRow label="Pending reimbursements" count={pendingReimbursements.length} onClick={() => goTo('reimbursement')} />
					</div>
				</Panel>
			</div>

			<div className="mt-3.5 grid grid-cols-[minmax(0,1.65fr)_minmax(260px,1fr)] gap-3.5 max-[820px]:grid-cols-1">
				<Panel>
					<PanelHead
						title="Team budgets"
						subtitle="How much each team has left."
						action={
							<button type="button" className={button.secondary} onClick={() => goTo('teams')}>
								Manage teams
							</button>
						}
					/>
					{data.teams.length === 0 ? (
						<p className="py-6 text-center text-xs text-muted">No teams yet.</p>
					) : (
						<div className="grid gap-3.5">
							{data.teams.map((team) => {
								const left = team.budget - team.spent
								const over = left < 0
								const percent = team.budget > 0 ? Math.min((team.spent / team.budget) * 100, 100) : 0
								return (
									<div key={team.id}>
										<div className="flex items-baseline justify-between gap-3">
											<p className="text-[13px] font-bold text-ink">{team.name}</p>
											<p className={`text-xs font-bold ${over ? 'text-red-600' : 'text-muted'}`}>
												{over ? `Over by ${formatMoney(Math.abs(left))}` : `${formatMoney(team.spent)} / ${formatMoney(team.budget)} · ${formatMoney(left)} left`}
											</p>
										</div>
										<div className="mt-1.5 h-1.5 rounded-full bg-paper">
											<div className={`h-full rounded-full ${over ? 'bg-red-600' : 'bg-brown'}`} style={{ width: `${percent}%` }} />
										</div>
									</div>
								)
							})}
						</div>
					)}
				</Panel>

				<Panel className="border-transparent bg-brown-soft">
					<div className="flex items-start justify-between gap-3">
						<h2 className="font-display text-[17px] tracking-[-0.03em] text-brown-dark">Notes</h2>
						<div className="flex size-8.5 items-center justify-center rounded-[12px] bg-brown text-white">
							<Icon name="spark" size={15} />
						</div>
					</div>
					<ul className="mt-4">
						{[
							'AI reads receipts but you approve every save.',
							'Receipts without amounts do not count toward budgets yet.',
							'Create a snapshot before big changes so you can compare later.',
						].map((line) => (
							<li key={line} className="flex items-start gap-2.5 border-t border-[rgba(119,82,52,0.16)] py-3 first:border-t-0 first:pt-0 text-[13px] leading-[1.55] text-brown-dark">
								<span className="mt-1.5 size-2 shrink-0 rounded-[2px] bg-brown" />
								{line}
							</li>
						))}
					</ul>
				</Panel>
			</div>

			<div className="mt-3.5 grid grid-cols-[minmax(0,1.65fr)_minmax(260px,1fr)] gap-3.5 max-[820px]:grid-cols-1">
				<Panel>
					<PanelHead
						title="Recent receipts"
						action={
							<button type="button" className={button.secondary} onClick={() => goTo('folders')}>
								View receipts
							</button>
						}
					/>
					<div className="overflow-x-auto">
						<table className="w-full border-collapse text-xs whitespace-nowrap">
							<thead>
								<tr>
									<th className={th}>Date</th>
									<th className={th}>Receipt</th>
									<th className={th}>Team</th>
									<th className={th}>Amount</th>
									<th className={th}>Status</th>
								</tr>
							</thead>
							<tbody>
								{recentReceipts.map((receipt) => {
									const team = data.teams.find((t) => t.id === receipt.teamId)
									return (
										<tr key={receipt.id}>
											<td className={td}>{receipt.date}</td>
											<td className={`${td} font-semibold text-ink`}>{receipt.filename}</td>
											<td className={td}>{team?.name ?? '—'}</td>
											<td className={`${td} font-bold text-ink`}>
												{receipt.amount == null ? <span className="text-brown">Amount not set</span> : formatMoney(receipt.amount)}
											</td>
											<td className={td}>
												{receipt.reimbursed ? <Pill tone="green">Reimbursed</Pill> : <Pill tone="brown">Not reimbursed</Pill>}
											</td>
										</tr>
									)
								})}
								{recentReceipts.length === 0 && (
									<tr>
										<td colSpan={5} className="border-t border-line py-6 text-center text-xs text-muted">No receipts yet.</td>
									</tr>
								)}
							</tbody>
						</table>
					</div>
				</Panel>

				<Panel>
					<PanelHead
						title="Recent cash flow"
						action={
							<button type="button" className={button.secondary} onClick={() => goTo('reimbursement')}>
								View all
							</button>
						}
					/>
					{recentFlow.length === 0 ? (
						<p className="py-6 text-center text-xs text-muted">No cash movements yet.</p>
					) : (
						<div className="grid">
							{recentFlow.map((row) => (
								<div key={`${row.kind}-${row.id}`} className="flex items-center gap-3 border-t border-line py-3 first:border-t-0 first:pt-0">
									<div className="min-w-0 flex-1">
										<p className="truncate text-[13px] font-semibold text-ink">{row.name}</p>
										<p className="mt-0.5 truncate text-xs text-muted">{row.date} · {row.kind} · {row.detail}</p>
									</div>
									<p className={`text-xs font-bold ${row.positive ? 'text-green' : 'text-red-600'}`}>
										{row.positive ? '+' : '-'}{formatMoney(row.amount)}
									</p>
								</div>
							))}
						</div>
					)}
				</Panel>
			</div>
		</>
	)
}

function AttentionRow({ label, count, onClick }) {
	return (
		<button
			type="button"
			onClick={onClick}
			disabled={count === 0}
			className="flex items-center justify-between gap-3 rounded-md px-2 py-1.75 text-left transition-colors duration-200 ease-out hover:bg-blue-soft/40 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
		>
			<span className="text-[13px] text-ink">{label}</span>
			<span className={`font-display text-[17px] font-bold ${count > 0 ? 'text-blue' : 'text-muted'}`}>{count}</span>
		</button>
	)
}
