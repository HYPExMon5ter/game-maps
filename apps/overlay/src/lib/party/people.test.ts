import { afterEach, describe, expect, it } from 'vitest'
import { useStore } from '../../state/store'
import type { RemotePlayer } from '../protocol'
import { useSyncStore } from '../sync/sync'
import { byLikelihood, fitRow, lettersOf, personLabel, searchPeople, sections, selectPeople, takeSeats, type Person } from './people'

const person = (name: string, more: Partial<Person> = {}): Person => ({ id: name, name, nth: null, kind: 'player', color: '#fff', way: 'move', needsHelp: false, ...more })
const names = (people: Person[]) => people.map((p) => p.name)
const nobody = { recent: [], kept: [] }

describe('everyone in the world', () => {
  const other = (id: string, name = id, x = 0): RemotePlayer => ({ id, name, color: [1, 2, 3], position: { x, y: 0, z: 0 }, forward: null })
  const show = (others: RemotePlayer[]) => useStore.setState({ snapshot: { frame: 1, local: null, others } })
  const people = () => selectPeople(useStore.getState())

  afterEach(() => {
    useStore.setState(useStore.getInitialState(), true)
    useSyncStore.setState(useSyncStore.getInitialState(), true)
  })

  it('stays the same list while they only move', () => {
    show([other('a'), other('b')])
    const before = people()
    show([other('a', 'a', 50), other('b', 'b', 9)])
    expect(people()).toBe(before)
    show([other('a', 'a', 50)])
    expect(people()).not.toBe(before)
  })

  it('numbers those with the same name, and keeps the numbers', () => {
    show([other('1', 'Alex'), other('2', 'Alex'), other('3', 'Bo')])
    expect(people().map(personLabel)).toEqual(['Alex 1', 'Alex 2', 'Bo'])
    show([other('2', 'Alex'), other('3', 'Bo')])
    expect(people().map(personLabel)).toEqual(['Alex 2', 'Bo'])
  })

  it('has friends with the app the game does not list', () => {
    useSyncStore.setState({ peers: { p: { id: 'p', name: 'Ana', ready: true, teleports: true } } })
    show([])
    expect(people()).toMatchObject([{ id: 'peer:p', name: 'Ana', way: 'ask' }])
  })
})

describe('the order', () => {
  it('puts those kept and lately moved first, and companions last', () => {
    const people = [person('Kelvin', { kind: 'companion', way: null }), person('Cy', { way: null }), person('Bo'), person('Ana'), person('Dee'), person('Eve')]
    expect(names(byLikelihood(people, { recent: ['Eve'], kept: ['Dee'] }))).toEqual(['Dee', 'Eve', 'Ana', 'Bo', 'Cy', 'Kelvin'])
  })

  it('nobody in the row changes places when someone joins or leaves', () => {
    const [ana, bo, cy, dee] = ['Ana', 'Bo', 'Cy', 'Dee'].map((n) => person(n))
    const seats = takeSeats([], [bo, cy, dee], 2, nobody)
    expect(seats).toEqual(['Bo', 'Cy', 'Dee'])
    expect(takeSeats(seats, [ana, bo, cy, dee], 2, nobody)).toEqual(['Bo', 'Cy', 'Dee', 'Ana'])
    expect(takeSeats(seats, [bo, dee], 2, nobody)).toEqual(['Bo', 'Dee'])
    expect(takeSeats(seats, [bo, cy, dee], 2, nobody)).toBe(seats)
  })

  it('gives someone just moved the last seat nobody needs', () => {
    const people = ['Ana', 'Bo', 'Cy', 'Dee'].map((n) => person(n))
    expect(takeSeats(['Ana', 'Bo', 'Cy', 'Dee'], people, 2, { recent: ['Dee'], kept: [] })).toEqual(['Ana', 'Dee', 'Cy', 'Bo'])
  })

  it('folds those who do not fit', () => {
    expect(fitRow(400, 4, 100, 80)).toBe(4)
    expect(fitRow(400, 5, 100, 80)).toBe(3)
    expect(fitRow(50, 5, 100, 80)).toBe(0)
  })

  it('has headings once there are many', () => {
    expect(sections([person('Bo'), person('Ana')], nobody)).toMatchObject([{ title: null }])
    const many = Array.from({ length: 12 }, (_, i) => person(`P${i}`))
    const list = sections([...many, person('Stuck', { way: null })], { recent: ['P11'], kept: [] })
    expect(list.map((s) => [s.title, s.people.length])).toEqual([['recent', 1], ['rest', 11], ['unmovable', 1]])
  })
})

describe('finding someone', () => {
  const people = [person('Søren'), person('Мила'), person('Old Barnaby'), person('Barney'), person('Alex', { nth: 1 }), person('Alex', { nth: 2, id: 'x' })]
  const found = (query: string) => searchPeople(people, query).map(personLabel)

  it('takes names as any keyboard can type them', () => {
    expect(found('soren')).toEqual(['Søren'])
    expect(found('mil')).toEqual(['Мила'])
    expect(found('МИ')).toEqual(['Мила'])
  })

  it('puts the start of a name before the start of a word in it', () => {
    expect(found('bar')).toEqual(['Barney', 'Old Barnaby'])
    expect(found('alex 2')).toEqual(['Alex 2'])
    expect(found('nobody')).toEqual([])
  })

  it('has letters for a face without a picture', () => {
    expect(['Old Barnaby', 'Dex', 'xX_AntSlayer_Xx', '陈晓雨', 'Émilie'].map((n) => lettersOf(n))).toEqual(['OB', 'DE', 'XA', '陈', 'ÉM'])
    expect(lettersOf('Old Barnaby', true)).toBe('O')
  })
})
