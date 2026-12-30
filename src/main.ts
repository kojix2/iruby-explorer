import { tr, localized, language, applyLanguage, type Language } from './i18n'
import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import './style.css'
import { UpgradeLab } from './upgrade'
import { compareCell } from './compare'
import { NotebookView, type Protocol } from './notebook'
import {
  createElement,
  BookOpen,
  Sun,
  Moon,
  NotebookText,
  Plus,
  ListStart,
  Columns2,
  ChevronDown,
  RotateCcw,
  FileCode2,
  StepBack,
  StepForward,
  Play,
  Pause,
  Square,
  ArrowLeft,
  ArrowRight,
  Maximize2,
  Minimize2,
  ListFilter,
  List,
  Braces,
  Copy,
  Check,
  Download,
  X,
  ExternalLink,
  Workflow,
  Mail,
  Cpu,
  CircleHelp,
  Layers,
  FlaskConical,
} from 'lucide'
import { KernelView } from './inside'
import { OmqView, QueueLab } from './omq'
import {
  samples,
  channels,
  decode,
  help,
  type Channel,
  type Message,
  type FrameSet,
  type Topology,
} from './protocol'

import './i18n.css'

const el = (id: string) => document.getElementById(id)!
const button = (id: string) => el(id) as HTMLButtonElement
const select = (id: string) => el(id) as HTMLSelectElement
const icons = {
  book: BookOpen,
  sun: Sun,
  moon: Moon,
  code: NotebookText,
  add: Plus,
  all: ListStart,
  compare: Columns2,
  down: ChevronDown,
  reset: RotateCcw,
  file: FileCode2,
  prev: StepBack,
  next: StepForward,
  play: Play,
  pause: Pause,
  stop: Square,
  left: ArrowLeft,
  right: ArrowRight,
  expand: Maximize2,
  shrink: Minimize2,
  filter: ListFilter,
  log: List,
  detail: Braces,
  copy: Copy,
  check: Check,
  save: Download,
  close: X,
  external: ExternalLink,
  flow: Workflow,
  mail: Mail,
  cpu: Cpu,
  info: CircleHelp,
  layers: Layers,
  flask: FlaskConical,
}
const icon = (name: keyof typeof icons) =>
  createElement(icons[name], { width: 18, height: 18, 'stroke-width': 1.85, 'aria-hidden': 'true' })
document
  .querySelectorAll<HTMLElement>('[data-i]')
  .forEach((i) => i.replaceWith(icon(i.dataset.i as keyof typeof icons)))
function setIcon(id: string, name: keyof typeof icons, title: string) {
  el(id).replaceChildren(icon(name))
  el(id).title = title
  el(id).setAttribute('aria-label', title)
}
function theme(dark: boolean) {
  document.documentElement.classList.toggle('dark', dark)
  setIcon(
    'theme',
    dark ? 'sun' : 'moon',
    dark ? tr('ライトモード', 'Light mode') : tr('ダークモード', 'Dark mode'),
  )
}
theme(localStorage.theme === 'dark')
el('theme').onclick = () => {
  const dark = !document.documentElement.classList.contains('dark')
  localStorage.theme = dark ? 'dark' : 'light'
  theme(dark)
}

let messages: Message[] = []
const kernelView = new KernelView((i) => jump(i), modal)
const omqView = new OmqView((i) => jump(i), modal)
const lab = new QueueLab((action) => worker.postMessage({ lab: action }), modal)
const views = localized(() => ({
  network: {
    hash: '',
    panel: 'network',
    timeline: undefined,
    help: 'channels',
    unit: tr('メッセージ', 'message'),
  },
  omq: { hash: '#omq', panel: 'sockets', timeline: omqView, help: 'omqHelp', unit: tr('配送', 'delivery') },
  inside: {
    hash: '#internals',
    panel: 'inside',
    timeline: kernelView,
    help: 'insideHelp',
    unit: tr('処理', 'call'),
  },
}))
type View = keyof typeof views
let timeline: KernelView | OmqView | undefined
const position = () => timeline?.cursor ?? index
const length = () => timeline?.steps.length ?? messages.length
let normal: { messages: Message[]; index: number; view: View } | undefined
let originalTopology: Topology
let topology: Topology | undefined
let activeView: View = 'network'
function switchView(hash = location.hash) {
  pause()
  const names = Object.keys(views) as View[]
  const selected = names.find((key) => views[key].hash === hash) ?? 'network'
  activeView = selected
  timeline = views[selected].timeline
  for (const key of names) {
    const active = key === selected
    el(views[key].panel).hidden = !active
    el(views[key].help).hidden = !active
    el(key + 'View').setAttribute('aria-pressed', String(active))
  }
  el('lab').hidden = selected !== 'omq' || !!normal
  const unit = views[selected].unit
  el('prev').title = tr('前の', 'Previous ') + unit
  el('next').title = tr('次の', 'Next ') + unit
  seek.setAttribute('aria-label', unit + tr('の再生位置', ' playback position'))
  go(index)
}
function setView(key: View) {
  const hash = normal
    ? '#upgrade/' + upgrade.key + (key === 'network' ? '' : '/' + views[key].hash.slice(1))
    : views[key].hash
  window.history.replaceState(null, '', location.pathname + location.search + hash)
  switchView(views[key].hash)
}
el('lab').onclick = () => lab.open()
el('networkView').onclick = () => setView('network')
el('insideView').onclick = el('kernel').onclick = () => setView('inside')
el('omqView').onclick = el('omq').onclick = () => setView('omq')
window.addEventListener('hashchange', route)

