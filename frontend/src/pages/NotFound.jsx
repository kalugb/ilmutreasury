import { button } from '../components/button.js'

// Full-bleed decorative 404 (doc 7.11): blurred circles and slowly
// rotating rings, negative margins to cancel main padding.
export default function NotFound({ goTo }) {
	return (
		<div className="relative -mx-[clamp(24px,5vw,72px)] -my-13 flex min-h-[calc(100svh-104px)] flex-col items-center justify-center overflow-hidden max-[820px]:-mx-5 max-[820px]:-my-8 max-[560px]:-mx-3.5 max-[560px]:-my-7">
			<div className="pointer-events-none absolute inset-0" aria-hidden="true">
				<div className="absolute top-1/4 left-1/4 size-64 rounded-full bg-blue-soft blur-3xl" />
				<div className="absolute right-1/4 bottom-1/4 size-72 rounded-full bg-brown-soft blur-3xl" />
				<div className="absolute top-1/2 left-1/2 size-[420px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-line motion-reduce:animate-none" style={{ animation: 'spin 40s linear infinite' }} />
				<div className="absolute top-1/2 left-1/2 size-[280px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-line motion-reduce:animate-none" style={{ animation: 'spin 30s linear infinite reverse' }} />
			</div>
			<div className="relative text-center">
				<p className="mb-2.5 text-[11px] font-bold tracking-widest uppercase text-muted">Error 404</p>
				<h1 className="font-display text-[clamp(28px,3vw,42px)] leading-[1.08] tracking-tighter text-ink">Page not found</h1>
				<p className="mt-3 text-[13px] text-muted">That page does not exist. The data you keep is safe.</p>
				<button type="button" className={`${button.primary} mt-6`} onClick={() => goTo('dashboard')}>
					Back to the dashboard
				</button>
			</div>
		</div>
	)
}
