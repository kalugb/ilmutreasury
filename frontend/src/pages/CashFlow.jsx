import { useState } from 'react'
import { PageHeader } from '../components/ui.jsx'
import useSelectedOrganization from '../hooks/useSelectedOrganization.js'
import CashFlowSummary from '../components/CashFlowSummary.jsx'
import CashInSection from '../components/CashInSection.jsx'
import Reimbursement from './Reimbursement.jsx'

const TABS = [
	{ id: 'flow', label: 'Cash flow' },
	{ id: 'in', label: 'Cash in' },
	{ id: 'reimbursement', label: 'Reimbursement' },
]

// Shell of the Cash flow page (doc 10 §2.3): one tab mounted at a
// time, so switching tabs re-fetches fresh data — this is how the
// summary refreshes after an edit in another tab.
export default function CashFlow() {
	const [tab, setTab] = useState('flow')
	const selected = useSelectedOrganization()

	return (
		<>
			<PageHeader
				eyebrow="Finance / Cash flow"
				title="Cash flow"
				subtitle={selected ? `Cash in and reimbursements for ${selected.orgName}.` : 'Cash in and reimbursements.'}
			/>
			<div className="mb-6 inline-flex gap-1 rounded-[14px] border border-line bg-white p-1" role="tablist">
				{TABS.map((entry) => (
					<button
						key={entry.id}
						type="button"
						role="tab"
						aria-selected={tab === entry.id}
						onClick={() => setTab(entry.id)}
						className={`rounded-[11px] px-3.5 py-2 text-[13px] font-bold transition-colors duration-200 ease-out ${tab === entry.id ? 'bg-blue text-white' : 'text-muted hover:bg-blue-soft hover:text-blue'}`}
					>
						{entry.label}
					</button>
				))}
			</div>
			{tab === 'flow' && <CashFlowSummary goToTab={setTab} />}
			{tab === 'in' && <CashInSection />}
			{tab === 'reimbursement' && <Reimbursement />}
		</>
	)
}
