import { version } from '../app.json'
import type { Noise, Language } from './asr/stt.ts'
import { getEntries } from './asr/transcript.ts'

type Status = 'connecting' | 'listening' | 'paused' | 'error'

export function mountUi() {
  const app = document.querySelector<HTMLDivElement>('#app')!
  app.innerHTML = `
    <main class="panel">
      <header>
        <h1>Vietnamese → English <small>v${version}</small></h1>
        <div id="status" role="status" class="connecting">Connecting…</div>
      </header>
      <form hidden>
        <label>Relay key
          <input type="password" required autocomplete="off" spellcheck="false">
        </label>
        <button type="submit">Connect</button>
        <small>Use your Worker relay secret, never an OpenAI key. </small>
        <label class="remember"><input id="remember" type="checkbox"> Remember on this phone (local app storage)</label>
      </form>
      <section id="en" lang="en" aria-label="English translation"></section>
      <details open>
        <summary>Source transcript</summary>
        <section id="vi" lang="vi"></section>
      </details>
      <button id="forget" hidden type="button">Forget / change relay key</button>
      <div id="signal" role="status"></div>
      <div id="warning" role="alert"></div>
      <footer>
        <label>Noise reduction
          <select id="noise">
            <option value="far_field">Across the table</option>
            <option value="near_field">Close speaker</option>
            <option value="off">Off</option>
          </select>
        </label>
        <button type="button" id="toggle" disabled>Pause</button>
      </footer>
      <small>Pause to change noise reduction. Double-tap the temple to exit.</small>
    </main>`
  const status = app.querySelector<HTMLElement>('#status')!
  const toggle = app.querySelector<HTMLButtonElement>('#toggle')!
  const noise = app.querySelector<HTMLSelectElement>('#noise')!
  const signal = app.querySelector<HTMLElement>('#signal')!
  const form = app.querySelector('form')!
  const input = form.querySelector<HTMLInputElement>('input[type=password]')!
  const remember = form.querySelector<HTMLInputElement>('#remember')!
  const forget = app.querySelector<HTMLButtonElement>('#forget')!
  const warning = app.querySelector<HTMLElement>('#warning')!
  const text = { vi: app.querySelector<HTMLElement>('#vi')!, en: app.querySelector<HTMLElement>('#en')! }
  const style = document.createElement('style')
  style.textContent = `
    :root { color-scheme:dark; background:#232323; color:#eee;
      font:16px/1.45 -apple-system,BlinkMacSystemFont,system-ui,sans-serif; }
    .panel { display:flex; flex-direction:column; gap:12px; height:100%; width:100%;
      max-width:640px; margin:auto; padding:20px; box-sizing:border-box; }
    #app { height:100%; }
    h1 { font-size:19px; margin:0 0 4px; }
    #status, small, summary, label { font-size:13px; color:#bfbfbf; }
    #status.listening { color:#79f887; }
    #status.error, #warning { color:#ff918a; overflow-wrap:anywhere; }
    #signal:empty, #warning:empty { display:none; }
    section { padding:14px; background:#303030; border-radius:12px; white-space:pre-wrap;
      overflow:auto; overflow-wrap:anywhere; }
    #en { flex:1; min-height:90px; font-size:20px; }
    #vi { margin-top:6px; max-height:15vh; color:#ccc; }
    section:empty::before { content:'…'; color:#888; }
    summary { cursor:pointer; }
    footer { display:flex; justify-content:space-between; align-items:end; gap:10px; }
    form:not([hidden]) { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:8px; align-items:end; }
    #forget[hidden] { display:none; }
    .remember { display:flex; gap:8px; align-items:center; }
    #remember { width:auto; }
    form small, .remember { grid-column:1 / -1; }
    input { box-sizing:border-box; width:100%; }
    #signal { color:#f4c373; font-size:13px; }
    input, select, button { display:block; font:inherit; font-size:14px; padding:9px; border-radius:10px;
      background:#303030; border:1px solid #626262; }
    #toggle[hidden] { display:none; }
    #toggle { padding-inline:18px; border-color:#79f887; color:#79f887; }
    @media(max-height:560px){ .panel { height:auto; } #en { max-height:35vh; } }
  `
  document.head.appendChild(style)
  for (const lang of ['en', 'vi'] as const) {
    text[lang].textContent = getEntries().map(entry => entry[lang].trim()).filter(Boolean).join(' ')
    text[lang].scrollTop = text[lang].scrollHeight
  }
  return {
    toggle,
    forget,
    requestKey(connect: (key: string, remember: boolean) => void) {
      form.hidden = false
      form.onsubmit = event => {
        event.preventDefault()
        const key = input.value.trim()
        input.value = ''
        if (!key || key.startsWith('sk-')) {
          warning.textContent = 'Enter the Worker relay secret.'
          return
        }
        form.hidden = true
        connect(key, remember.checked)
      }
    },
    signal(message: string) { signal.textContent = message },
    settings: () => noise.value as Noise,
    warn(message: string) { warning.textContent = message },
    status(kind: Status, message: string, action = '') {
      status.className = kind
      status.textContent = message
      toggle.disabled = !action
      toggle.hidden = !action
      toggle.textContent = action || 'Wait…'
      noise.disabled = kind !== 'paused' && kind !== 'error'
    },
    interval() {
      const fresh = { vi: true, en: true }
      return (lang: Language, delta: string) => {
        const el = text[lang]
        const follow = el.scrollHeight - el.clientHeight - el.scrollTop < 45
        if (fresh[lang]) {
          el.append(document.createTextNode(el.hasChildNodes() ? '\n' : ''))
          fresh[lang] = false
        }
        const node = el.lastChild as Text
        node.appendData(delta)
        if (follow) el.scrollTop = el.scrollHeight
      }
    },
  }
}
