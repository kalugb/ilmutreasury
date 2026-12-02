// AI history API (doc 16 §6). ownerId params are sent for older client
// code compatibility; the backend always takes identity from the
// session cookie.

import client from './client.js'

export const TRIGGER_LABEL = {
	upload_form: 'Upload form scan',
	receipt_edit: 'Receipt edit scan',
	bulk: 'Bulk run scan',
}

export const aiHistoryAPI = {
	list(orgId, ownerId, { kind = 'all', offset = 0, limit = 20 } = {}) {
		return client
			.get('/ai-history', {
				params: { orgId, ownerId, kind, offset, limit },
			})
			.then(({ data }) => data)
	},

	get(id, orgId, ownerId) {
		return client
			.get(`/ai-history/${id}`, { params: { orgId, ownerId } })
			.then(({ data }) => data)
	},

	createRun(orgId, ownerId, teamId, total) {
		return client
			.post('/ai-history/runs', { orgId, teamId, total }, { params: { ownerId } })
			.then(({ data }) => data)
	},

	finishRun(runId, orgId, ownerId, outcome, lastError = null) {
		return client
			.post(`/ai-history/runs/${runId}/finish`, { orgId, outcome, lastError }, { params: { ownerId } })
			.then(({ data }) => data)
	},
}
