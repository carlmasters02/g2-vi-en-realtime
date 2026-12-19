# G2 translation check

## What went wrong

On client commit `110f3f4` the English transcript was passed through rules from a batch Whisper pipeline. A replay of “No. Okay. Thank you. Bye. Yes.” left only “Yes.” on screen. All five were valid output. Removing these rules preserves short replies. Model errors, including invented phrases in noise, can still appear.

The app requested English output but never requested input transcription. It reset both language buffers whenever English punctuation arrived. Source text could therefore be absent, discarded or paired with an unrelated sentence. The new export uses independent streams grouped in approximate time blocks. Neither transcription nor timestamps establish exact sentence alignment.

Audio was sent on every callback. There was no end-of-stream resampler flush. Pause left the translation timeline open so resumed audio could be interpreted as part of the last phrase. During a disconnect the mic could remain enabled with no working translation session. Overlapping display writes and a rolling 240-character cutoff could move the start of every line or hide a failed update.

The original relay at `c20e364` could queue unlimited early messages and forwarded synthesized audio the glasses never played. The updated relay opens upstream before accepting the client. The new client opts into text-only delivery. Old clients retain audio delivery.

## Local comparison

One second of signed 16 kHz mono PCM, 50 callbacks of 640 bytes each, with a 6 kHz sine of peak amplitude 12,000. Measurements include finalization. Tone amplitudes use sine/cosine projection excluding the first and last 5 ms.

| Measurement | Original | Updated |
| --- | ---: | ---: |
| Audio appends | 50 | 5 |
| PCM bytes sent | 47,998 | 48,000 |
| 6 kHz amplitude | 7,771 | 12,001 |
| Unwanted 10 kHz image amplitude | 3,071 | 0.91 |
| Short replies retained in separate text replay | 1/5 | 5/5 |

The two missing bytes were one final sample. The old interpolator attenuated high frequencies and added images. These tests measure signal fidelity and transport behavior. They cannot predict translation accuracy, BLE performance or perceived delay.

## Reproduce

Use Node 24. Run `npm ci`, `npm test`, and `npm run build`. For the optional WebView test use an empty `VITE_RELAY_SECRET`, Python 3.10+ and Playwright with Chromium. Run `python test/webview.py`. Set `CHROMIUM` to use an existing browser executable. The test uses the production bundle and real Even Hub JS SDK, with synthetic host events and a fake WebSocket. In the relay repo run `npm test` and `npm run test:runtime` for local Worker coverage.

## Field check

1. Keep the speaker, glasses position and room fixed. Use the same consented recording for each run. Try a quiet room, then background chatter. Compare Across the table against Off. Try Close speaker when the voice is near the frame. A strength of 0.5 is a starting point, not a calibrated setting.
2. Speak at normal speed. Include pauses, short replies, Northern and Southern voices, numbers and names. Try these examples.

   | Vietnamese | Meaning to check |
   | --- | --- |
   | Không. Được rồi. Cảm ơn. | No. Okay. Thank you. |
   | Trước đây tôi đi xe máy, nhưng giờ tôi đi xe buýt. | Used to ride a motorbike, now takes a bus. |
   | Đừng chuyển tiền hôm nay. | Do **not** transfer the money today. |
   | Hẹn chị Thảo lúc bảy giờ rưỡi tối thứ Sáu ở Đà Nẵng. | Thảo, Friday, 7:30 pm, Đà Nẵng. |
   | Một trăm năm mươi nghìn, không phải năm mươi nghìn. | 150,000, correcting 50,000. |

3. Time speech onset to first readable English. Separately count missed meanings, reversed negations, lost numbers, names, duplicate phrases and unsupported text in silence. Have a bilingual listener check meaning. Compare the source transcript with what was actually said. The source recognizer and translator can disagree.
4. Pause mid-sentence, wait for Paused, then resume with a new phrase. Interrupt network access briefly and confirm the phone warns about possible gaps. Verify the latest line remains visible and export contains both sides. Pause before saving and exit by double-tap. Restore the previous build if critical details regress.

No live G2 microphone, paid model session or bilingual listener was used in the local tests.

## References

- [OpenAI translation client events](https://developers.openai.com/api/reference/resources/realtime/translation-client-events) specify the input format, 200 ms framing, optional transcription and noise settings.
- [OpenAI server events](https://developers.openai.com/api/reference/resources/realtime/translation-server-events) document append-only text deltas and optional, non-unique timing. The [cookbook](https://developers.openai.com/cookbook/examples/voice_solutions/realtime_translation_guide) describes source detection and meaning-based evaluation.
- [Even Hub device APIs](https://hub.evenrealities.com/docs/build/device-apis) and [display guide](https://hub.evenrealities.com/docs/build/display) informed capture format, in-place updates and G2 font measurement. The app retains SDK 0.0.10.
- [MentraOS caption formatter](https://github.com/Mentra-Community/MentraOS/blob/dev/miniapps/translation/src/core/CaptionsFormatter.ts) separates history from evolving text and leaves fitting to the display. Its [translation API](https://docs.mentraglass.com/app-devs/core-concepts/translation) supports utterance IDs and final events. OpenAI sends append-only deltas, so this client keeps complete lines and a growing word without inventing finalization events.
