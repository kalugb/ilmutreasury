// Mock route table: the contract the FastAPI backend will implement.
// Everything is in-memory, so a reload resets the data.

import { db, session, nextId, findTeamSpent } from './db.js'

const fail = (status, detail) => Object.assign(new Error(detail), { _mock: true, status, data: { detail } })
const publicUser = (u) => ({ id: u.id, username: u.username, displayName: u.displayName, email: u.email })
const findOrg = (id) => db.organizations.find((o) => o.id === id)
const user = () => db.users.find((u) => u.id === session.token)

function requireOrg(orgId) {
	const org = findOrg(orgId)
	if (!org) throw fail(404, 'Organization not found')
	return org
}

const handlers = {
	// ---- auth -----------------------------------------------------------
	'POST /auth/signin': ({ body }) => {
		const found = db.users.find(
			(u) => u.username === body.username || u.email === body.username,
		)
		if (!found || body.password !== 'password') {
			throw fail(400, 'Username or password is incorrect.')
		}
		if (body.code != null && String(body.code) !== '123456') {
			throw fail(400, 'That code is not valid. Check your email and try again.')
		}
		session.token = found.id
		return { user: publicUser(found), organizations: db.organizations.map(briefOrg) }
	},
	'POST /auth/signup': ({ body }) => {
		if (db.users.some((u) => u.email === body.email)) {
			throw fail(400, 'That email is already registered.')
		}
		const created = {
			id: nextId('user'),
			username: body.username,
			displayName: body.displayName || body.username,
			email: body.email,
		}
		db.users.push(created)
		return { verificationRequired: true, email: created.email }
	},
	'POST /auth/verify': ({ body }) => {
		if (String(body.code) !== '123456') {
			throw fail(400, 'That code is not valid. Check your email and try again.')
		}
		const found = db.users.find((u) => u.email === body.email)
		if (!found) throw fail(400, 'No sign-up found for that email.')
		session.token = found.id
		return { user: publicUser(found), organizations: [] }
	},
	'POST /auth/signout': () => {
		session.token = null
		return { ok: true }
	},
	'POST /auth/refresh': () => {
		if (session.token === null) throw fail(401, 'Session expired')
		return { ok: true }
	},
	'POST /auth/forgot': ({ body }) => ({ sentTo: body.email }),
	'POST /auth/reset': () => ({ ok: true }),
	'GET /auth/session': () => {
		if (session.token === null) throw fail(401, 'Not signed in')
		return { user: publicUser(user()), organizations: db.organizations.map(briefOrg) }
	},

	// ---- profile / settings ---------------------------------------------
	'GET /me': () => publicUser(user()),
	'PATCH /me': ({ body }) => Object.assign(user(), { displayName: body.displayName }),

	'GET /me/google': () => ({
		connected: db.googleConnected,
		email: db.googleConnected ? db.googleEmail : null,
	}),
	'POST /me/google/connect': () => {
		db.googleConnected = true
		db.googleEmail = user().email
		return { connected: true, email: db.googleEmail }
	},
	'POST /me/google/disconnect': () => {
		db.googleConnected = false
		db.googleEmail = null
		return { connected: false }
	},

	// ---- organizations ---------------------------------------------------
	'GET /organizations': () => db.organizations.map(briefOrg),
	'POST /organizations': ({ body }) => {
		if (db.organizations.some((o) => o.name === body.name)) {
			throw fail(400, 'An organization with that name already exists.')
		}
		const org = { id: nextId('org'), name: body.name, createdAt: today(), syncedAt: today() }
		db.organizations.push(org)
		return briefOrg(org)
	},
	'PATCH /organizations/:id': ({ params }) => {
		const org = requireOrg(params.id)
		org.name = params.body?.name ?? org.name
		return briefOrg(org)
	},
	'GET /organizations/:id/impact': ({ params }) => {
		const org = requireOrg(params.id)
		const spent = db.reimbursements
			.filter((r) => r.orgId === org.id && r.status === 'reimbursed')
			.reduce((sum, r) => sum + r.amount, 0)
		return {
			teams: db.teams.filter((t) => t.orgId === org.id).length,
			receipts: db.receipts.filter((r) => r.orgId === org.id).length,
			reimbursements: db.reimbursements.filter((r) => r.orgId === org.id).length,
			reimbursedTotal: spent,
			cashIn: db.cashIn.filter((c) => c.orgId === org.id).length,
		}
	},
	'DELETE /organizations/:id': ({ params }) => {
		const org = requireOrg(params.id)
		db.teams = db.teams.filter((t) => t.orgId !== org.id)
		db.receipts = db.receipts.filter((r) => r.orgId !== org.id)
		db.reimbursements = db.reimbursements.filter((r) => r.orgId !== org.id)
		db.cashIn = db.cashIn.filter((c) => c.orgId !== org.id)
		db.snapshots = db.snapshots.filter((s) => s.orgId !== org.id)
		db.organizations = db.organizations.filter((o) => o.id !== org.id)
		return { deleted: org.id }
	},

	// ---- teams -----------------------------------------------------------
	'GET /organizations/:id/teams': ({ params }) => {
		requireOrg(params.id)
		return db.teams
			.filter((t) => t.orgId === params.id)
			.map((t) => ({ ...t, spent: findTeamSpent(params.id)[t.id] ?? 0 }))
	},
	'POST /organizations/:id/teams': ({ params, body }) => {
		requireOrg(params.id)
		const team = {
			id: nextId('team'), orgId: params.id, name: body.name,
			budget: body.budget ?? 0, folderId: body.folderId ?? null,
			members: body.members ?? [],
		}
		db.teams.push(team)
		return { ...team, spent: 0 }
	},
	'PATCH /teams/:id': ({ body, params }) => {
		const team = db.teams.find((t) => t.id === params.id)
		if (!team) throw fail(404, 'Team not found')
		Object.assign(team, {
			name: body.name ?? team.name,
			budget: body.budget ?? team.budget,
			folderId: body.folderId ?? team.folderId,
			members: body.members ?? team.members,
		})
		return { ...team, spent: findTeamSpent(team.orgId)[team.id] ?? 0 }
	},
	'DELETE /teams/:id': ({ params }) => {
		const team = db.teams.find((t) => t.id === params.id)
		if (!team) throw fail(404, 'Team not found')
		db.teams = db.teams.filter((t) => t.id !== params.id)
		db.receipts = db.receipts.filter((r) => r.teamId !== params.id)
		return { deleted: params.id }
	},
	'GET /users': () => db.users.map(publicUser),

	// ---- receipts ---------------------------------------------------------
	'GET /organizations/:id/receipts': ({ params }) => {
		requireOrg(params.id)
		return db.receipts.filter((r) => r.orgId === params.id)
	},
	'POST /organizations/:id/receipts': ({ params, body }) => {
		requireOrg(params.id)
		const duplicate = db.receipts.find(
			(r) => r.orgId === params.id && r.filename === body.filename,
		)
		if (duplicate) throw fail(400, 'A receipt with that filename already exists.')
		const receipt = {
			id: nextId('rec'), orgId: params.id, teamId: body.teamId,
			date: body.date ?? today(), filename: body.filename,
			amount: body.amount ?? null, label: body.label ?? '',
			notes: body.notes ?? '', source: 'upload', reimbursed: false,
			groupId: null, duplicateStatus: null,
		}
		db.receipts.push(receipt)
		return receipt
	},
	'PATCH /receipts/:id': ({ body, params }) => {
		const receipt = db.receipts.find((r) => r.id === params.id)
		if (!receipt) throw fail(404, 'Receipt not found')
		Object.assign(receipt, {
			date: body.date ?? receipt.date,
			amount: body.amount !== undefined ? body.amount : receipt.amount,
			label: body.label ?? receipt.label,
			notes: body.notes ?? receipt.notes,
			groupId: body.groupId !== undefined ? body.groupId : receipt.groupId,
		})
		return receipt
	},
	'DELETE /receipts/:id': ({ params }) => {
		db.receipts = db.receipts.filter((r) => r.id !== params.id)
		db.reimbursements.forEach((r) => {
			r.receiptIds = r.receiptIds.filter((id) => id !== params.id)
		})
		return { deleted: params.id }
	},
	'DELETE /receipts': ({ body }) => {
		const ids = new Set(body.ids)
		db.receipts = db.receipts.filter((r) => !ids.has(r.id))
		db.reimbursements.forEach((r) => {
			r.receiptIds = r.receiptIds.filter((id) => !ids.has(id))
		})
		return { deleted: [...ids].length }
	},
	'POST /receipts/:id/duplicate': ({ body, params }) => {
		const receipt = db.receipts.find((r) => r.id === params.id)
		if (!receipt) throw fail(404, 'Receipt not found')
		const other = db.receipts.find((r) => r.id === body.otherId)
		if (!other) throw fail(404, 'Other receipt not found')
		if (body.decision === 'confirmed') {
			other.duplicateStatus = 'confirmed'
		} else if (body.decision === 'dismissed') {
			receipt.duplicateStatus = null
			other.duplicateStatus = null
		}
		return { ok: true }
	},
	'POST /organizations/:id/groups': ({ params, body }) => {
		requireOrg(params.id)
		const group = { id: nextId('grp'), orgId: params.id, teamId: body.teamId, name: body.name }
		db.groups.push(group)
		body.receiptIds.forEach((id) => {
			const receipt = db.receipts.find((r) => r.id === id)
			if (receipt) receipt.groupId = group.id
		})
		return group
	},
	'POST /receipts/scan': ({ body }) => {
		if (!body.receiptId) throw fail(400, 'receiptId is required')
		const receipt = db.receipts.find((r) => r.id === body.receiptId)
		if (!receipt) throw fail(404, 'Receipt not found')
		return {
			date: receipt.date,
			amount: receipt.amount ?? 61.2,
			label: receipt.label || 'Scanned receipt',
			notes: 'Filled by AI from the image. Review before saving.',
			fieldsFilled: receipt.amount == null ? 1 : 0,
		}
	},
	'POST /receipts/scan-missing': ({ body }) => {
		const ids = body.receiptIds ?? []
		return { scanned: ids.length, filled: Math.max(ids.length - 1, 0) }
	},

	// ---- cash flow ----------------------------------------------------------
	'GET /organizations/:id/cash-in': ({ params }) => {
		requireOrg(params.id)
		return db.cashIn.filter((c) => c.orgId === params.id)
	},
	'POST /organizations/:id/cash-in': ({ params, body }) => {
		requireOrg(params.id)
		const entry = {
			id: nextId('ci'), orgId: params.id, name: body.name,
			source: body.source, amount: body.amount, date: body.date,
			proof: body.proof ?? null,
		}
		db.cashIn.push(entry)
		return entry
	},
	'PATCH /cash-in/:id': ({ body, params }) => {
		const entry = db.cashIn.find((c) => c.id === params.id)
		if (!entry) throw fail(404, 'Cash in record not found')
		Object.assign(entry, {
			name: body.name ?? entry.name,
			source: body.source ?? entry.source,
			amount: body.amount ?? entry.amount,
			date: body.date ?? entry.date,
			proof: body.proof !== undefined ? body.proof : entry.proof,
		})
		return entry
	},
	'DELETE /cash-in/:id': ({ params }) => {
		db.cashIn = db.cashIn.filter((c) => c.id !== params.id)
		return { deleted: params.id }
	},

	// ---- reimbursement --------------------------------------------------------
	'GET /organizations/:id/reimbursements': ({ params }) => {
		requireOrg(params.id)
		return db.reimbursements.filter((r) => r.orgId === params.id)
	},
	'POST /organizations/:id/reimbursements': ({ params, body }) => {
		requireOrg(params.id)
		const record = {
			id: nextId('rb'), orgId: params.id, name: body.name,
			teamId: body.teamId, receiptIds: body.receiptIds ?? [],
			date: body.date, amount: body.amount, status: body.status ?? 'pending',
		}
		db.reimbursements.push(record)
		return record
	},
	'PATCH /reimbursements/:id': ({ body, params }) => {
		const record = db.reimbursements.find((r) => r.id === params.id)
		if (!record) throw fail(404, 'Reimbursement record not found')
		Object.assign(record, {
			name: body.name ?? record.name,
			teamId: body.teamId ?? record.teamId,
			receiptIds: body.receiptIds ?? record.receiptIds,
			date: body.date ?? record.date,
			amount: body.amount ?? record.amount,
			status: body.status ?? record.status,
		})
		return record
	},
	'DELETE /reimbursements/:id': ({ params }) => {
		db.reimbursements = db.reimbursements.filter((r) => r.id !== params.id)
		return { deleted: params.id }
	},

	// ---- snapshots ---------------------------------------------------------
	'GET /organizations/:id/snapshots': ({ params }) => {
		requireOrg(params.id)
		return db.snapshots.filter((s) => s.orgId === params.id)
	},
	'POST /organizations/:id/snapshots': ({ params, body }) => {
		const org = requireOrg(params.id)
		const receipts = db.receipts.filter((r) => r.orgId === org.id)
		const spent = receipts.reduce((sum, r) => sum + (r.amount ?? 0), 0)
		const reimbursed = db.reimbursements
			.filter((r) => r.orgId === org.id && r.status === 'reimbursed')
			.reduce((sum, r) => sum + r.amount, 0)
		const snapshot = {
			id: nextId('snap'), orgId: org.id, name: body.name, savedAt: today(),
			stats: {
				teams: db.teams.filter((t) => t.orgId === org.id).length,
				receipts: receipts.length,
				reimbursements: db.reimbursements.filter((r) => r.orgId === org.id).length,
				totalSpent: spent, reimbursed,
				cashIn: db.cashIn.filter((c) => c.orgId === org.id).length,
			},
		}
		db.snapshots.push(snapshot)
		return snapshot
	},
	'DELETE /snapshots/:id': ({ params }) => {
		db.snapshots = db.snapshots.filter((s) => s.id !== params.id)
		return { deleted: params.id }
	},

	// ---- AI -----------------------------------------------------------------
	'GET /organizations/:id/ai/history': ({ params }) => {
		requireOrg(params.id)
		return db.aiHistory.filter((h) => h.orgId === params.id)
	},
	'GET /conversations': () => db.conversations,
	'GET /conversations/:id': ({ params }) => {
		const conversation = db.conversations.find((c) => c.id === params.id)
		if (!conversation) throw fail(404, 'Conversation not found')
		return conversation
	},
	'POST /conversations': ({ body }) => {
		const conversation = {
			id: nextId('conv'), orgId: body.orgId, title: 'New chat',
			createdAt: today(), status: 'finished', messages: [],
		}
		db.conversations.unshift(conversation)
		return conversation
	},
	'DELETE /conversations/:id': ({ params }) => {
		db.conversations = db.conversations.filter((c) => c.id !== params.id)
		return { deleted: params.id }
	},
	'POST /conversations/:id/messages': ({ body, params }) => {
		const conversation = db.conversations.find((c) => c.id === params.id)
		if (!conversation) throw fail(404, 'Conversation not found')
		const userMessage = { id: nextId('m'), role: 'user', text: body.text, at: today() }
		conversation.messages.push(userMessage)
		conversation.status = 'in_progress'
		return { userMessage }
	},
}

