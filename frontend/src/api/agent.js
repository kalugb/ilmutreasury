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

// Streams a canned assistant reply chunk by chunk so the chat UI can
// be built against the same shape SSE will use later.
export function streamAssistantReply(conversationId, { onToken, onFile, onDone }) {
	const replies = [
		'**Quick answer**\n\nEverything below is from the current organization data.\n\n- Total spent this month: **RM912.80**\n- 8 receipts filed, 1 still missing an amount\n- Logistics team is **RM9.40** under budget\n\nWant me to break any team down further?',
		'Here is what I found:\n\n1. *poster-print.pdf* has no amount set — the shop invoice is expected next week.\n2. A possible duplicate pair exists: `poster-print.pdf` and `poster-print-copy.pdf`.\n\nI have not changed anything. You can review the pair from the Receipts page.',
		'I pulled the reimbursement records into a spreadsheet for you. Check the numbers before sharing it — I can make mistakes with financial data.',
	]
	const text = replies[Math.floor(Math.random() * replies.length)]
	const chunks = text.match(/[\s\S]{1,6}/g) ?? []
	let index = 0
	let cancelled = false

	const tick = () => {
		if (cancelled) return
		if (index >= chunks.length) {
			if (Math.random() < 0.34) {
				onFile?.({ name: `treasurer-export-${Date.now()}.xlsx`, size: 20480 })
			}
			onDone?.()
			return
		}
		onToken?.(chunks[index])
		index += 1
		setTimeout(tick, 40 + Math.random() * 60)
	}
	setTimeout(tick, 600)

	return () => {
		cancelled = true
	}
}

export async function listAiHistory(orgId) {
	const { data } = await client.get(`/organizations/${orgId}/ai/history`)
	return data
}
