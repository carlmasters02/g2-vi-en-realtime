import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AudioFramer } from '../src/asr/audio.ts'

function replay(bytes, size) {
  const framer = new AudioFramer()
  const frames = []
  const emit = frame => frames.push(Buffer.from(frame))
  for (let i = 0; i < bytes.length; i += size) framer.push(bytes.subarray(i, i + size), emit)
  framer.flush(emit)
  framer.flush(emit)
  return frames
}

test('one second of silence remains exactly five 200 ms engine frames', () => {
  const frames = replay(Buffer.alloc(32000), 640)
  assert.deepEqual(frames.map(f => f.length), Array(5).fill(9600))
  assert.ok(Buffer.concat(frames).equals(Buffer.alloc(48000)))
})

test('ragged callback boundaries, split samples, tails and multi-frame bursts are lossless', () => {
  for (const count of [1, 23, 3199, 3200, 3201, 3223, 3224, 32000 + 11]) {
    const data = Buffer.alloc(2 * count)
    for (let i = 0; i < count; i++) data.writeInt16LE((i * 1673 & 65535) - 32768, i * 2)
    const expected = Buffer.concat(replay(data, data.length))
    assert.equal(expected.length, 2 * Math.round(count * 1.5))
    for (const size of [1, 331, 640, 13517]) {
      assert.ok(Buffer.concat(replay(data, size)).equals(expected))
    }
    for (let i = 0; i < count; i += 2) assert.equal(expected.readInt16LE(i * 3), data.readInt16LE(i * 2))
  }
})

test('preserves high speech-band tones and rejects upsampling images', () => {
  const pcm = Buffer.alloc(32000)
  for (let i = 0; i < 16000; i++) pcm.writeInt16LE(Math.round(12000 * Math.sin(2 * Math.PI * 6000 * i / 16000)), 2 * i)
  const out = Buffer.concat(replay(pcm, 641))
  function level(hz) {
    let sin = 0, cos = 0
    for (let i = 120; i < 23880; i++) {
      const angle = 2 * Math.PI * hz * i / 24000
      sin += out.readInt16LE(2 * i) * Math.sin(angle)
      cos += out.readInt16LE(2 * i) * Math.cos(angle)
    }
    return 2 * Math.hypot(sin, cos) / 23760
  }
  assert.ok(Math.abs(level(6000) - 12000) < 10)
  assert.ok(level(10000) < 10)
})
