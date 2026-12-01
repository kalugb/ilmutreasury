// One shared money formatter (doc section 14.4): RM, two decimals,
// locale grouping, sign before the symbol.

export function formatMoney(amount, { sign = false } = {}) {
	const value = Number(amount)
	if (!Number.isFinite(value)) return 'RM0.00'
	const prefix = sign && value > 0 ? '+' : value < 0 ? '-' : ''
	return `${prefix}RM${Math.abs(value).toLocaleString('en-MY', {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	})}`
}
