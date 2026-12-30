import { tr, localized } from './i18n'
import { createElement, Mail, Send, Route, ListPlus, Inbox, ChevronRight } from 'lucide'
import { channels, type Channel, type Delivery, type Topology, type Message, type Call } from './protocol'
import './omq.css'

const el = (id: string) => document.getElementById(id)!
const phases = localized(
  () =>
    [
      [tr('送信', 'Send'), 'OMQ::WasmEngine#enqueue_send', Send],
      [tr('ルーティング', 'Route'), 'OMQ::WasmEngine#route', Route],
      [tr('キューに追加', 'Enqueue'), 'OMQ::WasmEngine#enqueue', ListPlus],
      [tr('受信', 'Receive'), 'OMQ::WasmEngine#dequeue_recv', Inbox],
    ] as const,
)

type Step = { row: number; message: Message; phase: number; call?: Call }
type Side = 'client' | 'server'
type Show = (title: string, html: string) => void
const sides: Side[] = ['client', 'server']
const channelList = Object.keys(channels) as Channel[]
const symbol = (icon: Parameters<typeof createElement>[0]) =>
  createElement(icon, { width: 15, height: 15, 'aria-hidden': 'true' })

const socketRoles: Record<string, string> = localized(() => ({
  ROUTER: tr(
    '送信元の ID を受信時に付け、返信時は先頭の ID で宛先を選びます。',
    'Prepends the sender ID on receipt and uses the leading ID to route replies.',
  ),
  DEALER: tr(
    '接続時に ID を登録します。送受信するフレーム列にこの ID を含める必要はありません。',
    'Registers its ID on connect. Application frames need no explicit ID.',
  ),
  XPUB: tr(
    '購読の通知を受け取れる配信用ソケットです。初回購読の確認に使います。',
    'Publishes messages and receives subscription events to confirm initial subscriptions.',
  ),
  PUB: tr(
    'トピックを先頭にしたメッセージを購読側へ配信します。送信専用です。',
    'Publishes messages prefixed with a topic. Send only.',
  ),
  SUB: tr(
    'トピックの先頭が購読条件に一致したメッセージだけを受信します。',
    'Receives only topics matching a subscribed prefix.',
  ),
  REQ: tr(
    '生存確認のバイト列を送り、REP からの応答を受け取ります。',
    'Sends a heartbeat probe and reads the reply from REP.',
  ),
  REP: tr(
    'REQ から届いたバイト列を読み、同じ内容を送り返します。',
    'Reads a probe from REQ and echoes the bytes.',
  ),
}))

function frameStrip(message: Message, sender: boolean) {
  const d = message.delivery
  const socket = sender ? d.sender : d.receiver
  const strip = document.createElement('div')
  strip.className = 'frameStrip'
  const head = document.createElement('strong')
  head.textContent = socket + ' · ' + (sender ? d.sent : d.received) + tr(' フレーム', ' frames')
  strip.append(head)
  const names =
    d.rule === 'direct'
      ? ['bytes']
      : ['<IDS|MSG>', tr('署名', 'signature'), 'header', 'parent_header', 'metadata', 'content']
  if (socket === 'ROUTER') names.unshift('ID')
  if (d.rule === 'subscribe') names.unshift('topic')
  const parts = message.frames.slice(message.frames.length - names.length)
  names.forEach((name, i) => {
    const tag = document.createElement('span')
    tag.textContent = name === 'ID' || name === 'topic' || name === 'bytes' ? name + ' · ' + parts[i] : name
    tag.title = parts[i] || tr('空の署名', 'Empty signature')
    strip.append(tag)
  })
  return strip
}

function routing(d: Delivery) {
  switch (d.rule) {
    case 'prepend':
      return tr(
        `ROUTER が送信元 ID「${d.identity}」を先頭に追加します。`,
        `ROUTER prepends the sender ID “${d.identity}”.`,
      )
    case 'strip':
      return tr(
        `宛先 ID「${d.identity}」が一致し、ID を外して DEALER に渡します。`,
        `The ID “${d.identity}” matches. Strip it and deliver to DEALER.`,
      )
    case 'subscribe':
      return tr(
        `「${d.topic}」が SUB の購読条件（${d.prefixes?.includes('') ? 'すべて' : d.prefixes?.join('、')}）に一致しました。`,
        `“${d.topic}” matches the SUB filter (${d.prefixes?.includes('') ? 'all' : d.prefixes?.join(', ')}).`,
      )
    case 'direct':
      return d.receiver === 'XPUB'
        ? tr(
            '購読開始を表す 0x01 と購読条件を XPUB に渡します。',
            'Forward the subscribe byte 0x01 and prefix to XPUB.',
          )
        : tr('Heartbeat のバイト列を変換せずに渡します。', 'Pass the heartbeat bytes unchanged.')
  }
}

