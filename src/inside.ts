import { tr, localized } from './i18n'
import type { Call, Component, Message } from './protocol'
import './inside.css'

const parts: Record<Component, [string, string, string]> = localized(() => ({
  Session: [
    'session',
    tr('メッセージ送受信', 'Messaging'),
    tr(
      'チャネルごとにソケットを選び、要求と応答を対応付けます。図ではフレーム変換を担う SessionSerialize と、OMQ に接続する OmqAdapter もここに含めます。',
      'Selects the socket for each channel and links replies to requests. This node includes SessionSerialize for framing and OmqAdapter for OMQ.',
    ),
  ],
  Kernel: [
    'kernel',
    tr('実行の制御', 'Execution'),
    tr(
      '要求の種類を見て処理を振り分け、実行番号と busy / idle を管理します。コードの評価を Backend に依頼し、成功や例外を Session に渡します。',
      'Dispatches requests, tracks execution counts and publishes busy and idle. It asks Backend to evaluate code and passes results or exceptions to Session.',
    ),
  ],
  EventManager: [
    'event',
    tr('イベント通知', 'Events'),
    tr(
      'コードの実行前後に pre_execute、pre_run_cell、post_execute、post_run_cell の各イベントを発行し、登録されたコールバックを呼び出します。',
      'Fires pre_execute, pre_run_cell, post_execute and post_run_cell around execution and invokes registered callbacks.',
    ),
  ],
  OStream: [
    'ostream',
    tr('標準出力・エラー', 'Output'),
    tr(
      'Ruby の $stdout と $stderr の書き込み先です。puts や warn の文字列を stream メッセージとして Session に渡します。最後の式の戻り値とは別に出力されます。',
      'Receives Ruby $stdout and $stderr. It publishes puts and warn as streams, separately from the return value.',
    ),
  ],
  Backend: [
    'backend',
    tr('Ruby の評価', 'Evaluation'),
    tr(
      'PlainBackend が変数を保持したままセルの Ruby コードを評価します。履歴を管理する History もここに含めます。Wasm 版では評価に Binding#eval を使用します。',
      'PlainBackend evaluates cells in a shared Binding. This node also includes History, which records inputs and results.',
    ),
  ],
  Display: [
    'display',
    tr('表示形式の変換', 'Formatting'),
    tr(
      '評価結果を text/plain などの MIME データに変換します。図では IRuby.display や clear_output の入口となる Utils もここに含めます。',
      'Formats values into MIME data such as text/plain. Includes the IRuby.display and clear_output entry points.',
    ),
  ],
  Comm: [
    'comm',
    tr('双方向通信', 'Comms'),
    tr(
      '識別子付きの通信を開き、フロントエンドへデータを送り、使い終わったら閉じます。',
      'Opens a channel with an ID, sends data to the frontend and closes the channel when done.',
    ),
  ],
}))
type Step = { message: Message; row: number; call?: Call }
const el = (id: string) => document.getElementById(id)!
const map = el('map')
const edges = el('edges')
const nodes = el('components')
const svgNS = 'http://www.w3.org/2000/svg'

const actions: Record<string, string> = localized(() => ({
  dispatch: tr('要求の振り分け', 'Dispatch'),
  recv: tr('受信', 'Receive'),
  unserialize: tr('フレームの復元', 'Unpack frames'),
  send_status: tr('状態の通知', 'Publish status'),
  execute_request: tr('セルの実行', 'Run cell'),
  trigger: tr('イベント発行', 'Emit event'),
  eval: tr('コードの評価', 'Evaluate'),
  puts: tr('出力の整形', 'Format output'),
  write: tr('書き込み', 'Write'),
  printf: tr('書式変換', 'Format'),
  session_send: tr('出力の配信', 'Publish stream'),
  display: tr('表示データ作成', 'Prepare display'),
  error_content: tr('例外の処理', 'Handle error'),
  send: tr('送信', 'Send'),
  serialize_frames: tr('フレームの作成', 'Build frames'),
  request_input: tr('入力の要求', 'Request input'),
  recv_input: tr('入力の受信', 'Read input'),
  clear_output: tr('出力の消去', 'Clear output'),
  stop_running: tr('実行停止', 'Stop execution'),
}))

