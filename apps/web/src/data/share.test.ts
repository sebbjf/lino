import { expect, test, vi } from 'vitest'
import { useBoard } from '../board/store.ts'
import { parseSnapshot, parseSnapshotText } from './snapshot.ts'
import { fitSnapshot, shareBoard } from './share.ts'

const snap = (src: string) => ({ elements: [{ id: 'a', type: 'image' as const, src, x: 0, y: 0, w: 1, h: 1, rotation: 0 }], colorMeta: {}, board: {} })
const big = `data:image/webp;base64,${'A'.repeat(1000)}`
// fake shrink: each level keeps a smaller slice, so the test needs no canvas
const shrink = async (s: string, { side }: { side: number }) => s.slice(0, Math.floor(side / 2))

test('fitSnapshot returns the first level that fits and leaves the original alone', async () => {
  const original = snap(big)
  const fit = await fitSnapshot(original, 900, shrink)
  expect(fit?.elements[0]).toMatchObject({ src: big.slice(0, 600) }) // 1200px level fits 900 bytes
  expect((original.elements[0] as { src: string }).src).toBe(big)
})

test('fitSnapshot gives up when even the smallest level is too big', async () => {
  expect(await fitSnapshot(snap(big), 100, shrink)).toBeNull()
})

test('keeps long notes in local boards and files and explains the share limit before upload', async () => {
  const text = 'x'.repeat(10_001)
  const snapshot = { elements: [{ id: 'n', type: 'note' as const, text, x: 0, y: 0, w: 1, h: 1, rotation: 0 }] }
  expect.soft(parseSnapshot(snapshot, true).elements[0]).toMatchObject({ text })
  expect.soft(parseSnapshotText(JSON.stringify(snapshot)).elements[0]).toMatchObject({ text })
  useBoard.setState(snapshot)
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  try {
    await expect(shareBoard()).rejects.toThrow('Notes must be 10,000 characters or fewer to share this board.')
    expect(fetch).not.toHaveBeenCalled()
    expect(useBoard.getState().elements[0]).toMatchObject({ text })
  } finally {
    vi.unstubAllGlobals()
  }
})
