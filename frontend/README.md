# qb Runtime Migration Lab — frontend

Next.js 15 (app router, TypeScript, React 18) kiosk UI for the CES 2027 hands-on demo. Talks to the FastAPI
backend described in [`../docs/CONTRACT.md`](../docs/CONTRACT.md). No MUI, no webfonts, no CDN: the box has no
internet.

## Run

Node 20.19+, 22.12+ or 24+ (`engines` in `package.json`; vite 7 and vitest 4 need it).

```bash
npm ci
NEXT_PUBLIC_MOCK=1 npm run dev          # in-browser fake backend (no box, no node mock needed)
# or, against the WebSocket contract without the box:
npm run mock-backend                    # node scripts/mock-backend.mjs on :5000
npm run dev                             # talks to http://localhost:5000
```

| Env (build-time, `NEXT_PUBLIC_*` is inlined) | Default | Meaning |
|---|---|---|
| `NEXT_PUBLIC_BACKEND_URL` | `http://localhost:5000` | HTTP base; `/ws` is derived from it (`ws://…/ws`) |
| `NEXT_PUBLIC_REPO_URL` | `https://github.com/mobilint/mobilint-qbruntime-demo` | QR code target |
| `NEXT_PUBLIC_MOCK` | unset | `1` → use `src/mock/browser.ts` instead of the network |

`overrides` raises the postcss that next pins (8.4.31, reported by four advisories) to a patched 8.5 release; the
built CSS is byte-identical to the 8.4.31 build. `vite` is held at 7 so the test toolchain keeps rollup / esbuild.

Changing dependencies: the lock file is written by npm 11 (it records `libc` for the platform binaries, as on
`main`). `npm ci` installs it with npm 10 as well, which is what the Docker builder does. To add or upgrade a
package use npm 11 (`npx npm@11 install ...`): npm 10.9 drops the `libc` fields and fails to resolve vitest 4's
peers (`Cannot read properties of null (reading 'edgesOut')`).

Quality gate: `npm run lint`, `npm run typecheck`, `npm test` (vitest: diff, slot substitution, morph frames),
`npm run build` (standalone output). Docker: `frontend.Dockerfile` (node:20-alpine multi-stage, `node server.js`).
Pass `--build-arg NEXT_PUBLIC_BACKEND_URL=http://<box>:5000` when the browser is not on the box itself.

URL flags: `?kiosk=1` requests fullscreen on the first key/click. `F11` toggles fullscreen at any time.

## Layout (1920×1080, no page scroll)

```
src/
  i18n.ts                    all UI strings (en; add ko/ja/zh objects with the same keys)
  app/{layout,page}.tsx      shell; globals.css = dark theme, CSS variables, Monaco decoration classes
  components/
    Lab.tsx                  state owner: tracks, mode, step, After text, run, output, telemetry, idle/attract
    TopBar.tsx               title, zone message, A/B/C tabs, Guide ⇄ Hands-on, device badge, connection dot
    BeforePane.tsx           read-only Monaco (removed / modified lines marked)
    AfterPane.tsx            Monaco with slot locking, diff + pencil + step decorations, Ctrl+Enter / Esc
    OptionControls.tsx       select / text / image controls generated from track.options
    RunBar.tsx               Run / Stop / Reset / Open in VS Code
    OutputTerminal.tsx       terminal (server lines dimmed, stderr warm), result image for track C
    CounterCard.tsx          0 lines rewritten · N lines changed · M total + guide steps with Next / Back
    TelemetryCard.tsx, Gauge.tsx   util % / W / °C gauges, device name, memory
    AttractOverlay.tsx       30 s idle loop: Before typed into After, zone message, call to action
    QrBadge.tsx              QR for NEXT_PUBLIC_REPO_URL
  hooks/useIdle.ts           30 s attract + 90 s reset timers; useFullscreen.ts  F11 / ?kiosk=1
  lib/
    types.ts                 contract shapes          config.ts   env + urls
    diff.ts (+test)          LCS line diff, del/add pairing by bigram similarity → added / modified / removed
    slots.ts (+test)         marker stripping, quoted-literal substitution, template lines, locked-line check
    morph.ts (+test)         attract animation frames from diff ops
    socket.ts                WebSocket client, reconnect 1 s → 5 s, subscribe_telemetry on open
    api.ts                   /api/health, /api/tracks, /api/reset (switches to the mock when NEXT_PUBLIC_MOCK=1)
    monaco.ts                offline Monaco: `loader.config({ monaco })`, worker via `new Worker(new URL(...))`, theme
    run.ts                   run / output line types, run_id (crypto.randomUUID)
  mock/
    tracks.mjs               three tracks with marker-annotated npu.py (shared by browser mock + node script)
    sim.mjs                  run simulation (accepted → lines → image → exit), guard, telemetry generator
    browser.ts               in-browser fake HTTP + socket
scripts/mock-backend.mjs     node + ws implementation of the contract on :5000
```

