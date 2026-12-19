import { test } from 'node:test'
import assert from 'node:assert/strict'
import { measureTextWrap } from '@evenrealities/pretext'
import { Captions, createRenderer } from '../src/display.ts'

test('rolling captions scroll whole lines, preserve words and fit the G2', () => {
  const captions = new Captions()
  let previous = ''
  for (let i = 0; i < 250; i++) {
    const value = captions.append(' word' + i)
    assert.ok(value.endsWith('word' + i))
    assert.ok(measureTextWrap(value, 568).height <= 280)
    if (previous && !value.startsWith(previous)) {
      assert.ok(value.startsWith(previous.split('\n').slice(1).join('\n')))
    }
    previous = value
  }
  assert.ok(measureTextWrap(captions.append(' ' + 'W'.repeat(900)), 568).height <= 280)
})

test('only one outstanding BLE write, coalesce and retry latest on failure', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  let resolve
  const renderer = createRenderer(value => {
    calls.push(value)
    return new Promise(r => { resolve = r })
  }, assert.fail)
  renderer.render('one')
  t.mock.timers.tick(120)
  renderer.render('two')
  renderer.render('three')
  t.mock.timers.tick(1000)
  assert.deepEqual(calls, ['one'])
  resolve(false)
  await Promise.resolve()
  t.mock.timers.tick(300)
  assert.deepEqual(calls, ['one', 'three'])
  resolve(true)
  await Promise.resolve()
  renderer.render('three')
  t.mock.timers.tick(120)
  renderer.render('late')
  renderer.stop()
  t.mock.timers.tick(120)
  assert.equal(calls.length, 2)
})
