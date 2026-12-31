import { deepFreezeCopy } from './deep-freeze-copy'

describe('deepFreezeCopy', () => {
  it('keeps a __proto__ key from parsed JSON as an own key', () => {
    const copy = deepFreezeCopy(JSON.parse('{"__proto__":["inbox"],"a":[1]}'))
    expect(Object.keys(copy)).toEqual(['__proto__', 'a'])
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype)
  })

  it('freezes nested objects and arrays without touching the source', () => {
    const source = { a: { b: [1, { c: 2 }] } }
    const copy = deepFreezeCopy(source)
    expect(copy).toEqual(source)
    expect(Object.isFrozen(copy.a.b)).toBe(true)
    expect(Object.isFrozen(copy.a.b[1])).toBe(true)
    expect(Object.isFrozen(source.a)).toBe(false)
  })
})
