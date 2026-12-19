// G2 PCM16LE mono at 16 kHz -> translation PCM16LE mono at 24 kHz.
// One engine frame is 200 ms. Keep silence, odd bytes and filter history
// across arbitrary BLE callbacks. Only a stream boundary ends a partial frame.
const FRAME = 3200
const RADIUS = 24

// 3:2 interpolation has only three fractional positions. A windowed sinc
// preserves upper speech frequencies while suppressing their mirrored images.
// We use 1.5 ms of lookahead. At whole samples the filter is the identity.
function kernel(fraction: number) {
  const taps = new Float64Array(2 * RADIUS)
  let sum = 0
  for (let i = 0; i < taps.length; i++) {
    const x = Math.PI * (i - RADIUS + 1 - fraction)
    const window = 0.42 + 0.5 * Math.cos(x / RADIUS) + 0.08 * Math.cos(2 * x / RADIUS)
    taps[i] = window * Math.sin(x) / x
    sum += taps[i]
  }
  return taps.map(tap => tap / sum)
}

const phases = [null, kernel(1 / 3), kernel(2 / 3)]

export class AudioFramer {
  private samples = new Int16Array(FRAME + 2 * RADIUS)
  private length = 0
  private low: number | undefined

  push(bytes: Uint8Array, emit: (frame: Uint8Array) => void) {
    for (const byte of bytes) {
      if (this.low === undefined) {
        this.low = byte
        continue
      }
      this.samples[RADIUS + this.length++] = this.low | (byte << 8)
      this.low = undefined
      if (this.length === FRAME + RADIUS) this.output(FRAME, emit)
    }
  }

  flush(emit: (frame: Uint8Array) => void) {
    this.samples.fill(0, RADIUS + this.length)
    while (this.length) this.output(Math.min(FRAME, this.length), emit)
    this.samples.fill(0)
    this.low = undefined
  }

  private output(count: number, emit: (frame: Uint8Array) => void) {
    const out = new DataView(new ArrayBuffer(Math.round(count * 1.5) * 2))
    for (let j = 0; j < out.byteLength / 2; j++) {
      const index = Math.floor(2 * j / 3)
      const taps = phases[(2 * j) % 3]
      let sample = this.samples[index + RADIUS]
      if (taps) {
        sample = 0
        for (let k = 0; k < taps.length; k++) sample += this.samples[index + 1 + k] * taps[k]
      }
      out.setInt16(j * 2, Math.max(-32768, Math.min(32767, Math.round(sample))), true)
    }
    this.samples.copyWithin(0, count)
    this.length -= count
    emit(new Uint8Array(out.buffer))
  }
}
