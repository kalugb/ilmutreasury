import client from './client.js'

export async function listCashIn(orgId) {
	const { data } = await client.get(`/organizations/${orgId}/cash-in`)
	return data
}

export async function addCashIn(orgId, payload) {
	const { data } = await client.post(`/organizations/${orgId}/cash-in`, payload)
	return data
}

export async function updateCashIn(id, payload) {
	const { data } = await client.patch(`/cash-in/${id}`, payload)
	return data
}

export async function deleteCashIn(id) {
	const { data } = await client.delete(`/cash-in/${id}`)
	return data
}
