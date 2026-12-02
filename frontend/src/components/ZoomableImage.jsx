import { useCallback, useEffect, useRef, useState } from 'react'
import Icon from './Icon.jsx'

// Scroll-wheel zoom toward the cursor, click-drag pan when zoomed,
// 1x to 5x (doc section 5.10). Wheel must be non-passive so it can
// preventDefault.

const STEP = 1.5
const MIN = 1
const MAX = 5

export default function ZoomableImage({ src, alt = '', className = '', heightClass = 'h-[72vh]', fallback, spinner = true, children }) {
	const boxRef = useRef(null)
	const imgRef = useRef(null)
	const [zoom, setZoom] = useState(1)
	const [offset, setOffset] = useState({ x: 0, y: 0 })
	const [dragging, setDragging] = useState(false)
	const [status, setStatus] = useState('loading')
	const dragStart = useRef(null)

	const clampZoom = (value) => Math.min(MAX, Math.max(MIN, value))

	const zoomAt = useCallback((nextZoom, clientX, clientY) => {
		const box = boxRef.current
		if (!box) return
		const rect = box.getBoundingClientRect()
		const px = clientX - rect.left
		const py = clientY - rect.top
		setOffset((prev) => {
			const factor = nextZoom / zoom
			const nx = rect.width / 2 - (rect.width / 2 - px - (prev.x * -1)) * factor - px
			const ny = rect.height / 2 - (rect.height / 2 - py - (prev.y * -1)) * factor - py
			return nextZoom === MIN ? { x: 0, y: 0 } : { x: nx, y: ny }
		})
		setZoom(nextZoom)
	}, [zoom])

	useEffect(() => {
		const box = boxRef.current
		if (!box) return undefined
		const onWheel = (event) => {
			event.preventDefault()
			const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1
			zoomAt(clampZoom(zoom * factor), event.clientX, event.clientY)
		}
		box.addEventListener('wheel', onWheel, { passive: false })
		return () => box.removeEventListener('wheel', onWheel)
	}, [zoom, zoomAt])

	useEffect(() => {
		// eslint-disable-next-line react-hooks/set-state-in-effect
		if (zoom === 1) setOffset({ x: 0, y: 0 })
	}, [zoom])

	useEffect(() => {
		// eslint-disable-next-line react-hooks/set-state-in-effect
		setStatus('loading')
		// A cached image can finish loading before this effect runs, so
		// onLoad never fires afterwards — re-check completeness here.
		if (imgRef.current?.complete) {
			setStatus(imgRef.current.naturalWidth > 0 ? 'ok' : 'error')
		}
	}, [src])

	const startDrag = (event) => {
		if (zoom === 1) return
		event.preventDefault()
		setDragging(true)
		dragStart.current = { x: event.clientX - offset.x, y: event.clientY - offset.y }
	}

	const onDrag = (event) => {
		if (!dragging) return
		setOffset({ x: event.clientX - dragStart.current.x, y: event.clientY - dragStart.current.y })
	}

	const endDrag = () => setDragging(false)

	const step = (direction) => {
		const next = clampZoom(direction > 0 ? (zoom === 1 ? STEP : zoom * STEP) : zoom / STEP)
		const box = boxRef.current
		const rect = box?.getBoundingClientRect()
		zoomAt(next, rect ? rect.left + rect.width / 2 : 0, rect ? rect.top + rect.height / 2 : 0)
	}

	return (
		<div
			ref={boxRef}
			className={`relative overflow-hidden bg-paper ${heightClass} ${zoom === 1 ? 'cursor-zoom-in' : dragging ? 'cursor-grabbing' : 'cursor-grab'} ${className}`}
			onMouseDown={startDrag}
			onMouseMove={onDrag}
			onMouseUp={endDrag}
			onMouseLeave={endDrag}
		>
			{status === 'loading' && spinner && !fallback && (
				<div className="absolute inset-0 z-10 flex items-center justify-center" aria-hidden="true">
					<Icon name="spinner" size={22} className="animate-spin text-muted" />
				</div>
			)}
			{fallback && status !== 'ok' && (
				<div className="absolute inset-0 flex items-center justify-center text-muted" aria-hidden="true">
					{fallback}
				</div>
			)}
			<img
				ref={imgRef}
				src={src}
				alt={alt}
				draggable={false}
				onLoad={() => setStatus('ok')}
				onError={() => setStatus('error')}
				className={`absolute inset-0 h-full w-full object-contain select-none ${status === 'ok' ? '' : 'invisible'}`}
				style={{
					transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`,
					transition: dragging ? 'none' : 'transform 200ms var(--ease-out)',
				}}
			/>
			<div className="absolute top-3 left-1/2 z-10 flex -translate-x-1/2 gap-2">
				<ZoomButton label="Zoom out" onClick={() => step(-1)}>−</ZoomButton>
				<ZoomButton label="Zoom in" onClick={() => step(1)}>+</ZoomButton>
			</div>
			{zoom !== 1 && (
				<div className="absolute bottom-3 left-3 z-10 rounded-full bg-[rgb(28_35_36/70%)] px-2 py-0.5 text-[10px] font-bold text-white">
					{zoom.toFixed(1).replace(/\.0$/, '')}×
				</div>
			)}
			{children}
		</div>
	)
}

function ZoomButton({ label, children, ...props }) {
	return (
		<button
			type="button"
			aria-label={label}
			className="flex size-8 items-center justify-center rounded-full bg-white text-[16px] font-bold text-ink shadow-md transition-transform duration-200 ease-out hover:-translate-y-0.25 focus-visible:outline-[3px] focus-visible:outline-blue-ring"
			{...props}
		>
			{children}
		</button>
	)
}