function explain(step: Step) {
  const { call, message: m } = step
  if (!call)
    return m.channel === 'hb'
      ? tr(
          'OmqAdapter のループ内で OMQ が同じバイト列を返します。',
          'OMQ echoes the bytes inside the OmqAdapter loop.',
        )
      : tr('この区間に記録された内部メソッドはありません。', 'No internal calls recorded for this interval.')
  const method = call.name.split('#')[1]
  const c = m.content
  const descriptions: Record<string, string> = {
    dispatch: tr(
      'Session から要求を受け取り、種類に応じた処理へ振り分けます。',
      'Reads a request from Session and selects its handler.',
    ),
    recv: call.name.includes('OmqAdapter')
      ? tr('OMQ のソケットからフレーム列を取り出します。', 'Reads a multipart message from an OMQ socket.')
      : tr('Shell のソケットから次の要求を読み取ります。', 'Reads the next request from Shell.'),
    unserialize: tr(
      '直前に受信したフレーム列からヘッダーと本文を復元します。',
      'Decodes the headers and content from the received frames.',
    ),
    send_status: tr(
      `カーネルの状態を ${c.execution_state} として通知します。`,
      `Publishes the kernel state as ${c.execution_state}.`,
    ),
    execute_request: tr(
      `実行番号を ${c.execution_count} に進め、評価するコードを通知します。`,
      `Advances the count to ${c.execution_count} and publishes the code.`,
    ),
    kernel_info_request: tr(
      '実装名、バージョン、言語情報を応答にまとめます。',
      'Assembles the implementation, version and language details.',
    ),
    is_complete_request: tr(
      'コードの完結判定に unknown を返します。',
      'Reports code completeness as unknown.',
    ),
    'trigger(pre_execute)': tr(
      'コードの評価に先立ち、実行前のイベントを通知します。',
      'Fires an event before evaluating code.',
    ),
    'trigger(pre_run_cell)': tr(
      '実行するセルのコードと履歴設定をコールバックに渡します。',
      'Passes the cell source and history settings to callbacks.',
    ),
    'trigger(post_execute)': tr(
      'コードの実行後に登録されたコールバックを呼び出します。',
      'Invokes callbacks after executing the code.',
    ),
    'trigger(post_run_cell)': tr(
      'セルの評価結果を実行後のコールバックに渡します。',
      'Passes the result to post-run callbacks.',
    ),
    eval: call.name.includes('History')
      ? tr('入力と評価結果を履歴に残す準備をします。', 'Prepares to record the input and result in history.')
      : tr(
          '保持している Binding でセルの Ruby コードを評価します。',
          'Evaluates the cell in the existing Binding.',
        ),
    puts: tr(
      'puts の引数に改行を加え、出力用の文字列を組み立てます。',
      'Builds a string from the arguments to puts and appends line breaks.',
    ),
    printf: tr(
      '指定された書式で出力用の文字列を組み立てます。',
      'Formats the output with the supplied format string.',
    ),
    write: tr(`${c.name} に書き込まれた内容を文字列にまとめます。`, `Collects text written to ${c.name}.`),
    session_send: tr(
      `${c.name} への出力を stream として Session に渡します。`,
      `Passes ${c.name} output to Session as a stream.`,
    ),
    display: call.name.includes('Utils')
      ? tr(
          'IRuby.display で指定した値を表示する処理を開始します。',
          'Starts rendering the value passed to IRuby.display.',
        )
      : tr(
          `値を ${Object.keys(c.data ?? {}).join('、') || 'MIME データ'} に変換します。`,
          `Converts the value to ${Object.keys(c.data ?? {}).join(', ') || 'MIME data'}.`,
        ),
    clear_output: tr(
      'フロントエンドに出力欄の消去を要求します。',
      'Asks the frontend to clear the output area.',
    ),
    error_content: tr(
      `発生した ${c.ename} の内容とスタックトレースを取り出します。`,
      `Extracts details and a traceback for ${c.ename}.`,
    ),
    request_input: tr(
      '入力要求を送り、値が届くまでコードの評価を中断します。',
      'Sends a prompt and suspends evaluation until input arrives.',
    ),
    recv_input: tr(
      'Stdin の応答から入力された値を取り出します。',
      'Extracts the value from the Stdin reply.',
    ),
    recv_control: tr(
      'Control のソケットから要求を受け取ります。',
      'Reads a request from the Control socket.',
    ),
    comm_info_request: tr(
      '登録中の Comm を検索し、ID ごとに target_name を返します。',
      'Looks up open comms and returns target_name for each ID.',
    ),
    complete_request: tr(
      '補完する範囲を決め、Backend に候補を問い合わせます。',
      'Selects the completion range and asks Backend for matches.',
    ),
    complete: tr(
      '実験用の Binding から変数名の候補を集めます。',
      'Collects local variable names from the test Binding.',
    ),
    control_info: tr(
      'Shell と共通の情報を Control の要求元へ返します。',
      'Returns the same kernel information on Control as on Shell.',
    ),
    info_content: tr(
      'カーネルのバージョンと、提供できる追加機能をまとめます。',
      'Collects the kernel version and supported features.',
    ),
    welcome: tr(
      'XPUB の購読通知を読み、親を持たない確認メッセージを作ります。',
      'Reads the XPUB subscription and prepares a parentless welcome.',
    ),
    interrupt_request: tr(
      '中断点で待つ Fiber に Interrupt を送ります。',
      'Raises Interrupt in the suspended Fiber.',
    ),
    around_control: tr(
      'Control の要求に対応する busy と idle を管理します。',
      'Manages busy and idle around a Control request.',
    ),
    control_state: tr(
      'Control の親 ID を使って状態を通知します。',
      'Publishes state with the Control parent ID.',
    ),
    display_progress: tr(
      '初回表示と更新を display_id で結びます。',
      'Links a display to its updates by display_id.',
    ),
    stop_running: tr('カーネルの実行フラグを下ろします。', 'Clears the kernel running flag.'),
    send_control: tr(
      'Control の要求元に親 ID を付けて返信します。',
      'Replies to the Control sender with the correct parent ID.',
    ),
    send:
      call.component === 'Comm'
        ? tr(
            '開いた通信の識別子とデータを Session に渡します。',
            'Passes the open comm ID and data to Session.',
          )
        : call.name.includes('OmqAdapter')
          ? tr('フレーム列を OMQ のソケットに書き込みます。', 'Writes the frames to the OMQ socket.')
          : tr(`${m.type} の宛先とヘッダーを準備します。`, `Prepares routing and headers for ${m.type}.`),
    serialize_frames: tr(
      '識別子、区切り、署名、4 つの JSON をフレーム列にまとめます。',
      'Packs the ID, delimiter, signature and four JSON objects into frames.',
    ),
    open: tr(
      '通信の識別子と対象名をフロントエンドに通知します。',
      'Tells the frontend the comm ID and target.',
    ),
    close: tr('通信の終了を伝え、登録した識別子を削除します。', 'Closes the comm and removes its ID.'),
    echo: tr('Heartbeat 用のソケットで生存確認の要求を待ちます。', 'Waits for a heartbeat request.'),
    heartbeat_loop: tr('受信したバイト列をそのまま送り返します。', 'Echoes the bytes received.'),
  }
  return descriptions[method] ?? m.hint
}

