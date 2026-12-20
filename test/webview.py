"""Optional integration test. Build without a relay key, then run with Python Playwright."""
import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

DIST = Path(__file__).resolve().parents[1] / 'dist'
HOST = """
window.calls = []
window.flutter_inappwebview = {
  async callHandler(name, payload) {
    const call = JSON.parse(payload)
    calls.push(call)
    if (call.method === 'getLocalStorage') return localStorage.getItem(call.data.key) || ''
    if (call.method === 'setLocalStorage') {
      localStorage.setItem(call.data.key, call.data.value)
      return true
    }
    if (call.method === 'createStartUpPageContainer') return 0
    if (call.method === 'audioControl' && call.data.isOpen && window.denyMic) return false
    return true
  }
}
window.glasses = (type, jsonData) => window._listenEvenAppMessage({
  type: 'listen_even_app_data', method: 'evenHubEvent', data: {type, jsonData}
})
window.sent = []
window.WebSocket = class {
  static OPEN = 1
  readyState = 1
  bufferedAmount = 0
  constructor(url) {
    window.ws = this
    setTimeout(() => this.onopen(), 5)
  }
  msg(m) { this.onmessage({data: JSON.stringify(m)}) }
  send(data) {
    const m = JSON.parse(data)
    sent.push(m)
    if (m.type === 'session.update') {
      setTimeout(() => this.msg({type:'session.updated', session:m.session}), window.delay || 20)
    }
    if (m.type === 'session.close') {
      setTimeout(() => {
        this.msg({type:'session.output_transcript.delta', delta:' Bye.'})
        this.msg({type:'session.closed'})
      }, 25)
    }
  }
  close() { this.readyState = 3; this.onclose() }
}
"""


def serve_local(route):
    url = urlsplit(route.request.url)
    path = (DIST / (url.path.lstrip('/') or 'index.html')).resolve()
    if url.hostname == 'test.invalid' and path.is_relative_to(DIST) and path.is_file():
        route.fulfill(path=path)
    else:
        route.abort()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv('CHROMIUM'))
    page = browser.new_page(viewport={'width': 390, 'height': 800})
    errors = []
    page.on('pageerror', lambda error: errors.append(error))
    page.route('**/*', serve_local)
    page.add_init_script(HOST)
    page.set_default_timeout(5000)
    page.goto('https://test.invalid/')
    page.evaluate("window.delay = 5500")
    page.locator('input[type=password]').fill('fixture')
    page.locator('#remember').check()
    page.locator('form button').click()
    page.wait_for_timeout(5100)
    assert page.evaluate("!calls.some(c => c.method === 'audioControl')")
    page.wait_for_selector('#status.listening')
    page.evaluate("window.delay = 20")
    page.evaluate("""() => {
      for (let i = 0; i < 50; i++) glasses('audioEvent', {audioPcm:Array(640).fill(16)})
      for (const delta of ['No.', ' Okay.', ' Thank', ' you.']) {
        ws.msg({type:'session.output_transcript.delta', delta, elapsed_ms:200})
      }
      ws.msg({type:'session.input_transcript.delta', delta:'Không. Được rồi. Cảm ơn.', elapsed_ms:200})
    }""")
    page.wait_for_function("calls.some(c => c.data.content === 'No. Okay. Thank you.')")
    page.evaluate("glasses('sysEvent', {})")
    page.wait_for_selector('#status.paused')
    assert page.locator('#en').inner_text() == 'No. Okay. Thank you. Bye.'
    assert page.evaluate("sent.filter(m => m.audio).length") == 5
    source = page.evaluate("JSON.parse(sessionStorage.getItem('g2-vi-en-transcript')).entries[0].vi")
    assert source == 'Không. Được rồi. Cảm ơn.'
    page.locator('#noise').select_option('off')
    page.locator('#toggle').click()
    page.wait_for_selector('#status.listening')
    assert page.evaluate('sent.at(-1).session.audio.input.noise_reduction') is None
    page.evaluate("glasses('textEvent', {eventType:3})")
    page.evaluate("glasses('sysEvent', {eventType:7})")
    page.wait_for_function("calls.some(c => c.method === 'shutDownPageContainer')")
    assert page.evaluate("sent.filter(m => m.type === 'session.close').length") == 2
    page.reload()
    page.wait_for_selector('#status.listening')
    page.locator('#toggle').click()
    page.wait_for_selector('#status.paused')
    page.locator('#forget').click()
    page.wait_for_selector('form')
    page.reload()
    page.evaluate("window.denyMic = true")
    page.locator('input[type=password]').fill('fixture')
    page.locator('form button').click()
    page.wait_for_selector('#status.error')
    assert 'microphone' in page.locator('#status').inner_text()
    assert not errors, errors
    browser.close()
    print('WebView integration passed')
