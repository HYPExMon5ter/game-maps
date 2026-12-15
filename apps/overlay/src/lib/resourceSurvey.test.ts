import { expect, it, vi } from 'vitest'
import { resourceSurvey } from './resourceSurvey'

function delayed() {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

it('serializes a change, skips intermediate clicks and clears only in the right world', async () => {
  const first = delayed()
  const apply = vi.fn(async (_world: string, _row: string | null) => {}).mockImplementationOnce(() => first.promise)
  const report = vi.fn()
  const select = resourceSurvey(apply, report)
  await select('park', null)
  void select('park', 'Sap')
  await Promise.resolve()
  void select('park', 'Stone')
  const final = select('park', 'Pinecone')
  expect(apply.mock.calls).toEqual([['park', 'Sap']])
  first.resolve()
  await final
  await select('park', 'Pinecone')
  await select('park', null)
  await select('other', null)
  expect(apply.mock.calls).toEqual([['park', 'Sap'], ['park', 'Pinecone'], ['park', null]])
  expect(report).not.toHaveBeenCalled()
})

it('releases its own selection if tracking stopped during a respawn', async () => {
  const apply = vi.fn(async (_world: string, _row: string | null) => {})
  const select = resourceSurvey(apply, vi.fn())
  await select('park', 'Sap')
  await select(null, null)
  await select('park', null)
  await select(null, null)
  await select('park', null)
  expect(apply.mock.calls).toEqual([['park', 'Sap'], ['park', null]])
})

it('cancels queued changes even when the new world has nothing selected', async () => {
  const apply = vi.fn(async (_world: string, _row: string | null) => {})
  const select = resourceSurvey(apply, vi.fn())
  void select('park', 'Sap')
  await select('other', null)
  expect(apply).not.toHaveBeenCalled()
})

it('drops queued changes and late messages once a player leaves the world', async () => {
  const first = delayed()
  const apply = vi.fn(() => first.promise)
  const report = vi.fn()
  const select = resourceSurvey(apply, report)
  void select('park', 'Sap')
  await Promise.resolve()
  void select('park', 'Stone')
  const done = select(null, null)
  first.reject('locked')
  await done
  expect(apply).toHaveBeenCalledTimes(1)
  expect(report).not.toHaveBeenCalled()
  await select('new', 'Stone')
  expect(report).toHaveBeenCalledWith('locked')
})
