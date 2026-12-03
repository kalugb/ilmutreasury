import client from './client.js'

// ownerId is sent only when present: the server always takes the
// owner from the session (contract compatibility, see organization.js).

export async function list(orgId, ownerId) {
	const params = { orgId }
	if (ownerId) params.ownerId = ownerId
	const { data } = await client.get('/reimbursements', { params })
	return data
}

export async function create(record, ownerId) {
	const body = { ...record }
	if (ownerId) body.ownerId = ownerId
	const { data } = await client.post('/reimbursements', body)
	return data
}

export async function update(id, patch, ownerId) {
	const params = {}
	if (ownerId) params.ownerId = ownerId
	const { data } = await client.patch(`/reimbursements/${id}`, patch, { params })
	return data
}

export async function remove(orgId, ids, ownerId) {
	const body = { orgId, ids }
	if (ownerId) body.ownerId = ownerId
	const { data } = await client.post('/reimbursements/delete', body)
	return data
}

// FastAPI detail can be a plain string or a validation array.
export function detailText(err, fallback = 'Could not save the record.') {
	const detail = err?.response?.data?.detail
	if (typeof detail === 'string') return detail
	if (Array.isArray(detail)) {
		return detail
			.map((issue) => [issue.loc?.slice(1).join('.'), issue.msg].filter(Boolean).join(': '))
			.join('; ')
	}
	return fallback
}

export const reimbursementAPI = { list, create, update, remove }
