import client from './client.js'

export async function listReceipts(orgId) {
	const { data } = await client.get(`/organizations/${orgId}/receipts`)
	return data
}

export async function addReceipt(orgId, payload) {
	const { data } = await client.post(`/organizations/${orgId}/receipts`, payload)
	return data
}

export async function updateReceipt(receiptId, payload) {
	const { data } = await client.patch(`/receipts/${receiptId}`, payload)
	return data
}

export async function deleteReceipts(ids) {
	const { data } = await client.delete('/receipts', { data: { ids } })
	return data
}

export async function reviewDuplicate(receiptId, { otherId, decision }) {
	const { data } = await client.post(`/receipts/${receiptId}/duplicate`, { otherId, decision })
	return data
}

export async function createGroup(orgId, { name, teamId, receiptIds }) {
	const { data } = await client.post(`/organizations/${orgId}/groups`, { name, teamId, receiptIds })
	return data
}

export async function scanReceipt(receiptId) {
	const { data } = await client.post('/receipts/scan', { receiptId })
	return data
}

export async function scanMissingAmounts(orgId, receiptIds) {
	const { data } = await client.post('/receipts/scan-missing', { orgId, receiptIds })
	return data
}