function describe({ message: { delivery: d }, phase }: Step) {
  return [
    tr(
      `${d.sender} が ${d.sent} フレームをまとめて inproc パイプに渡します。`,
      `${d.sender} sends ${d.sent} frames together through the inproc pipe.`,
    ),
    tr(`${routing(d)} ${d.sent} → ${d.received} フレーム`, `${routing(d)} ${d.sent} → ${d.received} frames`),
    tr(
      `${d.receiver} の受信キューに ${d.received} フレームを 1 通として追加。待ち件数 ${d.before} → ${d.queued}`,
      `Queue ${d.received} frames as one message on ${d.receiver}. Depth ${d.before} → ${d.queued}`,
    ),
    tr(
      `${d.receiver} が受信キューの先頭を取り出します。待ち件数 ${d.queued} → ${d.remaining}`,
      `${d.receiver} takes the first message. Depth ${d.queued} → ${d.remaining}`,
    ),
  ][phase]
}

export class OmqView {
  cursor = 0
  steps: Step[] = []
  private topology?: Topology
  private rows = new Map<Channel, HTMLElement>()
  private messages: Message[] = []

  constructor(
    private jump: (pos: number) => void,
    private show: Show,
  ) {
    this.translate()
  }
  translate() {
    el('phases').replaceChildren()
    phases.forEach(([label, , icon], phase) => {
      const button = document.createElement('button')
      button.append(symbol(icon), label)
      button.onclick = () => this.jump(this.cursor - (this.cursor % phases.length) + phase)
      if (phase) el('phases').append(symbol(ChevronRight))
      el('phases').append(button)
    })
  }

  connect(topology: Topology) {
    this.topology = topology
    el('socketRows').replaceChildren()
    for (const key of channelList) {
      const row = document.createElement('div')
      row.className = 'pipeGrid socketRow ' + key
      row.dataset.channel = key
      const socket = (side: Side) => {
        const type = topology[key][side]
        const button = document.createElement('button')
        button.className = 'socket ' + side
        button.title = `${channels[key][0]} · ${side === 'client' ? 'Frontend' : 'IRuby Kernel'} · ${type}`
        button.setAttribute('aria-label', button.title)
        const label = document.createElement('strong')
        label.textContent = type
        button.append(label)
        if (type === 'PUB') {
          const note = document.createElement('small')
          note.textContent = tr('送信専用', 'Send only')
          button.append(note)
        } else {
          const queue = document.createElement('span')
          queue.className = 'inbox'
          queue.innerHTML = '<i></i><i></i><i></i><b>0</b>'
          queue.title = tr('受信キューの件数', 'Receive queue depth')
          button.append(queue)
        }
        button.onclick = () => this.inspect(key, side)
        return button
      }
      const link = document.createElement('button')
      link.className = 'wire'
      link.title = topology[key].endpoint + tr(' の配送履歴', ' delivery history')
      link.innerHTML = '<i></i><span>' + channels[key][0] + '</span><i></i>'
      link.onclick = () => this.inspect(key)
      const packet = symbol(Mail)
      packet.classList.add('envelope')
      link.append(packet)
      row.append(socket('client'), link, socket('server'))
      el('socketRows').append(row)
      this.rows.set(key, row)
    }
    this.render(this.cursor, false)
  }

  load(messages: Message[]) {
    this.messages = messages
    this.cursor = 0
    this.steps = messages.flatMap((message, row) =>
      phases.map(([, name], phase) => ({
        row,
        message,
        phase,
        call: message.calls.find((c) => c.name === name),
      })),
    )
  }

  focusRow(row: number) {
    return this.steps.length ? row * phases.length + 1 : 0
  }

  pause() {
    el('pipes').classList.remove('running')
  }

