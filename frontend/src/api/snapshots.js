import client from './client.js'

export async function listSnapshots(orgId) {
	const { data } = await client.get(`/organizations/${orgId}/snapshots`)
	return data
}

export async function createSnapshot(orgId, { name }) {
	const { data } = await client.post(`/organizations/${orgId}/snapshots`, { name })
	return data
}

export async function deleteSnapshot(id) {
	const { data } = await client.delete(`/snapshots/${id}`)
	return data
}