// Jump to the method that best explains a log row, retaining every call
// in the scrubbable timeline, including repeated writes and callbacks.
const focus: Record<string, string> = {
  comm_open: 'Comm#open',
  comm_msg: 'Comm#send',
  comm_close: 'Comm#close',
  clear_output: 'Display#clear_output',
  execute_request: 'Session#recv',
  status: 'Kernel#send_status',
  execute_input: 'Kernel#execute_request',
  execute_result: 'Display#display',
  display_data: 'Display#display',
  stream: 'OStream#',
  error: 'Kernel#error_content',
  execute_reply: 'Session#send',
  input_request: 'Session#request_input',
  input_reply: 'Session#recv_input',
  shutdown_reply: 'Session#send_control',
}

export class KernelView {
  steps: Step[] = []
  cursor = 0
  private links = new Map<string, [Component, Component]>()
  private positions = new Map<Component, HTMLButtonElement>()

  constructor(
    private jump: (i: number) => void,
    private show: (title: string, body: string) => void,
  ) {
    new ResizeObserver(() => this.draw()).observe(map)
  }

  load(messages: Message[]) {
    this.steps = []
    this.links.clear()
    messages.forEach((message, row) => {
      const calls = message.calls.filter((c) => c.component)
      if (!calls.length) this.steps.push({ message, row })
      for (const call of calls) {
        this.steps.push({ message, row, call })
        if (call.caller) this.links.set(call.caller + '-' + call.component, [call.caller, call.component!])
      }
    })
    this.cursor = 0
    nodes.replaceChildren()
    this.positions.clear()
    for (const key of Object.keys(parts) as Component[]) {
      const hits = this.steps.filter((step) => step.call?.component === key).length
      if (key === 'Comm' && !hits) continue
      const [art, role] = parts[key]
      const node = document.createElement('button')
      node.dataset.part = key
      node.innerHTML = `<img src="./${art}.svg" alt=""><span><b>${key}</b><small>${role}</small></span><sup>${hits}</sup>`
      node.title = tr(`${key} の役割と呼び出し履歴`, `${key} role and call history`)
      node.onclick = () => this.inspect(key)
      this.positions.set(key, node)
      nodes.append(node)
    }
    nodes.classList.toggle('hasComm', this.positions.has('Comm'))
  }