  render(pos: number, playing: boolean) {
    this.cursor = pos
    const step = this.steps[pos],
      m = step?.message
    const d = m?.delivery,
      phase = step?.phase
    this.pause()
    for (const [key, row] of this.rows) {
      const active = m?.channel === key
      row.classList.toggle('live', active)
      row.dataset.direction = active ? (m.inbound ? 'right' : 'left') : key === 'iopub' ? 'left' : 'both'
      row.dataset.phase = active ? String(phase) : ''
      for (const side of sides) {
        const socket = row.querySelector<HTMLElement>('.' + side)!
        const dest = active && (m.inbound ? side === 'server' : side === 'client')
        socket.classList.toggle('current', active && (dest ? phase >= 2 : phase === 0))
        const queue = socket.querySelector<HTMLElement>('.inbox')
        if (!queue) continue
        // Each notebook delivery completes before another one is sent.
        const depth = dest ? (phase === 3 ? d.remaining : phase === 2 ? d.queued : d.before) : 0
        socket.setAttribute(
          'aria-label',
          socket.title + tr(' 受信待ち ', ' · queue depth ') + depth + tr(' 件', ''),
        )
        queue.querySelector('b')!.textContent = String(depth)
        queue.querySelectorAll('i').forEach((slot, i) => slot.classList.toggle('full', i < depth))
      }
    }
    if (playing) {
      void el('pipes').offsetWidth
      el('pipes').classList.add('running')
    }
    el('phases')
      .querySelectorAll('button')
      .forEach((button, i) => {
        button.disabled = !step
        button.setAttribute('aria-pressed', String(phase === i))
      })
    el('omqSource').hidden = !step?.call
    el('omqMessage').className = 'badge ' + (m?.channel ?? '')
    el('omqMessage').textContent = step ? `${step.row + 1}  ${m.type}` : ''
    el('omqHint').textContent = step
      ? describe(step)
      : tr('セルを実行するとソケットの動きが表示されます。', 'Run a cell to see the sockets in action.')
  }

  private inspect(key: Channel, side?: Side) {
    const { client, server, endpoint } = this.topology![key]
    const [name, , , info] = channels[key]
    const socket = side === 'client' ? client : server
    const title = side ? `${name} · ${socket}` : `${name} · ${client} / ${server}`
    const role = side
      ? side === 'client'
        ? tr('Frontend が connect', 'Frontend connects')
        : tr('IRuby Kernel が bind', 'IRuby Kernel binds')
      : tr(`${client} が connect、${server} が bind`, `${client} connects, ${server} binds`)
    this.show(
      title,
      tr(
        `<p>${info}${side ? socketRoles[socket] : ''}</p><p>${role}<br><code id="endpoint"></code></p>
      <div id="routeInfo"></div><h3>今回の配送履歴</h3><div id="socketHits"></div>`,
        `<p>${info} ${side ? socketRoles[socket] : ''}</p><p>${role}<br><code id="endpoint"></code></p><div id="routeInfo"></div><h3>Deliveries in this run</h3><div id="socketHits"></div>`,
      ),
    )
    el('endpoint').textContent = endpoint
    const m = this.steps[this.cursor]?.message
    const hits = el('socketHits')
    if (m?.channel === key) {
      const d = m.delivery
      const info = document.createElement('p')
      info.textContent = routing(d)
      const counts = document.createElement('p')
      counts.textContent = tr(
        `${d.receiver} 受信キュー　${d.before} → ${d.queued} → ${d.remaining} 件`,
        `${d.receiver} receive queue　${d.before} → ${d.queued} → ${d.remaining}`,
      )
      el('routeInfo').append(info, frameStrip(m, true), frameStrip(m, false), counts)
    }
    this.messages.forEach((message, row) => {
      if (message.channel !== key) return
      const item = document.createElement('button')
      const { sender, receiver } = message.delivery
      const phase = !side ? 1 : socket === sender ? 0 : 2
      const tag = document.createElement('span')
      tag.className = 'badge ' + key
      tag.textContent = `${row + 1}  ${message.type}`
      const summary = document.createElement('code')
      summary.textContent = side
        ? phase === 0
          ? tr('送信 → ', 'Send → ') + receiver
          : tr('受信 ← ', 'Receive ← ') + sender
        : sender + ' → ' + receiver
      item.append(tag, summary)
      item.setAttribute('aria-current', String(m === message))
      item.onclick = () => {
        document.querySelector('dialog')!.close()
        this.jump(row * phases.length + phase)
      }
      hits.append(item)
    })
    if (!hits.childElementCount)
      hits.textContent = tr('この実行での通信はありません。', 'No messages in this run.')
  }
}

