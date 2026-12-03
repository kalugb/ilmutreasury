// Frontend check for the receipts grouping helpers (doc 07 §3.4).
// Run from frontend/: bun src/api/receiptGroups.check.js

import assert from 'node:assert/strict'
import { groupReceipts, groupKey } from './receipts.js'

const receipt = (filename, groupName, amount = 10, duplicate = null) => ({
	id: `id-${filename}`,
	filename,
	groupName,
	amount,
	source: 'google',
	duplicate,
})

let checks = 0
const ok = (label) => {
	checks += 1
	console.log(`ok: ${label}`)
}

// Empty list gives no items.
assert.deepEqual(groupReceipts([]), [])
ok('empty list')

// A receipt without a name stays a plain receipt item.
const items = groupReceipts([receipt('solo.jpg', null)])
assert.equal(items.length, 1)
assert.equal(items[0].type, 'receipt')
assert.equal(items[0].receipt.filename, 'solo.jpg')
assert.equal(groupKey(items[0].receipt), '')
ok('unnamed receipt stays type receipt')

// Items order: a group sits where its first member is, original order
// kept (['group','receipt','group']).
const ordered = groupReceipts([
	receipt('a1.jpg', 'Trip'),
	receipt('loose.jpg', null),
	receipt('b1.jpg', 'Team'),
])
assert.deepEqual(ordered.map((i) => i.type), ['group', 'receipt', 'group'])
ok('item order group/receipt/group')

// Name trimming and case merge: ' trip ' joins 'Trip'.
const merged = groupReceipts([receipt('a.jpg', 'Trip'), receipt('b.jpg', ' trip ')])
assert.equal(merged.length, 1)
assert.equal(merged[0].type, 'group')
assert.equal(merged[0].name, 'Trip')
assert.equal(merged[0].members.length, 2)
ok('trim/case merge')

// Members in natural filename order: dup, part 2, part 10.
const natural = groupReceipts([
	receipt('part 10.jpg', 'Trip'),
	receipt('dup.jpg', 'Trip'),
	receipt('part 2.jpg', 'Trip'),
])
assert.deepEqual(
	natural[0].members.map((m) => m.filename),
	['dup.jpg', 'part 2.jpg', 'part 10.jpg'],
)
ok('natural member order')

// Group total leaves out a confirmed duplicate.
const totalled = groupReceipts([
	receipt('a.jpg', 'Trip', 10),
	receipt('b.jpg', 'Trip', 5, { status: 'confirmed', excluded: true }),
])
assert.equal(totalled[0].total, 10)
ok('total excludes confirmed duplicate')

// A named single-receipt group is still a group.
const single = groupReceipts([receipt('only.jpg', 'Solo', 7)])
assert.equal(single.length, 1)
assert.equal(single[0].type, 'group')
assert.equal(single[0].total, 7)
assert.equal(single[0].members.length, 1)
ok('named single-receipt group')

console.log(`\n${checks} passed`)