  focusRow(row: number) {
    const start = this.steps.findIndex((s) => s.row === row)
    if (start < 0) return 0
    const target = focus[this.steps[start].message.type]
    const match = this.steps.findIndex(
      (s) =>
        s.row === row &&
        s.call &&
        (target ? s.call.name.includes(target) : !s.call.name.endsWith('#unserialize')),
    )
    return match < 0 ? start : match
  }

  private inspect(key: Component) {
    this.show(
      key + ' · ' + parts[key][1],
      '<p>' +
        parts[key][2] +
        tr(
          '</p><h3>今回の呼び出し</h3><div id="hits"></div>',
          '</p><h3>Calls in this run</h3><div id="hits"></div>',
        ),
    )
    const list = el('hits')
    this.steps.forEach(({ message, call, row }, i) => {
      if (call?.component !== key) return
      const item = document.createElement('button')
      item.setAttribute('aria-current', String(this.cursor === i))
      const tag = document.createElement('span')
      tag.className = 'badge ' + message.channel
      tag.textContent = `${row + 1}  ${message.type}`
      const name = document.createElement('code')
      name.textContent = call.name.split('::').at(-1)!
      item.append(tag, name)
      item.onclick = () => {
        document.querySelector('dialog')!.close()
        this.jump(i)
      }
      list.append(item)
    })
    if (!list.childElementCount)
      list.textContent = tr('この実行では呼び出しが記録されていません。', 'No calls recorded in this run.')
  }

