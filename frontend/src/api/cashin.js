import client from './client.js'

// The server always takes the owner identity from the session cookie;
// the ownerId param is sent only for parity with the feature docs.

const withImage = (ownerId) => (r) => ({
	...r,
	imageUrl: r.imageUrl ?? (r.hasImage ? `/api/cashins/${r.id}/image${ownerId ? `?ownerId=${encodeURIComponent(ownerId)}` : ''}` : null),
})

export async function list(orgId, ownerId) {
	const { data } = await client.get('/cashins', { params: { orgId, ownerId: ownerId ?? undefined } })
	return { ...data, records: data.records.map(withImage(ownerId)) }
}

export async function create(formData, ownerId) {
	const { data } = await client.post('/cashins', formData, {
		params: { ownerId: ownerId ?? undefined },
	})
	return data
}

export async function update(id, formData, ownerId) {
	const { data } = await client.patch(`/cashins/${id}`, formData, {
		params: { ownerId: ownerId ?? undefined },
	})
	return data
}

export async function remove(orgId, ids, ownerId) {
	const { data } = await client.post('/cashins/delete', { orgId, ids, ownerId: ownerId ?? undefined })
	return data
}

export async function cashflow(orgId, ownerId, limit = 5, offset = 0) {
	const { data } = await client.get('/cashflow', {
		params: { orgId, ownerId: ownerId ?? undefined, limit, offset },
	})
	return data
}

// FastAPI validation details arrive as a string or an array of
// {loc, msg} objects (doc 10 §2.6: joined with '; ').
export function detailText(err, fallback = 'Could not save the record.') {
	const detail = err?.response?.data?.detail
	if (typeof detail === 'string') return detail
	if (Array.isArray(detail)) {
		const parts = detail.map((d) => (typeof d === 'string' ? d : d?.msg)).filter(Boolean)
		if (parts.length) return parts.join('; ')
	}
	return fallback
}

export const cashInAPI = { list, create, update, remove, cashflow }
