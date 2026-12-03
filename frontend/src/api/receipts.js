// Receipts API (doc 06 §4.1). Team-scoped routes under
// /api/google-drive/teams/:teamId/receipts; listing never touches Drive,
// only sync / thumbnail / AI scan do.

import client, { refreshSession } from './client.js'
import { getTeams } from './teams.js'

export const SYNC_TIMEOUT_MS = 120000

export const receiptsAPI = {
	getReceipts(teamId, refresh = false) {
		return client
			.get(`/google-drive/teams/${teamId}/receipts`, { params: { refresh } })
			.then(({ data }) => data)
	},

	sync(teamId) {
		return client
			.post(`/google-drive/teams/${teamId}/receipts/sync`, null, {
				timeout: SYNC_TIMEOUT_MS,
			})
			.then(({ data }) => data)
	},

	updateReceipt(teamId, fileId, patch, { ownerId, historyId } = {}) {
		const params = {}
		if (ownerId != null) params.ownerId = ownerId
		if (historyId != null) params.historyId = historyId
		return client
			.patch(`/google-drive/teams/${teamId}/receipts/${fileId}`, patch, { params })
			.then(({ data }) => data)
	},

	upload(teamId, formData) {
		return client
			.post(`/google-drive/teams/${teamId}/receipts/upload`, formData, {
				headers: { 'Content-Type': 'multipart/form-data' },
			})
			.then(({ data }) => data)
	},

	checkDuplicate(teamId, file) {
		const formData = new FormData()
		formData.append('file', file)
		return client
			.post(`/google-drive/teams/${teamId}/receipts/duplicate-check`, formData, {
				headers: { 'Content-Type': 'multipart/form-data' },
			})
			.then(({ data }) => data)
	},

	scan(teamId, fileId, { signal, ownerId, trigger = 'receipt_edit', runId } = {}) {
		const params = { trigger }
		if (ownerId != null) params.ownerId = ownerId
		if (runId != null) params.runId = runId
		return client
			.post(`/google-drive/teams/${teamId}/receipts/${fileId}/scan`, null, {
				params,
				signal,
			})
			.then(({ data }) => data)
	},

	remove(teamId, ids, confirmLinked = false) {
		return client
			.post(`/google-drive/teams/${teamId}/receipts/delete`, {
				ids,
				confirmLinked,
			})
			.then(({ data }) => data)
	},

	reviewDuplicate(teamId, fileId, status) {
		return client
			.post(`/google-drive/teams/${teamId}/receipts/${fileId}/duplicate-review`, {
				status,
			})
			.then(({ data }) => data)
	},

	group(teamId, ids, name) {
		return client
			.post(`/google-drive/teams/${teamId}/receipts/group`, { ids, name })
			.then(({ data }) => data)
	},
}

// SSE sync via fetch POST (EventSource is GET-only). Not routed through
// client.js: this is a raw stream, the single-flight 401 retry is done
// by hand below.
export async function streamSync(teamId, { signal, onEvent } = {}) {
	let response = await fetch(
		`/api/google-drive/teams/${teamId}/receipts/sync/stream`,
		{
			method: 'POST',
			credentials: 'include',
			headers: { Accept: 'text/event-stream' },
			signal,
		},
	)
	if (response.status === 401) {
		await refreshSession()
		response = await fetch(
			`/api/google-drive/teams/${teamId}/receipts/sync/stream`,
			{
				method: 'POST',
				credentials: 'include',
				headers: { Accept: 'text/event-stream' },
				signal,
			},
		)
	}
	if (!response.ok || !response.body) {
		throw new Error(`Sync request failed (${response.status})`)
	}

	const reader = response.body
		.pipeThrough(new TextDecoderStream())
		.getReader()

	let buffer = ''
	const dispatch = (frame) => {
		let name = 'message'
		const dataLines = []
		for (const line of frame.split('\n')) {
			if (line.startsWith('event:')) name = line.slice(6).trim()
			else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
		}
		if (dataLines.length === 0) return
		try {
			onEvent?.(name, JSON.parse(dataLines.join('\n')))
		} catch {
			onEvent?.(name, dataLines.join('\n'))
		}
	}

	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		buffer += value
		for (;;) {
			const index = buffer.indexOf('\n\n')
			if (index === -1) break
			const frame = buffer.slice(0, index)
			buffer = buffer.slice(index + 2)
			if (frame.trim()) dispatch(frame)
		}
	}
	if (buffer.trim()) dispatch(buffer)
}

