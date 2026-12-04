import test from 'node:test'
import assert from 'node:assert/strict'
import { emptyTreeData, migrateAccountData, withActiveTree, validateAccountData } from '../src/treeData.js'
const trees = [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }]
test('legacy data stays in last active tree without duplication', () => {
  const old = { familyTrees: trees, activeTreeId: 'two', people: [{ id: 'a' }], relationships: [{ id: 'r' }], photos: [{ id: 'photo' }] }
  const migrated = migrateAccountData(old)
  assert.equal(migrated.migrated, true)
  assert.deepEqual(migrated.treeData.two.people, old.people)
  assert.deepEqual(migrated.treeData.two.relationships, old.relationships)
  assert.deepEqual(migrated.treeData.two.photos, old.photos)
  assert.equal(migrated.treeData.one.people.length, 0)
})
test('tree without an owner metadata record is recovered', () => {
  const recovered = migrateAccountData({ people: [{ id: 'a' }] })
  assert.equal(recovered.treeData[recovered.activeTreeId].people[0].id, 'a')
})
test('editing a tree leaves other records unchanged', () => {
  const original = { one: emptyTreeData(), two: { ...emptyTreeData(), people: [{ id: 'b' }] } }
  const changed = withActiveTree(original, 'one', { people: [{ id: 'a' }] })
  assert.equal(original.one.people.length, 0)
  assert.equal(changed.one.people[0].id, 'a')
  assert.deepEqual(changed.two, original.two)
  const restored = migrateAccountData({ schemaVersion: 2, familyTrees: trees, activeTreeId: 'two', treeData: changed })
  assert.deepEqual(restored.treeData.one.people, changed.one.people)
  assert.deepEqual(restored.treeData.two.people, changed.two.people)
})
test('invalid tree IDs and missing records are rejected', () => {
  const valid = { schemaVersion: 2, familyTrees: trees, activeTreeId: 'one', treeData: { one: emptyTreeData(), two: emptyTreeData() } }
  assert.equal(validateAccountData(valid), '')
  assert.notEqual(validateAccountData({ ...valid, activeTreeId: 'missing' }), '')
  assert.notEqual(validateAccountData({ ...valid, treeData: { ...valid.treeData, extra: emptyTreeData() } }), '')
  assert.notEqual(validateAccountData({ ...valid, treeData: { one: emptyTreeData() } }), '')
})
