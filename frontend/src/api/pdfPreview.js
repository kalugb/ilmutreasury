// First-page PDF rasterization for previews (doc 06 §4.6).
// pdfjs-dist is code-split: it is only imported when a PDF is picked.

export async function pdfFirstPageToImageUrl(file) {
	const pdfjs = await import('pdfjs-dist')
	const PdfWorker = (await import('pdfjs-dist/build/pdf.worker.min.mjs?worker')).default
	pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker()

	const data = new Uint8Array(await file.arrayBuffer())
	const loadingTask = pdfjs.getDocument({ data })
	try {
		const pdf = await loadingTask.promise
		const page = await pdf.getPage(1)
		const viewport = page.getViewport({ scale: 2 })
		const canvas = document.createElement('canvas')
		canvas.width = viewport.width
		canvas.height = viewport.height
		await page.render({
			canvas,
			canvasContext: canvas.getContext('2d'),
			viewport,
		}).promise
		const blob = await new Promise((resolve, reject) => {
			canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png')
		})
		return URL.createObjectURL(blob)
	} finally {
		loadingTask.destroy()
	}
}
