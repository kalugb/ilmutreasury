import { useEffect, useState } from 'react'
import { PageHeader, Panel, PanelHead, KpiCard, Pill, th, td } from '../components/ui.jsx'
import { button } from '../components/button.js'
import Icon from '../components/Icon.jsx'
import useSelectedOrganization from '../hooks/useSelectedOrganization.js'
import { useToast } from '../context/ToastContext.jsx'
import { dashboardAPI } from '../api/dashboard.js'
import { formatMoney } from '../utils/format.js'

// Last overview per org, memory only (never written to browser storage).
// Not cleared on logout — a different user in the same tab could see
// the previous user's figures for one request.
const lastOverview = new Map()

export default function Dashboard({ goTo }) {
	const selected = useSelectedOrganization()
	const orgId = selected?.id ?? null
	const toast = useToast()
	const [loaded, setLoaded] = useState(null) // { orgId, value } fetched by this instance
	const [failed, setFailed] = useState(false)

	useEffect(() => {
		if (!orgId) return
		let cancelled = false
		const load = async () => {
			setFailed(false)
			try {
				const value = await dashboardAPI.getOverview(orgId)
				lastOverview.set(orgId, value)
				if (!cancelled) setLoaded({ orgId, value })
			} catch {
				if (!cancelled) {
					setFailed(true)
					toast.showError('Could not load the overview.')
				}
			}
		}
		load()
		return () => {
			cancelled = true
		}
	}, [orgId, toast])

	if (!selected) return null

	const remembered = lastOverview.get(orgId)
	const fresh = loaded?.orgId === orgId
	const value = fresh ? loaded.value : remembered
	const stale = !fresh && Boolean(remembered)

	if (!value) {
		return failed ? (
			<p className="py-10 text-center text-xs text-muted">Could not load the overview.</p>
		) : (
			<p className="py-10 text-center text-xs text-muted">Loading overview...</p>
		)
	}

	const today = new Date().toLocaleDateString('en-MY', {
		weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
	})
	const status = stale ? (failed ? 'Showing the last loaded figures (refresh failed).' : 'Updating...') : null

	const { totals, teams, attention, cash, recentReceipts, notes } = value
	const overBudget = totals.remaining < 0

	return (
		<>
			<PageHeader
				eyebrow={today}
				title={`${selected.orgName} overview`}
				subtitle={`Budgets, cash and what needs your attention.${status ? ` ${status}` : ''}`}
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
					value={formatMoney(totals.spent)}
					helper={
						overBudget
							? `Over budget by ${formatMoney(Math.abs(totals.remaining))}.`
							: `${formatMoney(totals.remaining)} left of ${formatMoney(totals.budget)}.`
					}
					helperIcon={overBudget ? 'insight' : 'receipt'}
				>
					{totals.budget > 0 && (
						<div className="mt-4 h-1.25 w-full overflow-hidden rounded-full bg-white/25">
							<div
								className="h-full rounded-full bg-white"
								style={{ width: `${Math.min((totals.spent / totals.budget) * 100, 100)}%` }}
							/>
						</div>
					)}
				</KpiCard>
				<KpiCard
					state={cash.balance < 0 ? 'alert' : 'neutral'}
					label="Cash balance"
					value={formatMoney(cash.balance)}
					helper={cash.balance < 0 ? 'Negative balance — reimbursements exceed cash in.' : 'Cash in minus reimbursements paid.'}
					helperIcon={cash.balance < 0 ? 'insight' : 'trend'}
				>
					<div className="mt-4 flex gap-4 text-xs">
						<div>
							<p className="text-[10px] font-bold tracking-widest uppercase text-muted">Cash in</p>
							<p className="font-bold text-green">{formatMoney(cash.totalCashIn)}</p>
						</div>
						<div>
							<p className="text-[10px] font-bold tracking-widest uppercase text-muted">Reimbursed</p>
							<p className="font-bold text-red-600">{formatMoney(cash.totalReimbursement)}</p>
						</div>
					</div>
				</KpiCard>
				<Panel className="min-h-37.5">
					<PanelHead title="Needs attention" className="mb-3" />
					<div className="grid">
						<AttentionRow label="Receipts with no amount" count={attention.missingAmount} onClick={() => goTo('folders')} />
						<AttentionRow label="Duplicates to review" count={attention.duplicateReview} onClick={() => goTo('folders')} />
						<AttentionRow label="Receipts not reimbursed" count={attention.notReimbursed} onClick={() => goTo('reimbursement')} />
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
					{teams.length === 0 ? (
						<p className="py-6 text-center text-xs text-muted">No teams yet.</p>
					) : (
						<div className="grid gap-3.5">
							{teams.map((team) => {
								const over = team.remaining < 0
								const percent = team.budget > 0 ? Math.min((team.spent / team.budget) * 100, 100) : 0
								return (
									<div key={team.id}>
										<div className="flex items-baseline justify-between gap-3">
											<p className="text-[13px] font-bold text-ink">{team.name}</p>
											<p className={`text-xs font-bold ${over ? 'text-red-600' : 'text-muted'}`}>
												{over ? `Over by ${formatMoney(Math.abs(team.remaining))}` : `${formatMoney(team.spent)} / ${formatMoney(team.budget)} · ${formatMoney(team.remaining)} left`}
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
						{notes.map((line) => (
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
						subtitle={`Latest across all teams · ${totals.receiptCount} in total`}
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
								{recentReceipts.map((receipt) => (
									<tr key={receipt.id}>
										<td className={td}>{receipt.date || '—'}</td>
										<td className={`${td} font-semibold text-ink`}>{receipt.label || receipt.name}</td>
										<td className={td}>{receipt.teamName}</td>
										<td className={`${td} font-bold text-ink`}>
											{receipt.unset ? <span className="text-brown">Amount not set</span> : formatMoney(receipt.amount)}
										</td>
										<td className={td}>{statusBadge(receipt)}</td>
									</tr>
								))}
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
					{cash.history.length === 0 ? (
						<p className="py-6 text-center text-xs text-muted">No cash flow yet.</p>
					) : (
						<div className="grid">
							{cash.history.map((row) => (
								<div key={`${row.kind}-${row.id}`} className="flex items-center gap-3 border-t border-line py-3 first:border-t-0 first:pt-0">
									<div className="min-w-0 flex-1">
										<p className="truncate text-[13px] font-semibold text-ink">{row.name}</p>
										<p className="mt-0.5 truncate text-xs text-muted">{row.date} · {row.kind} · {row.detail}</p>
									</div>
									<p className={`text-xs font-bold ${row.kind === 'Cash in' ? 'text-green' : 'text-red-600'}`}>
										{row.kind === 'Cash in' ? '+' : '-'}{formatMoney(row.amount)}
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

function statusBadge(receipt) {
	if (receipt.duplicate === 'confirmed') return <Pill tone="neutral">Duplicate (excluded)</Pill>
	if (receipt.duplicate === 'pending') return <Pill tone="amber">Duplicate?</Pill>
	if (receipt.reimbursed) return <Pill tone="green">Reimbursed</Pill>
	return <Pill tone="brown">Not reimbursed</Pill>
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
