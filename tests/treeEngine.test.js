import test from 'node:test'
import assert from 'node:assert/strict'
import { buildGenerations, groupGenerationPeople, validateRelationshipChanges, possibleDuplicates } from '../src/treeEngine.js'
const people = ['a','b','c','d','e','f'].map(id => ({ id, firstName: id, surname: 'Test' }))
const parent = (a,b) => ({ type: 'parent', parentId: a, childId: b })
const spouse = (a,b) => ({ type: 'spouse', personAId: a, personBId: b })
const relations = [spouse('a','b'), parent('a','c'), parent('b','c'), parent('a','d'), parent('b','d'), spouse('c','e'), parent('e','f')]
const ranks = rows => Object.fromEntries(rows.flatMap(row => row.peopleIds.map(id => [id,row.generation])))
test('partners and siblings align, generations increase', () => {
  const r = ranks(buildGenerations(people,relations))
  assert.equal(r.a,r.b)
  assert.equal(r.c,r.d)
  assert.equal(r.c,r.e)
  assert.ok(r.f > r.c)
})
test('reject duplicate, self, cyclic and cross-tree connections', () => {
  for (const edge of [parent('a','c'),parent('a','a'),parent('c','a'),spouse('a','c'),parent('unknown','a'),parent('f','a')]) {
    assert.notEqual(validateRelationshipChanges(people,relations,[edge]), '')
  }
  assert.equal(validateRelationshipChanges(people,relations,[spouse('d','f')]), '')
})
test('legacy cycles do not freeze or drop people', () => {
  const rows = buildGenerations(people,[...relations,parent('c','a'),parent('f','a')])
  assert.deepEqual(rows.flatMap(row => row.peopleIds).sort(),people.map(p=>p.id).sort())
})
test('multiple partners are grouped without repeating cards', () => {
  assert.deepEqual(groupGenerationPeople(['a','b','c'],[spouse('a','b'),spouse('b','c')]),[['a','b','c']])
})
test('possible duplicates are warnings, including case and whitespace differences', () => {
  assert.deepEqual(possibleDuplicates({firstName:' A ',surname:'test'},people).map(p=>p.id),['a'])
  assert.equal(possibleDuplicates({id:'a',firstName:'a',surname:'Test'},people).length,0)
})