let index = 0,
  playing = false,
  timer = 0,
  busy = false,
  ready = false,
  waiting = false
let worker: Worker,
  lastStart = 0,
  timeout = 0,
  copyText = '',
  restartAfter = false
let versions = { ruby: '…', iruby: '…', omq: '…' }
const seek = el('seek') as HTMLInputElement
const filter = select('filter')
const examples = select('examples')
const dialog = document.querySelector('dialog')!
const html = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
function modal(title: string, body: string) {
  pause()
  el('title').textContent = title
  el('body').innerHTML = body
  dialog.showModal()
}
for (const key in help) el(key).onclick = () => modal(...help[key])
el('close').onclick = () => dialog.close()
dialog.onclick = (e) => {
  if (e.target === dialog) dialog.close()
}
el('status').onclick = () =>
  modal(
    tr('実行環境', 'Runtime'),
    tr(
      `<h3>Ruby ${versions.ruby} · WebAssembly</h3>
  <p>IRuby ${versions.iruby} と OMQ ${versions.omq} を Web Worker 内で実行しています。Notebook は Protocol ${book.protocol} を使用中です。5.5 は移行ラボの機能を統合した試作版です。5.0 と 5.5 はセルのコードを共有し、変数・実行番号・出力を別々に保持します。移行ラボは専用 Worker で各変更を個別に試作します。</p>
  <p>コードの評価には Binding、通信には OMQ のソケットとブラウザ向けのメモリ内通信を使います。カーネルの再起動やページの更新で変数はリセットされます。</p>`,
      `<h3>Ruby ${versions.ruby} · WebAssembly</h3><p>IRuby ${versions.iruby} and OMQ ${versions.omq} run in a Web Worker. This notebook uses protocol ${book.protocol}. The 5.5 prototype combines the migration experiments. Both versions share your source code and keep separate variables, execution counts and outputs. The migration lab runs in its own worker.</p><p>Ruby evaluates code in a Binding and communicates through in-memory OMQ sockets. Restarting a kernel resets its state. Reloading resets both kernels.</p>`,
    ),
  )
el('expand').onclick = () => {
  const expanded = el('diagram').classList.toggle('expanded')
  setIcon(
    'expand',
    expanded ? 'shrink' : 'expand',
    expanded ? tr('元のサイズに戻す', 'Restore size') : tr('通信フローを拡大', 'Expand diagram'),
  )
}
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !dialog.open && el('diagram').classList.contains('expanded')) el('expand').click()
})
let toastTimer = 0
function toast(text: string) {
  el('toast').hidden = false
  el('toast').textContent = text
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => (el('toast').hidden = true), 3500)
}

examples.add(new Option(tr('サンプル', 'Examples'), ''))
examples.options[0].disabled = true
samples.forEach(([name], i) => examples.add(new Option(name, String(i))))
examples.onchange = () => {
  const [, code, request] = samples[Number(examples.value)]
  if (request) {
    el('sampleTitle').textContent = tr('サンプル', 'Examples')
    run(request)
  } else {
    const editor = book.active.editor
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: code },
      selection: { anchor: 0 },
    })
    el('sampleTitle').textContent = tr('サンプル', 'Examples')
    editor.focus()
  }
  examples.value = ''
}
function channelsUsed(): Channel[] {
  return [...new Set(messages.map((m) => m.channel))]
}
function renderRows(reset = false) {
  if (reset) {
    kernelView.load(messages)
    omqView.load(messages)
    const used = channelsUsed()
    filter.replaceChildren(new Option(tr('すべて', 'All'), ''))
    used.forEach((c) => filter.add(new Option(channels[c][0], c)))
    el('channels').innerHTML = (used.length ? used : ['shell', 'iopub'])
      .map((c) => `<span class="${c}"><em></em>${channels[c as Channel][0]}</span>`)
      .join('')
  }
  el('total').textContent = String(messages.length)
  el('rows').replaceChildren()
  messages.forEach((m, i) => {
    if (filter.value && filter.value !== m.channel) return
    const row = document.createElement('button')
    row.className = 'columns row ' + m.channel
    row.id = 'row' + i
    row.title = m.inbound ? 'Frontend → IRuby Kernel' : 'IRuby Kernel → Frontend'
    row.innerHTML = `<span>${String(i + 1).padStart(2, '0')}</span><span class="badge">${channels[m.channel][0]}</span><span class="dir">${icon(m.inbound ? 'right' : 'left').outerHTML}</span><code>${html(m.type)}</code><span class="summary"></span>`
    row.lastElementChild!.textContent = m.summary.slice(0, 120)
    row.onclick = () => go(i)
    el('rows').append(row)
  })
}
filter.onchange = () => {
  pause()
  renderRows()
  go(
    Math.max(
      0,
      messages.findIndex((m) => m.channel === filter.value),
    ),
  )
}

