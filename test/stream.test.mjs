import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sessionUpdate, startSttStream } from '../src/asr/stt.ts'
import { startTranscriptInterval, buildTranscript, flushStorage, getEntries } from '../src/asr/transcript.ts'

const updated = { type: 'session.updated', session: { audio: { output: { language: 'en' } } } }

async function run(t) {
  const sockets = [], states = [], text = [], ended = []
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const original = globalThis.WebSocket
  globalThis.WebSocket = class {
    static OPEN = 1
    bufferedAmount = 0
    sent = []
    constructor(url) { this.url = new URL(url); sockets.push(this) }
    send(json) { this.sent.push(JSON.parse(json)) }
    open() { this.readyState = 1; this.onopen() }
    receive(msg) { this.onmessage({ data: JSON.stringify(msg) }) }
    close() { this.readyState = 3; this.onclose() }
  }
  t.after(() => { globalThis.WebSocket = original })
  const client = startSttStream({
    secret: 'a+b', noise: 'far_field',
    onState: state => states.push(state),
    onText: (...args) => text.push(args),
    onEnd: error => ended.push(error),
  })
  await Promise.resolve()
  return { client, sockets, ws: sockets[0], states, text, ended }
}

test('requires English ACK, requests source transcription and preserves draining text', async t => {
  const { client, ws, states, ended, text } = await run(t)
  assert.equal(ws.url.searchParams.get('key'), 'a+b')
  assert.equal(ws.url.searchParams.get('text'), '1')
  client.sendPcm(new Uint8Array(6500))
  ws.open()
  assert.deepEqual(ws.sent, [sessionUpdate('far_field')])
  assert.equal(ws.sent[0].session.audio.input.transcription.model, 'gpt-realtime-whisper')
  assert.equal(sessionUpdate('off').session.audio.input.noise_reduction, null)
  ws.receive({ type: 'session.created' })
  assert.equal(ws.sent.length, 1)
  ws.receive(updated)
  assert.deepEqual(states, ['connecting', 'ready'])
  assert.equal(Buffer.from(ws.sent[1].audio, 'base64').length, 9600)
  client.close()
  client.close()
  client.sendPcm(new Uint8Array(6400))
  assert.equal(Buffer.from(ws.sent[2].audio, 'base64').length, 150)
  assert.equal(ws.sent[3].type, 'session.close')
  assert.equal(ws.sent.length, 4)
  t.mock.timers.tick(4000)
  for (const delta of ['No.', ' Okay.', ' Thank', ' you.', ' Bye.', ' Yes.']) {
    ws.receive({ type: 'session.output_transcript.delta', delta, elapsed_ms: 200 })
  }
  assert.equal(text.map(row => row[1]).join(''), 'No. Okay. Thank you. Bye. Yes.')
  assert.equal(text[2][2], 200)
  ws.receive({ type: 'session.closed' })
  ws.receive({ type: 'session.output_transcript.delta', delta: 'stale' })
  assert.deepEqual(ended, [undefined])
  assert.equal(text.length, 6)
})

test('socket failure retries unsent frames only, ignores stale events and preserves timeline', async t => {
  const { client, ws, sockets, text } = await run(t)
  ws.open()
  ws.receive(updated)
  client.sendPcm(new Uint8Array(6500))
  ws.onerror()
  ws.onclose()
  client.sendPcm(new Uint8Array(6400))
  t.mock.timers.tick(301)
  const next = sockets[1]
  next.open()
  next.receive(updated)
  assert.equal(next.sent.length, 2)
  ws.receive({ type: 'error' })
  next.receive({ type: 'session.input_transcript.delta', delta: 'Xin', elapsed_ms: 200 })
  assert.deepEqual(text, [['vi', 'Xin', 400]])
  client.close()
  next.receive({ type: 'session.closed' })
})

test('rejects incorrect language without ever sending PCM', async t => {
  const { ws, client, ended } = await run(t)
  ws.open()
  client.sendPcm(new Uint8Array(12800))
  ws.receive({ type: 'session.updated', session: { audio: { output: { language: 'es' } } } })
  assert.match(ended[0], /English/)
  assert.equal(ws.sent.length, 1)
})

test('closing while connecting sends the last fragment before close and times out cleanly', async t => {
  const { ws, client, ended } = await run(t)
  client.sendPcm(new Uint8Array(40))
  client.close()
  ws.open()
  ws.receive(updated)
  assert.deepEqual(ws.sent.map(m => m.type), ['session.update', 'session.input_audio_buffer.append', 'session.close'])
  t.mock.timers.tick(15001)
  assert.match(ended[0], /timed out/)
})

test('a long reconnect keeps the latest five seconds and recovers', async t => {
  const { ws, client, ended, sockets } = await run(t)
  ws.open()
  ws.receive(updated)
  ws.onerror()
  client.sendPcm(new Uint8Array(64000).fill(3))
  client.sendPcm(new Uint8Array(160100))
  t.mock.timers.tick(6000)
  sockets[1].open()
  sockets[1].receive(updated)
  assert.equal(sockets[1].sent.length, 26)
  assert.equal(Buffer.from(sockets[1].sent[1].audio, 'base64')[100], 0)
  assert.equal(ended.length, 0)
  client.close()
  sockets[1].receive({ type: 'session.closed' })
})

test('API rejection stops capture without blindly retrying', async t => {
  const { ws, sockets, ended } = await run(t)
  ws.open()
  ws.receive({ type: 'error', error: { code: 'quota' } })
  t.mock.timers.tick(30000)
  assert.deepEqual(ended, ['quota'])
  assert.equal(sockets.length, 1)
})

test('save includes current partials, new sentences, delayed source and unsplit words', () => {
  const append = startTranscriptInterval()
  append('en', 'No. O', 9800)
  append('en', 'kay.', 10000)
  append('en', ' Thank you.', 10200)
  append('vi', 'Không.', 9200)
  append('vi', ' Cảm ơn', 11200)
  append('vi', ' bạn', 11200)
  assert.equal(getEntries().length, 2)
  assert.match(buildTranscript(), /VI: Không.\nEN: No. Okay./)
  assert.match(buildTranscript(), /VI: Cảm ơn bạn\nEN: Thank you./)
  startTranscriptInterval()('vi', 'Xin chào', 0)
  assert.match(buildTranscript(), /Xin chào/)
  flushStorage()
})

test('bounded retries end a persistent outage, even on error followed by close', async t => {
  const { sockets, ended } = await run(t)
  for (const wait of [300, 900, 1800, 10000]) {
    sockets.at(-1).onerror()
    t.mock.timers.tick(wait)
  }
  assert.equal(sockets.length, 4)
  assert.equal(ended.length, 1)
  assert.match(ended[0], /unavailable/)
})

test('transport backlog triggers reconnect and retains the unsent frame', async t => {
  const { client, ws, sockets } = await run(t)
  ws.open()
  ws.receive(updated)
  ws.bufferedAmount = 500000
  client.sendPcm(new Uint8Array(6500))
  assert.equal(ws.sent.length, 1)
  t.mock.timers.tick(300)
  sockets[1].open()
  sockets[1].receive(updated)
  assert.equal(sockets[1].sent[1].type, 'session.input_audio_buffer.append')
  client.close()
  sockets[1].receive({ type: 'session.closed' })
})
