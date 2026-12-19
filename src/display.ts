import { getTextWidth } from '@evenrealities/pretext'

// Keep complete lines anchored as the last word grows. Leave a little
// headroom for differences between firmware versions (568 x 280 inner area).
const WIDTH = 552
const LINES = 7

export class Captions {
  private lines = ['']
  private word = ''

  append(delta: string) {
    for (const ch of delta) {
      if (/\s/u.test(ch)) {
        this.commitWord()
        continue
      }
      this.word += ch
      if (getTextWidth(this.word) > WIDTH || this.word.length > 128) {
        this.word = this.word.slice(0, -ch.length)
        this.commitWord()
        this.lines.push('')
        this.word = ch
      }
    }
    this.lines = this.lines.slice(-LINES)
    return this.visible().slice(-LINES).join('\n')
  }

  private visible() {
    const lines = [...this.lines]
    if (this.word) {
      const last = lines.length - 1
      const next = lines[last] ? lines[last] + ' ' + this.word : this.word
      if (getTextWidth(next) > WIDTH) lines.push(this.word)
      else lines[last] = next
    }
    return lines
  }

  private commitWord() {
    if (!this.word) return
    this.lines = this.visible().slice(-LINES)
    this.word = ''
  }
}

// Coalesce deltas while BLE is busy. Only acknowledge successful writes.
// On a failed write retry the newest value, never an obsolete snapshot.
export function createRenderer(write: (value: string) => Promise<boolean>, warn: () => void) {
  let pending = ''
  let shown = ''
  let busy = false
  let stopped = false
  let failures = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function schedule() {
    if (stopped || busy || timer !== undefined || pending === shown) return
    timer = setTimeout(async () => {
      timer = undefined
      if (pending === shown) return
      busy = true
      const value = pending
      try {
        if (!await write(value)) throw new Error('Display rejected frame')
        shown = value
        failures = 0
      } catch {
        if (++failures === 3) warn()
      } finally {
        busy = false
        schedule()
      }
    }, failures ? Math.min(2000, failures * 300) : 120)
  }

  return {
    render(value: string) {
      pending = value
      schedule()
    },
    stop() {
      stopped = true
      clearTimeout(timer)
    },
  }
}