  render(cursor: number, animated: boolean) {
    this.cursor = cursor
    const step = this.steps[cursor]
    const call = step?.call
    for (const [key, node] of this.positions) {
      node.classList.toggle('origin', key === call?.caller)
      const active = key === call?.component
      node.setAttribute('aria-current', String(active))
      const method = call?.name.split('#')[1].split('(')[0]
      const action = call?.name.includes('History#') ? tr('履歴の管理', 'History') : method && actions[method]
      node.querySelector('small')!.textContent = active && action ? action : parts[key][1]
      node.classList.remove('act')
      if (animated && active) {
        void node.offsetWidth
        node.classList.add('act')
      }
    }
    el('packetLabel').className = 'badge ' + (step?.message.channel ?? '')
    el('packetLabel').textContent = step ? `${step.row + 1}  ${step.message.type}` : ''
    el('methodName').textContent =
      call?.name.replace('IRuby::', '').replace('SessionAdapter::', '').replace('Display#', 'Display.') ?? ''
    el('methodHint').textContent = step
      ? explain(step)
      : tr('セルを実行すると内部の処理をたどれます。', 'Run a cell to explore kernel calls.')
    el('openMethod').hidden = !call
    this.draw(animated)
  }

  private draw(animated = false) {
    if (!map.offsetWidth) return
    edges.replaceChildren()
    const step = this.steps[this.cursor]
    const bounds = map.getBoundingClientRect()
    for (const [from, to] of this.links.values()) {
      const src = this.positions.get(from)!.getBoundingClientRect()
      const dest = this.positions.get(to)!.getBoundingClientRect()
      const x = src.x + src.width / 2 - bounds.x,
        y = src.y + src.height / 2 - bounds.y
      const dx = dest.x + dest.width / 2 - bounds.x - x,
        dy = dest.y + dest.height / 2 - bounds.y - y
      if (!dx && !dy) continue
      const active = step?.call?.component === to && step.call.caller === from
      const length = Math.hypot(dx, dy)
      const intersect = (r: DOMRect) =>
        Math.min(r.width / 2 / Math.abs(dx), r.height / 2 / Math.abs(dy)) * length
      const start = intersect(src),
        end = length - intersect(dest)
      const group = document.createElementNS(svgNS, 'g')
      const line = document.createElementNS(svgNS, 'path')
      // Route long connections through the gap between the two rows.
      const across = Math.abs(dx) > bounds.width * 0.41
      let d: string
      if (across) {
        const dir = y < bounds.height / 2 ? 1 : -1
        const fromY = y + (dir * src.height) / 2
        const toY = y + dy + ((y + dy < bounds.height / 2 ? 1 : -1) * dest.height) / 2
        const mid = bounds.height / 2
        const sign = Math.sign(dx)
        const r = Math.min(10, Math.abs(toY - mid) / 2)
        const out = Math.sign(toY - mid)
        d = `M${x} ${fromY} V${mid - dir * r} Q${x} ${mid} ${x + sign * r} ${mid} H${x + dx - sign * r} Q${x + dx} ${mid} ${x + dx} ${mid + out * r} V${toY}`
      } else {
        group.setAttribute(
          'transform',
          `translate(${x},${y}) rotate(${(Math.atan2(dy, dx) * 180) / Math.PI})`,
        )
        d = `M${start} 0H${end}`
      }
      line.setAttribute('d', d)
      group.append(line)
      if (active) {
        group.classList.add('hot')
        const head = document.createElementNS(svgNS, 'path')
        head.setAttribute('d', 'M-9 -5L-2 0L-9 5')
        head.style.offsetPath = `path("${d}")`
        head.style.offsetDistance = '100%'
        head.style.offsetAnchor = '0px 0px'
        group.append(head)
        if (animated) {
          const dot = document.createElementNS(svgNS, 'circle')
          dot.setAttribute('r', '4')
          dot.style.offsetPath = `path("${d}")`
          dot.style.offsetAnchor = '0px 0px'
          group.append(dot)
        }
        edges.append(group)
      } else edges.prepend(group)
    }
  }
}
