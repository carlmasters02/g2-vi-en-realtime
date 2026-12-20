import {
  waitForEvenAppBridge,
  TextContainerProperty,
  CreateStartUpPageContainer,
  TextContainerUpgrade,
  OsEventTypeList,
} from '@evenrealities/even_hub_sdk'
import { startSttStream } from './asr/stt'
import { flushStorage, installTranscriptUi, startTranscriptInterval } from './asr/transcript'
import { Captions, createRenderer } from './display'
import { mountUi } from './ui'

const ui = mountUi()
installTranscriptUi()

// Protobuf can omit the zero-valued click type. Only default an existing
// envelope, otherwise every audio callback would look like a tap.
function eventTypeOf(envelope?: { eventType?: OsEventTypeList }) {
  return envelope ? envelope.eventType ?? OsEventTypeList.CLICK_EVENT : null
}

async function run() {
  const bridge = await waitForEvenAppBridge()
  const container = { containerID: 1, containerName: 'transcript' }
  const transcript = new TextContainerProperty({
    ...container,
    xPosition: 0, yPosition: 0, width: 576, height: 288,
    borderWidth: 0, borderColor: 5, paddingLength: 4,
    content: 'Connecting…', isEventCapture: 1,
  })
  const created = await bridge.createStartUpPageContainer(
    new CreateStartUpPageContainer({ containerTotalNum: 1, textObject: [transcript] }),
  )
  if (created !== 0) throw new Error('Cannot create display (' + created + ')')

  const display = createRenderer(
    content => bridge.textContainerUpgrade(new TextContainerUpgrade({ ...container, content })),
    () => ui.warn('Display updates failed. Check the Bluetooth connection.'),
  )

  const keyName = 'com.cmasters.vitranslatert.relay'
  const embedded = import.meta.env.VITE_RELAY_SECRET
  let secret: string = embedded || ''
  let remember = false
  let saving = Promise.resolve()
  let clearing = false
  if (!embedded) {
    try {
      const stored = await bridge.getLocalStorage(keyName)
      if (typeof stored === 'string') secret = stored.trim()
    } catch {
      // Storage can be unavailable. Manual entry still works.
    }
  }
  let stream: ReturnType<typeof startSttStream> | undefined
  let accepting = false
  let micReady = false
  let connected = false
  let stopping = false
  let disposed = false
  let watchdog: ReturnType<typeof setTimeout> | undefined
  let micTask = Promise.resolve()
  let failure = ''
  let lastCaption = ''

  function listening() {
    if (!accepting || !connected || !micReady) return
    ui.status('listening', 'Listening · tap the temple to pause', 'Pause')
    display.render(lastCaption || 'Listening…')
  }

  function stopMic() {
    accepting = false
    clearTimeout(watchdog)
    micTask = micTask.then(async () => {
      try {
        if (await bridge.audioControl(false)) return
      } catch {
        // Warn even if the host did not return a result.
      }
      ui.warn('Could not confirm microphone shutdown. Exit the app to stop the mic.')
    })
  }

  function pause(reason = '') {
    if (!stream || stopping) return
    stopping = true
    failure = reason
    stopMic()
    display.render(lastCaption ? lastCaption + '\nPaused' : 'Paused')
    ui.status('connecting', 'Finishing translation…')
    flushStorage()
    stream.close()
  }

  function start() {
    if (disposed || stopping || stream || clearing) return
    ui.forget.hidden = true
    let append = ui.interval()
    const record = startTranscriptInterval()
    let captions = new Captions()
    connected = micReady = false
    failure = ''
    ui.warn('')
    lastCaption = ''
    ui.signal('')
    if (secret.startsWith('sk-')) {
      ui.status('error', 'Remove the API key from the client and rotate it.')
      display.render('Invalid relay key')
      return
    }
    if (!secret) {
      ui.status('paused', 'Enter the relay key on your phone.')
      display.render('Enter relay key on phone')
      ui.requestKey((key, persist) => {
        remember = persist
        secret = key
        start()
      })
      return
    }
    stream = startSttStream({
      secret,
      noise: ui.settings(),
      onProgress(message) {
        if (!stopping) ui.status('connecting', message, 'Pause')
      },
      onState(state) {
        connected = state === 'ready'
        if (connected) {
          if (remember) {
            remember = false
            saving = bridge.setLocalStorage(keyName, secret).then(ok => {
              if (!ok) ui.warn('Could not save key on this phone.')
            }).catch(() => ui.warn('Could not save key on this phone.'))
          }
          if (!accepting) startMic()
          else listening()
          return
        }
        if (state === 'reconnecting') {
          captions = new Captions()
          append = ui.interval()
          lastCaption = ''
          ui.warn('Connection interrupted. Some speech may be missing.')
        }
        const label = state === 'connecting' ? 'Connecting…' : 'Reconnecting…'
        ui.status('connecting', label, 'Pause')
        display.render(label)
      },
      onText(lang, delta, elapsedMs) {
        record(lang, delta, elapsedMs)
        append(lang, delta)
        if (lang === 'en') {
          lastCaption = captions.append(delta)
          if (lastCaption && accepting) display.render(lastCaption)
        }
      },
      async onEnd(error) {
        if (accepting) stopMic()
        stopping = true
        stream = undefined
        flushStorage()
        await micTask
        if (disposed) return
        stopping = false
        ui.forget.hidden = !!embedded
        if (failure || error) {
          ui.status('error', failure || error || 'Translation stopped', 'Retry')
          display.render('Translation stopped · tap to retry')
        } else {
          ui.status('paused', 'Paused · tap the temple to resume', 'Resume')
          display.render(lastCaption ? lastCaption + '\nPaused' : 'Paused')
        }
      },
    })

  }

  // Start only after the relay acknowledges the translation settings.
  function startMic() {
    // Subscribe before enabling the mic. Some hosts deliver PCM before
    // audioControl resolves, or send a few more callbacks after pause.
    ui.status('connecting', 'English ready · starting G2 mic…', 'Pause')
    accepting = true
    let lastPcm = performance.now()
    let lastSignal = lastPcm
    let silent = false
    function checkAudio() {
      if (!accepting) return
      if (performance.now() - lastPcm >= 8000) return pause('No mic audio. Check glasses and permissions.')
      const flat = performance.now() - lastSignal >= 6000
      if (flat !== silent) {
        silent = flat
        ui.signal(flat ? 'Mic is sending digital silence. Check permissions or Bluetooth.' : '')
      }
      watchdog = setTimeout(checkAudio, 2000)
    }
    checkAudio()
    received = pcm => {
      if (!accepting || !pcm.length) return
      lastPcm = performance.now()
      if (pcm.some(byte => byte !== 0)) lastSignal = lastPcm
      stream?.sendPcm(pcm)
    }
    micTask = micTask.then(async () => {
      if (!accepting) return
      try {
        if (!await bridge.audioControl(true)) throw new Error()
        micReady = true
        listening()
      } catch {
        pause('Cannot start the G2 microphone. Check permissions.')
      }
    })
  }

  function toggle() {
    if (disposed || stopping) return
    if (stream) pause()
    else start()
  }

  function cleanup() {
    if (disposed) return
    disposed = true
    pause()
    display.stop()
    unsubscribe()
    flushStorage()
  }

  let received: (pcm: Uint8Array) => void = () => {}
  const unsubscribe = bridge.onEvenHubEvent(event => {
    const sys = eventTypeOf(event.sysEvent)
    const text = eventTypeOf(event.textEvent)
    if (sys === OsEventTypeList.SYSTEM_EXIT_EVENT || sys === OsEventTypeList.ABNORMAL_EXIT_EVENT) {
      cleanup()
    } else if (sys === OsEventTypeList.DOUBLE_CLICK_EVENT || text === OsEventTypeList.DOUBLE_CLICK_EVENT) {
      void bridge.shutDownPageContainer(1)
    } else if (sys === OsEventTypeList.CLICK_EVENT || text === OsEventTypeList.CLICK_EVENT) {
      toggle()
    } else if (event.audioEvent) {
      received(event.audioEvent.audioPcm)
    }
  })
  window.addEventListener('pagehide', cleanup)
  window.addEventListener('beforeunload', cleanup)
  ui.forget.onclick = async () => {
    if (stream || stopping || clearing || embedded) return
    clearing = true
    await saving
    let cleared = false
    try {
      cleared = await bridge.setLocalStorage(keyName, '')
    } catch {
      // Report below so a failed erase is visible.
    }
    remember = false
    secret = ''
    clearing = false
    start()
    if (!cleared) ui.warn('Could not confirm removal of the saved key.')
  }
  ui.toggle.onclick = toggle
  start()
}

run().catch(err => ui.status('error', err instanceof Error ? err.message : 'Even Hub startup failed'))
