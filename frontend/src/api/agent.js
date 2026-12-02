import client from './client.js'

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

// AI scan history is its own backend feature; until that router lands
// this 404s and the page renders its empty state.
export async function listAiHistory(orgId) {
	const { data } = await client.get('/ai-history', { params: { orgId } })
	return data
}

// Sends the user message and streams the assistant reply from the
// backend's SSE endpoint (token events, then a final done/error event).
// The backend persists both messages. Returns an abort function for the
// Stop button.
export async function streamAssistantReply(conversationId, { text, onToken, onDone, onError }) {
	const response = await fetch(`/api/conversations/${conversationId}/messages`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		credentials: 'include',
		body: JSON.stringify({ text }),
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
							onDone?.()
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