function scene(m?: Message) {
  const inbound = m?.inbound ?? true
  const extra = m && !['shell', 'iopub'].includes(m.channel)
  const routes: Channel[] = extra ? [m.channel] : ['shell', 'iopub']
  const label = (c: Channel) => channels[c][0]
  for (const side of ['left', 'right']) {
    const links = el(side)
    links.classList.toggle('single', routes.length === 1)
    links.innerHTML = routes
      .map((c) => {
        const active = c === m?.channel
        const forward = active ? inbound : c === 'shell'
        return `<div class="route ${c} ${active ? 'active' : ''} ${forward ? 'forward' : 'back'}">
        <b>${side === 'left' ? label(c) : (topology?.[c].server ?? channels[c][2])}</b><i></i><i></i>
        ${active ? '<span class="packet">' + icon('mail').outerHTML + '</span>' : ''}</div>`
      })
      .join('')
  }
  el('current').className = m?.channel || ''
  el('current').textContent = m?.type || ''
  el('description').textContent =
    m?.hint ||
    (ready
      ? tr('セルを実行すると通信が表示されます。', 'Run a cell to see its messages.')
      : tr('Ruby Wasm を起動しています…', 'Starting Ruby Wasm…'))
  el('nodes').dataset.direction = inbound ? 'in' : 'out'
  const nodes = el('nodes')
  nodes.classList.remove('animating')
  if (playing) {
    // Restart the three independent node animations on every message.
    void nodes.offsetWidth
    nodes.classList.add('animating')
  }
}
function highlight(input: string) {
  return html(input).replace(
    /("(?:\\.|[^"\\])*")(:?)|\b(true|false|null|-?\d+(?:\.\d+)?)\b/g,
    (token, _str, colon, primitive) =>
      `<span class="${colon ? 'key' : primitive ? 'literal' : 'string'}">${token}</span>`,
  )
}
const sources = import.meta.glob<string>(
  ['../vendor/**/*.rb', './kernel.rb', './omq.rb', './frontend.rb', './upgrade.rb'],
  {
    query: '?raw',
    import: 'default',
  },
)
async function fillSource(pre: HTMLElement, path: string, line: number) {
  const source = sources[path.includes('/') ? '../vendor/' + path : './' + path]
  if (!source) return
  const lines = (await source()).split('\n')
  const first = lines[line - 1]
  const indent = first.search(/\S/)
  let end = line
  if (!/\) = |def \w+ = |; end/.test(first)) {
    while (end < lines.length && end < line + 100) {
      const next = lines[end++]
      if (next.search(/\S/) === indent && next.trim() === 'end') break
    }
  }
  pre.textContent =
    path +
    ' · L' +
    line +
    '\n\n' +
    lines
      .slice(line - 1, end)
      .map((s) => s.slice(indent))
      .join('\n')
}
el('omqSource').onclick = el('openMethod').onclick = () => {
  const call = timeline?.steps[position()]?.call
  if (!call) return
  modal(call.name, '<pre id="methodSource"></pre>')
  void fillSource(el('methodSource'), call.path, call.line)
}
el('frontend').onclick = () => {
  const [title, intro] = help.frontend
  const m = messages[index]
  if (!m) return modal(title, intro)
  modal(title, intro + '<h3 id="clientMessage"></h3><pre id="clientId"></pre><div id="clientCalls"></div>')
  el('clientMessage').textContent = m.type + (m.inbound ? tr(' を送信', ' sent') : tr(' を受信', ' received'))
  el('clientId').textContent = m.json
    ? m.inbound
      ? 'header.msg_id\n' + m.json.header.msg_id
      : m.json.parent_header.msg_id
        ? 'parent_header.msg_id\n' + m.json.parent_header.msg_id
        : tr('parent_header = {}　親のない通知', 'parent_header = {} · no parent')
    : m.type === 'SUBSCRIBE'
      ? tr('OMQ が購読条件を通知します。', 'OMQ sends the subscription prefix.')
      : tr('Heartbeat はバイト列を送受信します。', 'Heartbeat echoes raw bytes.')
  renderCalls(el('clientCalls'), m, true)
}
function renderCalls(data: HTMLElement, m: Message, frontendOnly = false) {
  data.innerHTML = frontendOnly
    ? ''
    : tr(
        '<p class="note">前の通信からこのメッセージの受信までに呼ばれた主なメソッドです。選択するとコードが開きます。</p>',
        '<p class="note">These methods ran between the previous delivery and this one. Select a method to read its source.</p>',
      )
  const calls = frontendOnly ? m.calls.filter((c) => c.path === 'frontend.rb') : m.calls
  calls.forEach(({ name, path, line }, i) => {
    const item = document.createElement('details')
    item.addEventListener('toggle', () => {
      if (item.open) pause()
    })
    const group =
      path === 'upgrade.rb'
        ? 'Upgrade'
        : path === 'frontend.rb'
          ? 'Frontend'
          : path.startsWith('iruby/')
            ? 'IRuby'
            : path.startsWith('omq/')
              ? 'OMQ'
              : 'Wasm'
    item.innerHTML = `<summary><span>${i + 1}</span><code>${html(name)}</code><b class="${group}">${group}</b></summary>`
    item.ontoggle = async () => {
      if (!item.open || item.querySelector('pre')) return
      const pre = document.createElement('pre')
      item.append(pre)
      await fillSource(pre, path, line)
    }
    data.append(item)
  })
}
const modes = ['json', 'frames', 'calls']
let mode = 'json'
for (const id of modes)
  el(id).onclick = () => {
    mode = id
    detail()
    syncCall()
  }