export type LabAction =
  { op: 'state' | 'reset' | 'receive' } | { op: 'subscribe'; prefix: string } | { op: 'send'; topic: string }
type LabResult = {
  topics: string[]
  prefix: string
  received?: string
  delivery?: Pick<Delivery, 'topic' | 'accepted'>
}
export class QueueLab {
  constructor(
    private send: (action: LabAction) => void,
    private show: Show,
  ) {}
  open() {
    this.show(
      tr('キュー実験 · PUB → SUB', 'Queue lab · PUB → SUB'),
      tr(
        `
      <p>独立した OMQ ソケットで試します。購読する先頭文字列を選び、トピックを何通か送ってください。</p>
      <div id="experiment">
        <label>SUB の購読条件<select id="prefix"><option value="">すべて</option><option>stream</option><option>stream.stdout</option><option>status</option></select></label>
        <h3>PUB から送信</h3>
        <div id="publish"></div>
        <h3>SUB の受信キュー <span id="depth"></span></h3>
        <ol id="fifo"></ol>
        <div id="labNote" role="status"></div>
        <div class="labActions"><button class="primary" id="receiveFirst">先頭を受信</button><button class="quiet" id="resetLab">リセット</button></div>
      </div>`,
        `<p>Try a separate pair of OMQ sockets. Pick a subscription prefix, then send several topics.</p><div id="experiment"><label>SUB prefix<select id="prefix"><option value="">All</option><option>stream</option><option>stream.stdout</option><option>status</option></select></label><h3>Publish a topic</h3><div id="publish"></div><h3>SUB receive queue <span id="depth"></span></h3><ol id="fifo"></ol><div id="labNote" role="status"></div><div class="labActions"><button class="primary" id="receiveFirst">Receive first</button><button class="quiet" id="resetLab">Reset</button></div></div>`,
      ),
    )
    const select = el('prefix') as HTMLSelectElement
    select.onchange = () => this.send({ op: 'subscribe', prefix: select.value })
    for (const topic of ['status', 'stream.stdout', 'stream.stderr', 'execute_result']) {
      const tag = document.createElement('button')
      tag.textContent = topic
      tag.onclick = () => this.send({ op: 'send', topic })
      el('publish').append(tag)
    }
    el('receiveFirst').onclick = () => this.send({ op: 'receive' })
    el('resetLab').onclick = () => this.send({ op: 'reset' })
    this.send({ op: 'state' })
  }
  update(result: LabResult, error?: string) {
    if (!el('experiment')) return
    const note = el('labNote')
    if (error) {
      note.textContent = error
      return
    }
    const { topics, prefix, delivery, received } = result
    const select = el('prefix') as HTMLSelectElement
    select.value = prefix
    el('depth').textContent = topics.length + ' / 8'
    const fifo = el('fifo')
    fifo.replaceChildren()
    for (const topic of topics) {
      const item = document.createElement('li')
      item.textContent = topic
      fifo.append(item)
    }
    if (!topics.length) fifo.textContent = tr('キューは空です', 'Queue empty')
    el('publish')
      .querySelectorAll('button')
      .forEach((b) => (b.disabled = topics.length >= 8))
    ;(el('receiveFirst') as HTMLButtonElement).disabled = !topics.length
    note.textContent = delivery
      ? delivery.accepted
        ? tr(`${delivery.topic} を末尾に追加しました。`, `Added ${delivery.topic} to the end.`)
        : tr(
            `${delivery.topic} は「${prefix}」で始まらないため届きません。`,
            `Dropped ${delivery.topic}. It does not start with “${prefix}”.`,
          )
      : received
        ? tr(`${received} を取り出しました。`, `Received ${received}.`)
        : tr(
            '購読条件の変更は次の送信から反映されます。',
            'New subscription settings apply to the next message.',
          )
    if (topics.length >= 8)
      note.textContent += tr(
        ' 実験の上限です。先頭を受信してください。',
        ' Queue full. Receive the first message to continue.',
      )
  }
}
