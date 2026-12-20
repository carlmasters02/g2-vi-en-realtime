import { AudioFramer } from './audio.ts'

export type Noise = 'far_field' | 'near_field' | 'off'
export type Language = 'vi' | 'en'

interface Options {
  secret: string
  noise: Noise
  onProgress?(message: string): void
  onState(state: 'connecting' | 'ready' | 'reconnecting'): void
  onText(language: Language, delta: string, elapsedMs: number): void
  onEnd(error?: string): void
}

const RELAY_ORIGIN = 'wss://g2-relay.carlmasters1031.workers.dev'
const MAX_PENDING = 25 // five seconds of distinct, unsent 200 ms frames
const MAX_BUFFERED = 384 * 1024 // room for a full startup queue, then stop on stalls
const RETRY_MS = [300, 900, 1800]

export function sessionUpdate(noise: Noise) {
  return {
    type: 'session.update',
    session: {
      audio: {
        input: {
          transcription: { model: 'gpt-realtime-whisper' },
          noise_reduction: noise === 'off' ? null : { type: noise, strength: 0.5 },
        },
        output: { language: 'en' },
      },
    },
  }
}

// A single capture interval. Pause drains it and resume creates a fresh
// session so words either side of a pause are never spliced together.
export function startSttStream(options: Options) {
  if (!options.secret || options.secret.startsWith('sk-')) throw new Error('Use a Worker relay secret')
  const url = new URL(RELAY_ORIGIN)
  url.searchParams.set('key', options.secret)
  url.searchParams.set('text', '1') // skip unused synthesized speech on the downlink

  const audio = new AudioFramer()
  const pending: { json: string, duration: number }[] = []
  let socket: WebSocket | undefined
  let ready = false
  let closing = false
  let ended = false
  let retries = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let sessionStart = 0
  let sentMs = 0

  function detach() {
    clearTimeout(timer)
    ready = false
    const old = socket
    socket = undefined
    old?.close()
  }

  function end(error?: string) {
    if (ended) return
    ended = true
    detach()
    pending.length = 0
    options.onEnd(error)
  }

  function reconnect(reason = ready ? 'Translation interrupted' : 'Relay unavailable. Check network and relay key.') {
    detach()
    if (closing) return end('Disconnected before final translation')
    if (retries >= RETRY_MS.length) return end(reason)
    options.onState('reconnecting')
    timer = setTimeout(connect, RETRY_MS[retries++])
  }

  function send(json: string) {
    if (!socket || socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > MAX_BUFFERED) {
      reconnect()
      return false
    }
    try {
      socket.send(json)
      return true
    } catch {
      reconnect()
      return false
    }
  }

  function pump() {
    if (!ready) return
    while (pending.length) {
      // No append acknowledgements. Never replay a frame already handed to
      // the socket, which could duplicate words on reconnect.
      const frame = pending[0]
      if (!send(frame.json)) return
      pending.shift()
      sentMs += frame.duration
      if (sentMs - sessionStart >= 10000) retries = 0
    }
    if (closing && send(JSON.stringify({ type: 'session.close' }))) {
      timer = setTimeout(() => end('Final translation timed out'), 15000)
    }
  }

  function append(frame: Uint8Array) {
    if (ended) return
    // Keep a bounded rolling window through an outage. Reconnect already
    // warns of possible gaps. Never kill the next connection for stale audio.
    if (pending.length >= MAX_PENDING) pending.shift()
    const encoded = btoa(String.fromCharCode(...frame))
    pending.push({
      json: JSON.stringify({ type: 'session.input_audio_buffer.append', audio: encoded }),
      duration: frame.byteLength / 48,
    })
    pump()
  }

  function connect() {
    if (ended) return
    let ws: WebSocket
    try {
      options.onProgress?.('Opening relay · attempt ' + (retries + 1) + ' of 4')
      ws = new WebSocket(url.href)
    } catch {
      end('Cannot open relay. Check the network whitelist.')
      return
    }
    socket = ws
    timer = setTimeout(() => reconnect('Relay connection timed out'), 12000)
    let opened = false
    ws.onopen = () => {
      if (socket !== ws) return
      clearTimeout(timer)
      opened = true
      options.onProgress?.('Relay connected · waiting for English setup…')
      timer = setTimeout(() => reconnect('Translation setup timed out'), 10000)
      send(JSON.stringify(sessionUpdate(options.noise)))
    }
    ws.onerror = ws.onclose = () => {
      if (socket !== ws) return
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return reconnect('Phone offline')
      if (opened && !ready) return reconnect('Relay connected but translation setup closed')
      reconnect()
    }
    ws.onmessage = event => {
      if (socket !== ws) return
      let msg
      try {
        msg = JSON.parse(event.data)
      } catch {
        return end('Invalid relay response')
      }
      switch (msg?.type) {
        case 'session.updated':
          if (ready) return
          if (msg.session?.audio?.output?.language !== 'en') return end('English output unavailable')
          clearTimeout(timer)
          sessionStart = sentMs
          ready = true
          if (!closing) options.onState('ready')
          pump()
          break
        case 'session.output_transcript.delta':
        case 'session.input_transcript.delta':
          if (ready && typeof msg.delta === 'string' && msg.delta) {
            const time = Number.isFinite(msg.elapsed_ms) && msg.elapsed_ms >= 0
              ? sessionStart + msg.elapsed_ms : sentMs
            options.onText(msg.type === 'session.input_transcript.delta' ? 'vi' : 'en', msg.delta, time)
          }
          break
        case 'error':
          end(String(msg.error?.message || msg.error?.code || 'Translation error'))
          break
        case 'session.closed':
          if (closing) end()
          else reconnect()
          break
      }
    }
  }

  options.onState('connecting')
  queueMicrotask(connect)
  return {
    sendPcm(chunk: Uint8Array) {
      if (!closing && !ended) audio.push(chunk, append)
    },
    close() {
      if (closing || ended) return
      audio.flush(append)
      if (ended) return
      closing = true
      if (!ready && !pending.length) return end()
      pump()
    },
  }
}