function detail() {
  const m = messages[index]
  modes.forEach((id) => el(id).setAttribute('aria-pressed', String(id === mode)))
  const data = el('data')
  data.scrollTop = 0
  if (!m) {
    data.replaceChildren()
    return
  }
  copyText = JSON.stringify(mode === 'calls' ? m.calls : mode === 'frames' ? m.frames : m.json, null, 2)
  if (mode === 'calls') {
    renderCalls(data, m)
  } else if (mode === 'frames') {
    const names = !m.json
      ? ['bytes']
      : [
          m.channel === 'iopub' ? 'topic' : 'identity',
          'delimiter',
          'signature',
          'header',
          'parent_header',
          'metadata',
          'content',
        ]
    data.innerHTML = m.frames
      .map((f, i) =>
        tr(
          `<div class="frame"><strong>${i}　${names[i]}</strong><code>${m.type === 'SUBSCRIBE' ? '0x01' : f ? html(f) : '""　（署名なし）'}</code></div>`,
          `<div class="frame"><strong>${i}　${names[i]}</strong><code>${m.type === 'SUBSCRIBE' ? '0x01' : f ? html(f) : '""　(unsigned)'}</code></div>`,
        ),
      )
      .join('')
  } else if (!m.json) {
    data.innerHTML =
      m.type === 'SUBSCRIBE'
        ? tr(
            '<p>OMQ の購読通知です。0x01 は購読開始、続く空文字列は全トピックを表します。</p>',
            '<p>OMQ subscription notification. The byte 0x01 starts a subscription. An empty prefix matches all topics.</p>',
          )
        : tr(
            '<p>Heartbeat は JSON を使いません。フレームで送受信したバイト列を確認できます。</p>',
            '<p>Heartbeat uses raw bytes. Open Frames to see them.</p>',
          )
    copyText = m.frames[0]
  } else data.innerHTML = '<pre>' + highlight(copyText) + '</pre>'
}
el('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(copyText)
    setIcon('copy', 'check', tr('コピーしました', 'Copied'))
    setTimeout(() => setIcon('copy', 'copy', tr('コピー', 'Copy')), 1300)
  } catch {
    toast(
      tr(
        'コピーできませんでした。テキストを選択してコピーしてください。',
        'Select the text and copy it manually.',
      ),
    )
  }
}
el('download').onclick = () => download(messages, 'iruby-trace.json')
function download(data: unknown, name: string) {
  const a = document.createElement('a')
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

function renderPosition() {
  const n = length(),
    pos = position()
  el('step').innerHTML = `<b>${n ? pos + 1 : 0}</b> / ${n}`
  seek.max = String(Math.max(n, 1))
  seek.value = String(pos + 1)
  seek.style.setProperty('--progress', (100 * pos) / Math.max(1, n - 1) + '%')
  seek.disabled = !n
  button('prev').disabled = !pos
  button('next').disabled = pos >= n - 1
  for (const id of ['play', 'copy', 'download']) button(id).disabled = !n
}
function renderStep(refresh: boolean) {
  renderPosition()
  if (timeline) timeline.render(position(), playing)
  else scene(messages[index])
  if (!refresh) {
    syncCall()
    return
  }
  const row = el('row' + index)
  document.querySelector('#rows .selected')?.classList.remove('selected')
  if (row) {
    row.classList.add('selected')
    const rows = el('rows')
    const y = row.offsetTop - rows.scrollTop
    if (y < 0 || y + row.offsetHeight > rows.clientHeight)
      rows.scrollTop = row.offsetTop - (rows.clientHeight - row.offsetHeight) / 2
  }
  detail()
  syncCall()
}
function syncCall() {
  if (mode !== 'calls') return
  const active = timeline?.steps[position()]?.call
  el('data')
    .querySelectorAll('details')
    .forEach((item, i) => {
      const match = active && messages[index]?.calls[i] === active
      item.classList.toggle('here', !!match)
      if (match) {
        const data = el('data')
        const y = item.getBoundingClientRect().top - data.getBoundingClientRect().top
        if (y < 0 || y + item.offsetHeight > data.clientHeight) data.scrollTop += y - data.clientHeight / 2
      }
    })
}
function pause() {
  clearTimeout(timer)
  playing = false
  el('nodes').classList.remove('animating')
  el('edges').querySelector('circle')?.remove()
  omqView.pause()
  setIcon('play', 'play', tr('再生', 'Play'))
}
function go(row: number) {
  jump(timeline ? timeline.focusRow(row) : row)
}
function jump(pos: number) {
  pause()
  move(pos)
}
function move(pos: number) {
  const previous = messages[index]
  index = timeline ? (timeline.steps[pos]?.row ?? 0) : pos
  if (timeline) timeline.cursor = pos
  if (filter.value && messages[index]?.channel !== filter.value) {
    filter.value = ''
    renderRows()
  }
  const sameRow =
    timeline && previous && previous === messages[index] && el('row' + index)?.classList.contains('selected')
  renderStep(!sameRow)
}
function advance(pos = position()) {
  const ms = (timeline === omqView ? 1100 : timeline ? 1250 : 1650) / Number(select('speed').value)
  el('nodes').style.setProperty('--duration', ms * 0.82 + 'ms')
  el('diagram').style.setProperty('--pace', ms + 'ms')
  move(pos)
  timer = window.setTimeout(() => {
    if (position() >= length() - 1) pause()
    else advance(position() + 1)
  }, ms)
}
function play() {
  if (!length()) return
  if (position() === length() - 1) jump(0)
  if (filter.value) {
    filter.value = ''
    renderRows()
  }
  playing = true
  setIcon('play', 'pause', tr('一時停止', 'Pause'))
  advance()
}
el('play').onclick = () => (playing ? pause() : play())
el('prev').onclick = () => jump(position() - 1)
el('next').onclick = () => jump(position() + 1)
seek.oninput = () => jump(Number(seek.value) - 1)
select('speed').onchange = () => {
  if (playing) {
    clearTimeout(timer)
    advance()
  }
}

type Notice = string | Record<Language, string> | (() => string)
let currentNotice: Notice = ''
function notice(value: Notice = '') {
  currentNotice = value
  const text = typeof value === 'function' ? value() : typeof value === 'string' ? value : value?.[language]
  el('service').textContent = text
  el('service').hidden = !text
}
const book = new NotebookView(el('cells'), samples[0][1], {
  run: () => run(),
  forget: (id) => kernels.forEach((k) => k.worker.postMessage({ type: 'forget', id })),
  select: (trace) => {
    notice()
    if (messages === trace) return
    messages = trace
    renderRows(true)
    go(0)
  },
})
el('addCell').onclick = () => book.add()
el('saveBook').onclick = () => worker.postMessage({ type: 'export', cells: book.drafts() })
el('runAll').onclick = () => {
  const cells = book.drafts()
  const first = cells.find((c) => c.code.trim())
  if (!first) return toast(tr('実行するコードを入力してください。', 'Enter some code to run.'))
  book.activate(first.id)
  initialRun = false
  send('run_all', { cells })
}

type Runtime = { worker: Worker; topology: Topology; startup: Message[] }
const kernels = new Map<Protocol, Runtime>()
const probe = select('probe')
let comparing = false
let suspended = false
let action = ''
function showTrace(trace: Message[], row = 0) {
  pause()
  messages = trace
  renderRows(true)
  go(row)
}
function displayActive() {
  const trace = book.active.trace
  if (trace.length) {
    notice()
    showTrace(trace)
  } else {
    showConnection()
  }
}
function showConnection() {
  const startup = kernels.get(book.protocol)!.startup
  const welcome = startup.findIndex((m) => m.type === 'iopub_welcome')
  showTrace(startup, welcome >= 0 ? welcome : startup.findIndex((m) => m.type === 'kernel_info_reply'))
  notice(() =>
    welcome >= 0
      ? tr(
          '5.5 試作 · XPUB の購読を確認しました。接続ログを表示中です。',
          '5.5 prototype · XPUB subscription confirmed. Showing the connection log.',
        )
      : tr('5.0 · PUB の接続ログを表示中です。', '5.0 · Showing the PUB connection log.'),
  )
}
function switchProtocol(protocol: Protocol, done: () => void = displayActive) {
  if (!ready || busy || waiting || normal) return
  pause()
  notice()
  if (book.protocol === protocol) {
    done()
    return
  }
  book.switchTo(protocol)
  showTrace([])
  const cached = kernels.get(protocol)
  if (!cached) {
    boot(false, done)
    return
  }
  worker = cached.worker
  topology = originalTopology = cached.topology
  omqView.connect(topology)
  state(tr('待機中', 'Idle'), 'ok')
  done()
}
el('v50').onclick = () => switchProtocol('5.0')
el('v55').onclick = () => switchProtocol('5.5')
probe.onchange = () => {
  const type = probe.value
  probe.value = ''
  if (type === 'connection') showConnection()
  else run(type)
}
function compare() {
  compareCell(
    book.active.draft().code,
    book.active.history,
    modal,
    () => {
      dialog.close()
      comparing = true
      switchProtocol('5.0', () => run())
    },
    (version, row) => {
      dialog.close()
      switchProtocol(version, () => showTrace(book.active.trace, row))
    },
  )
}
el('compare').onclick = compare
el('probePaused').onclick = () => send('control_info')
el('continue').onclick = () => send('resume')
el('abort').onclick = () => {
  comparing = false
  send('interrupt_request')
}
function state(text: string, kind: string) {
  document.querySelectorAll<HTMLButtonElement>('[data-lang]').forEach((b) => (b.disabled = busy || !ready))
  el('state').textContent = text
  el('status').className = kind
  button('run').disabled = !ready && !busy
  const locked = !ready || busy || waiting
  button('upgradeBtn').disabled = locked
  for (const id of ['v50', 'v55', 'compare', 'probe']) (el(id) as HTMLButtonElement).disabled = locked
  el('v50').setAttribute('aria-pressed', String(book.protocol === '5.0'))
  el('v55').setAttribute('aria-pressed', String(book.protocol === '5.5'))
  el('suspended').hidden = !waiting || busy
  el('continue').hidden = !suspended
  el('abort').hidden = book.protocol === '5.0'
  el('version').textContent =
    'Ruby ' +
    versions.ruby +
    ' (Wasm)   ·   IRuby ' +
    versions.iruby +
    '   ·   OMQ ' +
    versions.omq +
    '   ·   Protocol ' +
    book.protocol +
    (book.protocol === '5.5' ? tr(' 試作', ' prototype') : '')
  book.lock(locked)
  for (const id of ['saveBook', 'addCell', 'runAll']) button(id).disabled = locked
  examples.disabled = locked
  button('lab').disabled = !ready || busy
  el('run').replaceChildren(
    icon(busy || waiting ? 'stop' : 'play'),
    busy || waiting ? tr('停止', 'Stop') : tr('実行', 'Run'),
  )
  el('input').hidden = !waiting || busy || suspended
}
function fail(reason: string) {
  comparing = false
  kernels.delete(book.protocol)
  worker.terminate()
  clearTimeout(timeout)
  busy = ready = waiting = false
  state(tr('停止中', 'Stopped'), 'error')
  notice(reason + tr(' 再起動ボタンで復帰できます。', ' Restart the kernel to continue.'))
}
function boot(initial = false, done?: () => void) {
  clearTimeout(timeout)
  kernels.get(book.protocol)?.worker.terminate()
  kernels.delete(book.protocol)
  busy = ready = waiting = restartAfter = false
  book.reset()
  state(tr('起動中', 'Starting'), 'loading')
  worker = new Worker(new URL('./worker.ts', import.meta.url), {
    type: 'module',
    name: 'notebook-' + book.protocol,
  })
  const owner = worker
  worker.onerror = (e) => {
    if (owner === worker)
      fail(e.message || tr('Worker の起動に失敗しました。', 'Could not start the worker.'))
  }
  worker.onmessage = ({ data }) => {
    if (!data || typeof data !== 'object') return
    if (data.notebook) return download(data.notebook, 'iruby-lab.ipynb')
    if (owner !== worker) return
    if (data.lab || data.labError) {
      lab.update(data.lab, data.labError)
      return
    }
    if (data.error) {
      fail(data.error)
      return
    }
    if (data.versions && !ready) {
      if (data.versions.protocol !== book.protocol)
        return fail(tr('カーネルの版を確認できません。', 'Could not verify the protocol version.'))
      kernels.set(book.protocol, {
        worker,
        topology: data.topology,
        startup: data.versions.startup.map(decode),
      })
      topology = originalTopology = data.topology
      omqView.connect(data.topology)
      versions = data.versions
      ready = true
      state(tr('待機中', 'Idle'), 'ok')
      if (done) done()
      else if (initial && book.active.editor.state.doc.toString() === samples[0][1])
        run('execute_request', true)
      return
    }
    if (!busy || !Array.isArray(data.events)) return
    clearTimeout(timeout)
    const first = !waiting
    let next: Message[]
    try {
      next = data.events.map((e: FrameSet) => decode(e))
    } catch {
      fail(tr('不正なメッセージを受信しました。', 'Received an invalid message.'))
      return
    }
    const start = first ? 0 : messages.length
    messages = first ? next : messages.concat(next)
    busy = false
    waiting = data.waiting
    suspended = waiting && data.prompt == null
    // Unlocking the editor can fire focusin and reselect the active trace.
    if (data.cell) book.output(data.cell, messages, performance.now() - lastStart)
    for (const update of data.updates ?? []) book.updateDisplay(update)
    state(
      waiting ? (suspended ? tr('一時停止', 'Paused') : tr('入力待ち', 'Input')) : tr('待機中', 'Idle'),
      waiting ? 'loading' : 'ok',
    )
    notice(data.notice)
    renderRows(true)
    const focus =
      action === 'control_info' || action === 'interrupt_request'
        ? messages.findIndex((m, i) => i >= start && m.channel === 'control' && !m.inbound)
        : -1
    if (focus >= 0) go(focus)
    else if (timeline && !waiting && !initialRun)
      jump(
        Math.max(
          0,
          timeline.steps.findIndex((s) => s.row === start),
        ),
      )
    else go(waiting ? messages.length - 1 : start)
    if (!waiting) (el('answer') as HTMLInputElement).value = ''
    if (waiting) {
      if (suspended)
        notice(
          data.notice ??
            (() =>
              tr(
                '一時停止中です。Control の照会、再開、割り込みを試せます。',
                'Paused. Query Control, resume or interrupt the cell.',
              )),
        )
      else {
        el('input').querySelector('label')!.textContent = book.protocol + ' · ' + data.prompt
        el('answer').focus()
      }
    } else if (comparing) {
      if (book.protocol === '5.0') {
        switchProtocol('5.5', () => run())
        return
      }
      comparing = false
      compare()
    } else if (data.next_id) {
      book.activate(data.next_id)
      send('next_cell')
    } else if (!initialRun && focus < 0) play()
    if (restartAfter) boot()
    else if (!waiting && location.hash.startsWith('#upgrade')) route()
  }
}
let initialRun = false
function send(type: string, payload: object = {}) {
  action = type
  notice(comparing ? book.protocol + tr(' で比較実行中…', ' · Running comparison…') : '')
  if (['execute_request', 'run_all', 'next_cell'].includes(type)) book.start()
  pause()
  busy = true
  state(tr('実行中', 'Running'), 'loading')
  lastStart = performance.now()
  timeout = window.setTimeout(
    () => fail(tr('実行時間が 15 秒を超えたため停止しました。', 'Execution stopped after 15 seconds.')),
    15000,
  )
  worker.postMessage({ type, ...payload })
}
function run(type = 'execute_request', initial = false) {
  if (!ready || busy || waiting || normal) return
  initialRun = initial
  const { code, id } = book.active.draft()
  const cursor = Array.from(code.slice(0, book.active.editor.state.selection.main.head)).length
  send(type, { code, id, cursor })
}
function interrupt() {
  comparing = false
  pause()
  messages = []
  renderRows(true)
  go(0)
  el('description').textContent = tr(
    'Ruby セルを実行すると通信が表示されます。',
    'Run a Ruby cell to see its messages.',
  )
  notice(tr('実行を停止し、カーネルを初期化しました。', 'Execution stopped. The kernel has been reset.'))
  boot()
}
el('run').onclick = () => (busy || waiting ? interrupt() : run())
el('reset').onclick = () => {
  modal(
    book.protocol + tr(' のカーネルを再起動', ' kernel restart'),
    tr(
      '<p>選択中の版の変数、出力、通信記録をリセットします。コードともう一方のカーネルは残ります。</p><button class="primary" id="confirm">再起動する</button>',
      '<p>This resets variables, output and traces for the selected version. Your code and the other kernel are preserved.</p><button class="primary" id="confirm">Restart</button>',
    ),
  )
  el('confirm').onclick = () => {
    dialog.close()
    if (!ready || waiting || busy) {
      interrupt()
      return
    }
    comparing = false
    restartAfter = true
    run('shutdown_request')
  }
}
el('input').onsubmit = (e) => {
  e.preventDefault()
  if (!waiting || busy) return
  const input = el('answer') as HTMLInputElement
  send('input_reply', { value: input.value })
  input.value = ''
}
const upgrade = new UpgradeLab({
  open: (key) => navigate('#upgrade/' + key),
  modal,
  show: (trace, connections, row = 0) => {
    if (!normal) return
    pause()
    messages = trace
    index = row
    renderRows(true)
    topology = connections ?? originalTopology
    omqView.connect(topology)
    go(row)
    if (!trace.length) el('description').textContent = tr('比較実験を実行中…', 'Running experiment…')
  },
  source: async (pre, path, method) => {
    const load = sources[path.includes('/') ? '../vendor/' + path : './' + path]
    const line = (await load())
      .split('\n')
      .findIndex((s) => s.trim().includes('def ' + method + '(') || s.trim() === 'def ' + method)
    if (line >= 0) await fillSource(pre, path, line + 1)
    else pre.textContent = tr('ソースを取得できませんでした。', 'Could not load the source.')
  },
})
function navigate(hash: string) {
  window.history.pushState(null, '', location.pathname + location.search + hash)
  route()
}
function route() {
  const [page, key = 'info', view = ''] = location.hash.split('/')
  if (page === '#upgrade') {
    if (!ready || busy || waiting) return
    const first = !normal
    normal ??= { messages, index, view: activeView }
    if (first || upgrade.key !== key) upgrade.open(key)
    switchView('#' + view)
  } else {
    if (normal) {
      upgrade.close()
      ;({ messages, index } = normal)
      normal = undefined
      topology = originalTopology
      renderRows(true)
      omqView.connect(topology)
    }
    switchView()
  }
  document.querySelector<HTMLElement>('.cell')!.hidden = !!normal
  el('lesson').hidden = el('road').hidden = !normal
  translateHeader()
}
function translateHeader() {
  document.querySelector('.tagline')!.textContent = normal
    ? tr('Jupyter Protocol　5.5 移行ラボ', 'Jupyter Protocol 5.5 · Migration Lab')
    : 'Jupyter Protocol Explorer'
  el('guide').title = el('guide').querySelector('span')!.textContent = normal
    ? tr('移行手順', 'Migration guide')
    : tr('使い方', 'Guide')
  el('guide').onclick = () => (normal ? upgrade.guide() : modal(...help.guide))
  el('upgradeBtn').replaceChildren(
    icon(normal ? 'left' : 'flask'),
    normal ? 'Notebook' : tr('5.5 移行ラボ', '5.5 Lab'),
  )
  el('upgradeBtn').setAttribute('aria-pressed', String(!!normal))
}
el('upgradeBtn').onclick = () => navigate(normal ? views[normal.view].hash : '#upgrade')
function changeLanguage(next: Language) {
  if (next === language) return
  const cursor = position()
  const selectedFilter = filter.value
  pause()
  localStorage.setItem('iruby.language', next)
  applyLanguage(next)
  translateHeader()
  theme(document.documentElement.classList.contains('dark'))
  setIcon('copy', 'copy', tr('コピー', 'Copy'))
  const expanded = el('diagram').classList.contains('expanded')
  setIcon(
    'expand',
    expanded ? 'shrink' : 'expand',
    expanded ? tr('元のサイズに戻す', 'Restore size') : tr('通信フローを拡大', 'Expand diagram'),
  )
  examples.options[0].text = tr('サンプル', 'Examples')
  samples.forEach(([name], i) => (examples.options[i + 1].text = name))
  el('sampleTitle').textContent = tr('サンプル', 'Examples')
  book.translate()
  state(
    waiting ? (suspended ? tr('一時停止', 'Paused') : tr('入力待ち', 'Input')) : tr('待機中', 'Idle'),
    waiting ? 'loading' : 'ok',
  )
  notice(currentNotice)
  upgrade.translate(!!normal)
  omqView.translate()
  renderRows(true)
  if (topology) omqView.connect(topology)
  switchView(views[activeView].hash)
  if (selectedFilter) {
    filter.value = selectedFilter
    renderRows()
  }
  jump(cursor)
}
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-lang]')) {
  button.onclick = () => changeLanguage(button.dataset.lang as Language)
}
renderRows(true)
switchView()
boot(true)
