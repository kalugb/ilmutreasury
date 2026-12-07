import client from './client.js'

function readFileAsBase64(file) {
	return new Promise((resolve, reject) => {
		const reader = new FileReader()
		reader.onload = () => resolve(String(reader.result).split(',')[1] || '')
		reader.onerror = () => reject(reader.error ?? new Error('Could not read file'))
		reader.readAsDataURL(file)
	})
}

export async function listConversations() {
	const { data } = await client.get('/conversations')
	return data
}

export async function getConversation(id) {
	const { data } = await client.get(`/conversations/${id}`)
	return data
}

export async function createConversation(orgId) {
	const { data } = await client.post('/conversations', { orgId })
	return data
}

export async function deleteConversation(id) {
	const { data } = await client.delete(`/conversations/${id}`)
	return data
}

export async function postUserMessage(conversationId, { text }) {
	const { data } = await client.post(`/conversations/${conversationId}/messages`, { text })
	return data
}

// AI scan history lives in api/aiHistory.js (doc 16).

// Sends the user message and streams the assistant reply from the
// backend's SSE endpoint (token events, then a final done/error event).
// The done event carries the turn's files (doc 15): onDone(files)
// receives [{ id, name, size, kind }]. The backend persists both
// messages. attachments is an array of File objects (images/PDFs) —
// base64-encoded into the JSON body; the backend routes the turn to
// the multimodal model when images are present, converts PDFs to
// text. Returns an abort function for the Stop button.
export async function streamAssistantReply(conversationId, { text, attachments, orgId, onToken, onDone, onError }) {
	const encoded = await Promise.all((attachments ?? []).map(async (file) => ({
		name: file.name,
		mime: file.type,
		data: await readFileAsBase64(file),
	})))
	const response = await fetch(`/api/conversations/${conversationId}/messages`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		credentials: 'include',
		body: JSON.stringify({ text, attachments: encoded, orgId: orgId ?? null }),
	})
	if (!response.ok || !response.body) {
		onError?.(new Error(`Stream failed with status ${response.status}`))
		return () => {}
	}

	const reader = response.body.getReader()
	const decoder = new TextDecoder()
	let buffer = ''
	let finished = false

	const pump = async () => {
		try {
			for (;;) {
				const { done, value } = await reader.read()
				if (done) break
				buffer += decoder.decode(value, { stream: true })
				// SSE events are separated by a blank line.
				const parts = buffer.split('\n\n')
				buffer = parts.pop() ?? ''
				for (const part of parts) {
					const line = part.split('\n').find((l) => l.startsWith('data:'))
					if (!line) continue
					try {
						const event = JSON.parse(line.slice(5).trim())
						if (event.token) onToken?.(event.token)
						if (event.error) {
							finished = true
							onError?.(new Error(event.error))
							return
						}
						if (event.done) {
							finished = true
							onDone?.(event.files || [])
							return
						}
					} catch {
						// Partial JSON in the buffer; next chunk completes it.
					}
				}
			}
			if (!finished) onError?.(new Error('Stream ended unexpectedly'))
		} catch (err) {
			if (!finished) onError?.(err)
		}
	}
	pump()

	return () => {
		finished = true
		reader.cancel().catch(() => {})
	}
}

// Download URL for an agent export file (doc 15). Same-origin, so the
// session cookie is sent with the request.
export function agentFileUrl(fileId) {
	return `/api/agent/files/${encodeURIComponent(fileId)}`
}

// Unstored receipt scan used by the upload modal (file is not yet a
// receipt): backend route POST /api/agent/receipts/scan.
export async function scanReceipt(file, { ownerId, orgId, teamId } = {}) {
	const formData = new FormData()
	formData.append('file', file)
	if (ownerId != null) formData.append('ownerId', ownerId)
	if (orgId != null) formData.append('orgId', orgId)
	if (teamId != null) formData.append('teamId', teamId)
	const { data } = await client.post('/agent/receipts/scan', formData, {
		headers: { 'Content-Type': 'multipart/form-data' },
	})
	return data
}
