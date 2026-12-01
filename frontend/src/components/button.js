// Variant class-map shared by every button in the app (doc section 5.1).

const base =
	'inline-flex min-h-10.5 items-center justify-center gap-2 rounded-lg border px-3.75 text-[13px] font-bold transition-[transform,background-color,border-color] duration-200 ease-out hover:-translate-y-0.25 focus-visible:outline-[3px] focus-visible:outline-blue-ring focus-visible:outline-offset-2'

export const button = {
	primary: `${base} border-blue bg-blue text-white hover:bg-blue-dark`,
	secondary: `${base} border-blue-soft bg-blue-soft text-blue`,
	outline: `${base} border-line bg-white text-ink hover:bg-paper`,
	warning: `${base} border-brown-soft bg-brown-soft text-brown`,
	danger: `${base} border-red-600 bg-red-600 text-white hover:bg-red-700`,
	dangerSoft: `${base} border-red-200 bg-red-50 text-red-700`,
	quiet: `inline-flex items-center justify-center gap-2 px-0 text-[13px] font-bold text-blue transition-colors duration-200 ease-out hover:text-blue-dark focus-visible:outline-[3px] focus-visible:outline-blue-ring focus-visible:outline-offset-2`,
}

// Tiny in-row actions (View / Edit / Select / Delete).
export const rowButton =
	'inline-flex items-center justify-center rounded-md border border-line px-1.75 py-1.25 text-[10px] font-bold transition-[transform,background-color] duration-200 ease-out hover:-translate-y-0.25 focus-visible:outline-[3px] focus-visible:outline-blue-ring focus-visible:outline-offset-2'
