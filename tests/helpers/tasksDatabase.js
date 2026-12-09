import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export function database(initial = []) {
  const records = structuredClone(initial)
  let version = 1
  function from(name) {
    assert.equal(name, 'tasks_state')
    const filters = []
    let update, insert, unique, single = false, limit = Infinity
    return {
      select() { return this },
      eq(key, value) { filters.push(r => r[key] === value); return this },
      gt(key, value) { filters.push(r => r[key] > value); return this },
      limit(n) { limit = n; return this },
      order(key) { assert.equal(key, 'id'); return this },
      maybeSingle() { single = true; return this },
      upsert(row, options) { insert = row; unique = options.onConflict.split(','); return this },
      update(patch) { update = patch; return this },
      then(resolve, reject) {
        try {
          let found = records.filter(r => filters.every(f => f(r))).sort((a,b) => a.id.localeCompare(b.id)).slice(0,limit)
          if (insert) {
            found = []
            if (!records.some(r => unique.every(k => r[k] === insert[k]))) {
              const row = {id: randomUUID(), estado: 'pending', updated_at: String(++version), ...insert}
              records.push(row)
              found.push(row)
            }
          }
          if (update) for (const r of found) Object.assign(r, update, {updated_at: String(++version)})
          if (single) assert.ok(found.length <= 1)
          resolve({data: structuredClone(single ? found[0] ?? null : found), error: null})
        } catch (error) { reject(error) }
      },
    }
  }
  return {from, records}
}
