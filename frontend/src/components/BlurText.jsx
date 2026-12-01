import { useEffect, useState } from 'react'

// Per-character blur-in entrance used by the agent greeting (420ms,
// 24ms stagger, doc section 3.5).

export default function BlurText({ text, className = '' }) {
	const [shown, setShown] = useState(0)

	useEffect(() => {
		// eslint-disable-next-line react-hooks/set-state-in-effect
		setShown(0)
		if (!text) return undefined
		const timer = setInterval(() => {
			setShown((n) => {
				if (n >= text.length) {
					clearInterval(timer)
					return n
				}
				return n + 1
			})
		}, 24)
		return () => clearInterval(timer)
	}, [text])

	return (
		<span className={className} aria-label={text} role="text">
			{text.split('').map((char, index) => (
				<span
					key={index}
					className={index < shown ? 'animate-blur-in' : 'opacity-0'}
					aria-hidden="true"
				>
					{char}
				</span>
			))}
		</span>
	)
}