// --- UI mapping and helpers ---------------------------------------------

export function toReceipt(r) {
	return {
		id: r.googleDriveFileId,
		rawId: r.id,
		filename: r.receiptName,
		label: r.label,
		description: r.description,
		date: r.date || '—',
		amount: r.receiptAmount ?? 0,
		category: r.source === 'local_upload' ? 'Local upload' : 'Google Drive',
		source: r.source === 'local_upload' ? 'manual' : 'google',
		thumbnail: r.thumbnail, // backend path already starts with /api
		reimbursed: r.reimbursed,
		reimbursement: r.reimbursement,
		duplicate: r.duplicate,
		groupName: r.groupName,
		groupSource: r.groupSource,
	}
}

export const isExcluded = (r) => Boolean(r.duplicate?.excluded)

export const needsDuplicateReview = (r) => r.duplicate?.status === 'pending'

// A Drive receipt with amount 0 is treated as "missing": a genuine RM0
// receipt is indistinguishable (doc 06 §6).
export const isUnset = (r) => r.source === 'google' && !r.amount && !isExcluded(r)

export function receiptAmountText(r) {
	return isUnset(r)
		? 'Amount not set'
		: `RM${(r.amount ?? 0).toLocaleString('en-MY', {
				minimumFractionDigits: 2,
				maximumFractionDigits: 2,
			})}`
}

export async function fetchReceipts(teamId, refresh = false) {
	const rows = await receiptsAPI.getReceipts(teamId, refresh)
	return rows.map(toReceipt)
}

// Org-wide flattened receipt list (used by Dashboard, TeamManagement
// and CashFlow). Receipts are team-scoped on the backend, so this
// walks the org's teams and concatenates, stamping each receipt with
// its team id.
export async function listReceipts(orgId) {
	const teams = await getTeams(orgId).catch(() => [])
	const lists = await Promise.all(
		teams.map((t) => fetchReceipts(t.id).catch(() => [])),
	)
	return lists.flatMap((list, index) => list.map((r) => ({ ...r, teamId: teams[index].id })))
}

// Group identity: trimmed, lowercased; empty string = no group (doc 07).
export function groupKey(r) {
	return (r.groupName ?? '').trim().toLowerCase()
}

export const memberCollator = new Intl.Collator(undefined, {
	numeric: true,
	sensitivity: 'base',
})

// Display items for the grouped view (doc 07 §4.1): takes the already
// filtered + sorted list and returns {type:'receipt', receipt} or
// {type:'group', key, name, members, total, unset} in the same order.
// A group sits where its first member in the sorted list is.
export function groupReceipts(receipts) {
	const items = []
	const groups = new Map()
	for (const r of receipts) {
		const key = groupKey(r)
		if (!key) {
			items.push({ type: 'receipt', receipt: r })
			continue
		}
		let bucket = groups.get(key)
		if (!bucket) {
			bucket = {
				type: 'group',
				key,
				name: (r.groupName ?? '').trim(),
				members: [],
				total: 0,
				unset: 0,
			}
			groups.set(key, bucket)
			items.push(bucket)
		}
		bucket.members.push(r)
		if (!isExcluded(r)) bucket.total += r.amount ?? 0
		if (isUnset(r)) bucket.unset += 1
	}
	for (const bucket of groups.values()) {
		bucket.members = bucket.members
			.slice()
			.sort((a, b) => memberCollator.compare(a.filename, b.filename))
	}
	return items
}

// Sort rules (doc 06 §4.3): no-date receipts last; amount sorts put
// unset receipts last, ties broken by newest first.
export function compareReceipts(order = 'desc') {
	return (a, b) => {
		const aDate = a.date && a.date !== '—' ? a.date : ''
		const bDate = b.date && b.date !== '—' ? b.date : ''
		if (order === 'desc' || order === 'asc') {
			if (!aDate && bDate) return 1
			if (aDate && !bDate) return -1
			return order === 'desc'
				? bDate.localeCompare(aDate)
				: aDate.localeCompare(bDate)
		}
		const aUnset = isUnset(a)
		const bUnset = isUnset(b)
		if (aUnset !== bUnset) return aUnset ? 1 : -1
		const diff = b.amount - a.amount
		if (diff !== 0) return order === 'amount-desc' ? diff : -diff
		return bDate.localeCompare(aDate)
	}
}