// Path-parameter routes: registered separately so the exact-match
// table stays readable.
const paramHandlers = [
	[/^PATCH \/organizations\/([^/]+)$/, handlers['PATCH /organizations/:id']],
	[/^GET \/organizations\/([^/]+)\/impact$/, handlers['GET /organizations/:id/impact']],
	[/^DELETE \/organizations\/([^/]+)$/, handlers['DELETE /organizations/:id']],
	[/^GET \/organizations\/([^/]+)\/teams$/, handlers['GET /organizations/:id/teams']],
	[/^POST \/organizations\/([^/]+)\/teams$/, handlers['POST /organizations/:id/teams']],
	[/^PATCH \/teams\/([^/]+)$/, handlers['PATCH /teams/:id']],
	[/^DELETE \/teams\/([^/]+)$/, handlers['DELETE /teams/:id']],
	[/^GET \/organizations\/([^/]+)\/receipts$/, handlers['GET /organizations/:id/receipts']],
	[/^POST \/organizations\/([^/]+)\/receipts$/, handlers['POST /organizations/:id/receipts']],
	[/^PATCH \/receipts\/([^/]+)$/, handlers['PATCH /receipts/:id']],
	[/^DELETE \/receipts\/([^/]+)$/, handlers['DELETE /receipts/:id']],
	[/^POST \/receipts\/([^/]+)\/duplicate$/, handlers['POST /receipts/:id/duplicate']],
	[/^POST \/organizations\/([^/]+)\/groups$/, handlers['POST /organizations/:id/groups']],
	[/^GET \/organizations\/([^/]+)\/cash-in$/, handlers['GET /organizations/:id/cash-in']],
	[/^POST \/organizations\/([^/]+)\/cash-in$/, handlers['POST /organizations/:id/cash-in']],
	[/^PATCH \/cash-in\/([^/]+)$/, handlers['PATCH /cash-in/:id']],
	[/^DELETE \/cash-in\/([^/]+)$/, handlers['DELETE /cash-in/:id']],
	[/^GET \/organizations\/([^/]+)\/reimbursements$/, handlers['GET /organizations/:id/reimbursements']],
	[/^POST \/organizations\/([^/]+)\/reimbursements$/, handlers['POST /organizations/:id/reimbursements']],
	[/^PATCH \/reimbursements\/([^/]+)$/, handlers['PATCH /reimbursements/:id']],
	[/^DELETE \/reimbursements\/([^/]+)$/, handlers['DELETE /reimbursements/:id']],
	[/^GET \/organizations\/([^/]+)\/snapshots$/, handlers['GET /organizations/:id/snapshots']],
	[/^POST \/organizations\/([^/]+)\/snapshots$/, handlers['POST /organizations/:id/snapshots']],
	[/^DELETE \/snapshots\/([^/]+)$/, handlers['DELETE /snapshots/:id']],
	[/^GET \/organizations\/([^/]+)\/ai\/history$/, handlers['GET /organizations/:id/ai/history']],
	[/^GET \/conversations\/([^/]+)$/, handlers['GET /conversations/:id']],
	[/^DELETE \/conversations\/([^/]+)$/, handlers['DELETE /conversations/:id']],
	[/^POST \/conversations\/([^/]+)\/messages$/, handlers['POST /conversations/:id/messages']],
]

export default function resolve(key) {
	if (handlers[key]) return handlers[key]
	for (const [pattern, handler] of paramHandlers) {
		const match = key.match(pattern)
		if (match) {
			return (ctx) => handler({ ...ctx, params: { ...ctx.params, id: match[1] } })
		}
	}
	return null
}

function briefOrg(org) {
	return {
		id: org.id,
		name: org.name,
		createdAt: org.createdAt,
		syncedAt: org.syncedAt,
		receipts: db.receipts.filter((r) => r.orgId === org.id).length,
		teams: db.teams.filter((t) => t.orgId === org.id).length,
	}
}

function today() {
	return new Date().toISOString().slice(0, 10)
}

// The adapter takes the raw key; route it through the resolver.
const rawResolve = resolve
export { handlers, rawResolve }