## Behaviour and decisions

- **Offline Monaco.** The editor is bundled from the `monaco-editor` package and registered with
  `@monaco-editor/react` through `loader.config({ monaco })`; the editor worker is a webpack-emitted chunk
  (`new Worker(new URL("monaco-editor/esm/vs/editor/editor.worker.js", import.meta.url))`). The loader's
  default CDN path string still exists in the bundle but is never used. Panes are loaded with
  `next/dynamic({ ssr: false })`. `next build` must use webpack (Next 15 default), not Turbopack.
- **Edit locking.** Slot lines (`edit_lines`) are editable in both modes; every other line is locked. A
  change is accepted only if it touches slot lines and keeps the line count (no inserted / removed
  newlines), so slot line numbers stay valid for the backend's line-by-line guard. Anything else is reverted
  with `editor.trigger("undo")` (hard full-range `pushEditOperations` only if the undo did not restore the
  last good text), the touched lines flash red and a toast says "This line is locked in the demo".
- **Guide vs Hands-on.** In Guide the After editor is read-only: the dropdowns and the prompt field are the only
  way to change the slot lines, and the step list highlights what changed. Hands-on unlocks the pencil-marked slot
  lines for typing (every other line stays locked) and swaps the step text for a hint; the controls stay and read
  their value back from the code. The mode toggle is in the top bar; Idle-90 s returns to Guide, step 1, template code.
- **Options → code.** `applyOption` writes into one quoted literal on the slot line whose `name` equals the
  option key. Which literal: the one directly after `key=` or `"key":` when the option key appears on the line
  (`model="…"`, `{"content": "…"}` for key `content`), otherwise the *longest* literal on the line (so a
  `prompt` option lands in the message text of `messages = [{"role": "user", "content": "…"}]`, not in
  `"role"`). Escapes and comments are honoured. If the option (or a value entry) carries `template`
  (`{value}` placeholder) the whole line is replaced; if the line has no literal but is an
  `import`/`from … import` line, the text after `import` is replaced. Controls read their displayed value back from the code, so hand edits in Hands-on mode are
  reflected (unknown values show as a disabled entry). Options without a slot (e.g. `image`) are state only
  and travel in `run.options`.
- **Counter.** `N lines changed` = added + modified lines of the diff between the *current* After text and
  the Before text; `M lines total` = After line count. `0 lines rewritten` is copy.
- **Diff.** LCS over trimmed-right lines; inside each change run, deleted and added lines are paired as
  "modified" by bigram Dice similarity (≥ 0.45) rather than position, leftovers are plain removed/added.
- **Output.** `accepted` prints `spawned <command> · <cwd>` (the contract carries no pid, see below).
  `exit` prints `exit <code> · <elapsed> s · first output <first> s` in green/red; `killed` → `stopped`,
  `timeout` → `timeout after …`. Non-zero exit (and a `rejected`) shows **Reset to solution**, which restores
  the template with the current option values. Messages for other `run_id`s are ignored.
- **Run / Reset.** Run = one `run_id` per click, `Ctrl+Enter` also inside the editor. Reset (`Esc`) sends `stop`
  if a run is live, then restores template code, option defaults, step 1 and clears the output. Switching
  tracks does the same for the new track (per-track drafts are not kept). The 90 s idle reset never sends
  `stop`; if a run is live it is applied when `exit` arrives.
- **Attract.** After 30 s without input (keyboard, mouse move/click, wheel, touch) and no live run, a
  full-screen overlay retypes Before into After for the current track and loops. A key press, click or touch
  dismisses it and is swallowed so it does not reach the editor; mouse movement alone does not dismiss it.
- **Telemetry.** `subscribe_telemetry` is sent on every (re)connect; gauges show `—` for null and dim when no
  tick arrived for 4 s. Gauge maxima: 100 %, 70 W (MLX-A1 envelope), 100 °C.
- **Health.** `/api/health` is polled every 5 s: green badge with `device.name` when `available`, red `no NPU`
  otherwise (also when the backend is unreachable). `busy` is shown next to the badge.
- **Open in VS Code** renders only when the track has `source_path` (not in the contract today) as a
  `vscode://file/<path>` link.
- **i18n**: `src/i18n.ts` holds every string under `en`; `fmt()` does `{placeholder}` substitution.

## Not in the contract (requests for the backend)

- `accepted.pid: number` — the spec text asks to print the pid; the message only has `command` and `cwd`.
- `Track.source_path: string` — absolute path of `npu.py` on the box for the "Open in VS Code" link.
- `TrackOption.template` / `OptionValue.template: string` (`{value}` placeholder) — only needed for a select
  that rewrites a whole line (e.g. an import); the frontend already supports it.
- `Track.title` is used for the tabs as `A · LLM Serving`; `badge`, `audience`, `npu_steps`, `default_prompt`
  are accepted but only `npu_steps` is displayed (second chip row under the Before pane).
