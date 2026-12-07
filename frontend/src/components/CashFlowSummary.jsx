import { useCallback, useEffect, useState } from 'react'
import { Panel, PanelHead, KpiCard, Pill, th, td, toolbarControl } from './ui.jsx'
import { button } from './button.js'
import Icon from './Icon.jsx'
import useSelectedOrganization from '../hooks/useSelectedOrganization.js'
import { cashflow } from '../api/cashin.js'
import { formatMoney } from '../utils/format.js'

const FIRST_PAGE = 5
const MORE_PAGE = 20

// Cash flow summary tab (doc 10 §2.4): balance cards + paginated
// history from GET /api/cashflow. Filters/sort are client-side over
// the already-loaded entries, so they only see loaded pages.
export default function CashFlowSummary({ goToTab }) {
	const selected = useSelectedOrganization()
	const [data, setData] = useState(null)
	const [typeFilter, setTypeFilter] = useState('all')
	const [search, setSearch] = useState('')
	const [sort, setSort] = useState('newest')
	const [loadingMore, setLoadingMore] = useState(false)

	const load = useCallback(() => {
		if (!selected) return
		cashflow(selected.id, selected.ownerId, FIRST_PAGE, 0)
			.then(setData)
			.catch(() => {
				setData({
					balance: 0,
					totalCashIn: 0,
					totalReimbursement: 0,
					cashInCount: 0,
					reimbursementCount: 0,
					history: [],
					total: 0,
					hasMore: false,
				})
			})
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [selected?.id])

	useEffect(() => {
		/* eslint-disable react-hooks/set-state-in-effect */
		if (selected) setData(null)
		/* eslint-enable react-hooks/set-state-in-effect */
	}, [selected?.id])

	useEffect(() => {
		if (selected) load()
	}, [load])

	if (data === null || !selected) {
		return <p className="py-10 text-center text-xs text-muted">Loading cash flow…</p>
	}

	const loadMore = async () => {
		setLoadingMore(true)
		try {
			const next = await cashflow(selected.id, selected.ownerId, MORE_PAGE, data.history.length)
			// Totals come from the newest read; history accumulates (doc 10 §6).
			setData({ ...next, history: [...data.history, ...next.history] })
		} finally {
			setLoadingMore(false)
		}
	}

	const visible = data.history
		.filter((row) => typeFilter === 'all' || row.kind === (typeFilter === 'in' ? 'Cash in' : 'Reimbursement'))
		.filter((row) => {
			const needle = search.toLowerCase()
			return row.name.toLowerCase().includes(needle) || (row.detail ?? '').toLowerCase().includes(needle)
		})
		.sort((a, b) => (sort === 'newest' ? (b.date ?? '').localeCompare(a.date ?? '') : (a.date ?? '').localeCompare(b.date ?? '')))

	const negative = data.balance < 0

	return (
		<div className="grid gap-3.5">
			<div className="grid grid-cols-[1.4fr_1fr_1fr] gap-3.5 max-[820px]:grid-cols-1">
				{negative ? (
					<KpiCard
						state="alert"
						role="alert"
						label="Final cash flow"
						value={formatMoney(data.balance)}
						helper={`Negative: reimbursements exceed cash in by ${formatMoney(-data.balance)}`}
						helperIcon="insight"
					/>
				) : (
					<KpiCard
						state="hero"
						label="Final cash flow"
						value={formatMoney(data.balance)}
						helper="Total cash in minus total reimbursement"
						helperIcon="trend"
					/>
				)}
				<KpiCard
					state="success"
					label="Total cash in"
					value={formatMoney(data.totalCashIn)}
					helper={`${data.cashInCount} record${data.cashInCount === 1 ? '' : 's'}`}
				/>
				<KpiCard
					state="neutral"
					label="Total reimbursement"
					value={formatMoney(data.totalReimbursement)}
					helper={`${data.reimbursementCount} record${data.reimbursementCount === 1 ? '' : 's'}`}
				/>
			</div>

			<Panel>
				<PanelHead title="Cash flow history" subtitle="Every cash movement in this organization." />
				<div className="mb-4 flex flex-wrap items-center gap-3">
					<div className="inline-flex gap-1 rounded-lg border border-line bg-white p-1">
						<FilterSegment active={typeFilter === 'all'} onClick={() => setTypeFilter('all')}>All</FilterSegment>
						<FilterSegment active={typeFilter === 'in'} onClick={() => setTypeFilter('in')}>Cash in</FilterSegment>
						<FilterSegment active={typeFilter === 'out'} onClick={() => setTypeFilter('out')}>Reimbursement</FilterSegment>
					</div>
					<input
						type="search"
						value={search}
						onChange={(event) => setSearch(event.target.value)}
						placeholder="Search name or detail…"
						aria-label="Search cash flow entries"
						className={`${toolbarControl} w-56`}
					/>
					<select value={sort} onChange={(event) => setSort(event.target.value)} aria-label="Sort history" className={toolbarControl}>
						<optgroup label="Sort by time">
							<option value="newest">Newest first</option>
							<option value="oldest">Oldest first</option>
						</optgroup>
					</select>
				</div>
				<div className="overflow-x-auto">
					<table className="w-full border-collapse text-xs whitespace-nowrap">
						<thead>
							<tr>
								<th className={th}>Date</th>
								<th className={th}>Type</th>
								<th className={th}>Name</th>
								<th className={th}>Source / Team</th>
								<th className={th}>Amount</th>
							</tr>
						</thead>
						<tbody>
							{visible.map((row) => (
								<tr key={row.id}>
									<td className={td}>{row.date ?? '—'}</td>
									<td className={td}>
										{row.kind === 'Cash in' ? <Pill tone="green">Cash in</Pill> : <Pill tone="brown">Reimbursement</Pill>}
									</td>
									<td className={`${td} font-semibold text-ink`}>{row.name}</td>
									<td className={td}>{row.detail}</td>
									<td className={`${td} font-bold ${row.kind === 'Cash in' ? 'text-green' : 'text-red-600'}`}>
										{row.kind === 'Cash in' ? '+' : '-'}{formatMoney(row.amount)}
									</td>
								</tr>
							))}
							{visible.length === 0 && (
								<tr>
									<td colSpan={5} className="border-t border-line py-8 text-center text-xs text-muted">
										{data.history.length === 0 ? (
											goToTab ? (
												<span className="grid justify-items-center gap-3">
													No cash flow yet.
													<span className="flex flex-wrap justify-center gap-2">
														<button
															type="button"
															className={button.primary}
															onClick={() => {
																sessionStorage.setItem('autoAddCashIn', '1')
																goToTab('in')
															}}
														>
															<Icon name="plus" size={15} />
															Add cash in
														</button>
														<button
															type="button"
															className={button.secondary}
															onClick={() => {
																sessionStorage.setItem('autoAddReimbursement', '1')
																goToTab('reimbursement')
															}}
														>
															<Icon name="plus" size={15} />
															Add reimbursement
														</button>
													</span>
												</span>
											) : (
												'No cash flow yet.'
											)
										) : (
											'No matching entries'
										)}
									</td>
								</tr>
							)}
						</tbody>
					</table>
				</div>
				{data.hasMore && (
					<div className="mt-4 flex items-center justify-between">
						<p className="text-xs text-muted">Showing {visible.length} of {data.total}</p>
						<button type="button" className={button.outline} onClick={loadMore} disabled={loadingMore}>
							{loadingMore ? 'Loading…' : 'Load more'}
						</button>
					</div>
				)}
			</Panel>
		</div>
	)
}

function FilterSegment({ active, children, ...props }) {
	return (
		<button
			type="button"
			aria-pressed={active}
			className={`min-h-8 rounded-md px-2.5 text-xs font-bold transition-colors duration-200 ease-out ${active ? 'bg-blue text-white' : 'text-muted hover:bg-blue-soft hover:text-blue'}`}
			{...props}
		>
			{children}
		</button>
	)
}
