import Icon from './Icon.jsx'

// Shared page-level primitives (doc sections 4.3 and 5.3), so the
// per-page header / panel / KPI / empty-state markup stops drifting.

const pageGutters = 'max-[820px]:px-5 max-[820px]:py-8 max-[560px]:px-3.5 max-[560px]:py-7'

export { pageGutters }

export function PageHeader({ eyebrow, title, subtitle, action, className = '' }) {
	return (
		<header
			className={`mb-9 flex items-end justify-between gap-6 max-[820px]:flex-col max-[820px]:items-start ${className}`}
		>
			<div className="min-w-0">
				{eyebrow && (
					<p className="mb-2.5 text-[11px] font-bold tracking-widest uppercase text-muted">
						{eyebrow}
					</p>
				)}
				<h1 className="font-display text-[clamp(28px,3vw,42px)] leading-[1.08] tracking-tighter text-ink">
					{title}
				</h1>
				{subtitle && (
					<p className="mt-3 max-w-[560px] text-[13px] leading-[1.55] text-muted">
						{subtitle}
					</p>
				)}
			</div>
			{action && <div className="shrink-0">{action}</div>}
		</header>
	)
}

export function Panel({ children, className = '' }) {
	return (
		<article
			className={`rounded-[14px] border border-line bg-white p-5.5 max-[560px]:p-4 ${className}`}
		>
			{children}
		</article>
	)
}

export function PanelHead({ title, subtitle, action, className = '' }) {
	return (
		<div
			className={`mb-5 flex items-start justify-between gap-4 max-[560px]:flex-col max-[560px]:items-start ${className}`}
		>
			<div className="min-w-0">
				<h2 className="font-display text-[17px] tracking-[-0.03em] text-ink">
					{title}
				</h2>
				{subtitle && (
					<p className="mt-1.5 text-[13px] leading-[1.55] text-muted">
						{subtitle}
					</p>
				)}
			</div>
			{action && <div className="shrink-0">{action}</div>}
		</div>
	)
}

const kpiState = {
	hero: 'border-blue bg-blue text-white',
	neutral: 'border-line bg-white',
	success: 'border-green bg-green-soft text-green',
	alert: 'border-red-300 bg-red-50 text-red-900',
}

export function KpiCard({ state = 'neutral', label, value, helper, helperIcon, children, ...rest }) {
	return (
		<div
			className={`min-h-37.5 rounded-[14px] border p-5.5 max-[560px]:p-4 ${kpiState[state]}`}
			{...(state === 'alert' ? { role: 'alert' } : {})}
			{...rest}
		>
			<p
				className={`text-[11px] font-bold tracking-widest uppercase ${state === 'hero' ? 'text-white/72' : state === 'neutral' ? 'text-muted' : 'opacity-80'}`}
			>
				{label}
			</p>
			<p className="font-display mt-2.5 text-[30px] tracking-tighter">{value}</p>
			{helper && (
				<div
					className={`mt-3 flex items-center gap-1.5 text-xs ${state === 'hero' ? 'text-white/72' : state === 'neutral' ? 'text-muted' : 'opacity-80'}`}
				>
					{helperIcon && <Icon name={helperIcon} size={15} />}
					<span>{helper}</span>
				</div>
			)}
			{children}
		</div>
	)
}

const emptyIconState = 'bg-blue-soft text-blue'

export function EmptyState({ icon = 'receipt', title, hint, action, className = '' }) {
	return (
		<div className={`flex flex-col items-center justify-center px-6 py-12 text-center ${className}`}>
			<div
				className={`flex size-11 items-center justify-center rounded-[14px] ${emptyIconState}`}
			>
				<Icon name={icon} size={22} />
			</div>
			<h3 className="font-display mt-4 text-[16px] text-ink">{title}</h3>
			{hint && <p className="mt-1.5 max-w-[360px] text-xs text-muted">{hint}</p>}
			{action && <div className="mt-5">{action}</div>}
		</div>
	)
}

export function Field({ label, hint, children, className = 'grid gap-1.75' }) {
	return (
		<label className={`text-xs font-bold text-ink ${className}`}>
			{label}
			{children}
			{hint && <span className="text-[11px] font-normal text-muted">{hint}</span>}
		</label>
	)
}

export const input =
	'h-10.5 w-full rounded-[7px] border border-line bg-paper px-3 text-ink outline-none transition-[border-color,box-shadow] focus:border-blue focus:bg-white focus:shadow-[0_0_0_3px_var(--color-blue-ring)]'

export const toolbarControl =
	'h-9 rounded-lg border border-line bg-white px-2.5 text-[12px] text-ink outline-none transition-[border-color,box-shadow] focus:border-blue focus:shadow-[0_0_0_3px_var(--color-blue-ring)]'

export const th =
	'pb-3 pr-3 pl-0 text-left text-[10px] font-bold tracking-[0.06em] uppercase text-muted'
export const td = 'border-t border-line py-3.25 pr-3 pl-0 text-muted'

export function Pill({ tone = 'neutral', children, className = '' }) {
	const tones = {
		green: 'bg-green-soft text-green',
		brown: 'bg-brown-soft text-brown',
		blue: 'bg-blue-soft text-blue',
		neutral: 'bg-line text-muted',
		red: 'bg-red-soft text-red-800',
		amber: 'bg-amber-100 text-amber-800',
		'red-solid': 'bg-red-600 text-white',
	}
	return (
		<span
			className={`inline-flex rounded-[20px] px-2 py-1.25 text-[10px] font-bold ${tones[tone]} ${className}`}
		>
			{children}
		</span>
	)
}

export function CountChip({ children }) {
	return (
		<span className="rounded-[20px] bg-blue-soft px-2.25 py-1.5 text-[11px] font-bold text-blue">
			{children}
		</span>
	)
}

export function IconTile({ icon, tone = 'blue', size = 34, iconSize = 16 }) {
	const tones = {
		blue: 'bg-blue-soft text-blue',
		green: 'bg-green-soft text-green',
		brown: 'bg-brown-soft text-brown',
		red: 'bg-red-soft text-red',
		white: 'bg-white text-blue shadow-sm',
		dark: 'bg-brown text-white',
	}
	return (
		<div
			className={`flex shrink-0 items-center justify-center rounded-[12px] ${tones[tone]}`}
			style={{ width: size, height: size }}
		>
			<Icon name={icon} size={iconSize} />
		</div>
	)
}