import { tr, localized } from './i18n'
export const channels = localized(() => ({
  shell: [
    'Shell',
    'DEALER',
    'ROUTER',
    tr(
      'コードの実行やカーネル情報の要求を受け、要求元に応答します。',
      'Handles requests to execute code or fetch kernel information and replies to the sender.',
    ),
  ],
  iopub: [
    'IOPub',
    'SUB',
    'PUB',
    tr(
      '実行状態、標準出力、結果や例外を購読中のフロントエンドに一斉配信します。',
      'Broadcasts status, output, results and exceptions to subscribed frontends.',
    ),
  ],
  stdin: [
    'Stdin',
    'DEALER',
    'ROUTER',
    tr(
      'カーネルから入力を求め、フロントエンドが値を返します。',
      'The kernel requests input and the frontend sends back a value.',
    ),
  ],
  control: [
    'Control',
    'DEALER',
    'ROUTER',
    tr(
      'Shell とは別の経路で、カーネルの終了や再起動を要求します。',
      'Handles shutdown, restart and other control requests independently of Shell.',
    ),
  ],
  hb: [
    'Heartbeat',
    'REQ',
    'REP',
    tr(
      '任意のバイト列をそのまま返すことで応答を確認します。JSON ヘッダーはありません。',
      'Echoes raw bytes to check that the kernel is alive. No JSON header is used.',
    ),
  ],
}))
export type Channel = keyof typeof channels
export type Component = 'Session' | 'Kernel' | 'Backend' | 'EventManager' | 'OStream' | 'Display' | 'Comm'
export type Call = { name: string; path: string; line: number; component?: Component; caller?: Component }
export type Topology = Record<Channel, { client: string; server: string; endpoint: string }>
export type Delivery = {
  sender: string
  receiver: string
  endpoint: string
  rule: 'prepend' | 'strip' | 'subscribe' | 'direct'
  accepted: boolean
  identity?: string
  topic?: string
  prefixes?: string[]
  sent: number
  received: number
  before: number
  queued: number
  remaining: number
}
export type FrameSet = {
  delivery: Delivery
  channel: Channel
  inbound: boolean
  frames: string[]
  calls: Call[]
}
export type Message = ReturnType<typeof decode>
export function decode(event: FrameSet) {
  const { frames, channel, inbound } = event
  if (!Object.hasOwn(channels, channel) || !Array.isArray(event.calls)) throw Error('Unknown message')
  const hb = channel === 'hb'
  const subscription = channel === 'iopub' && inbound && frames.length === 1
  const raw = hb || subscription
  const [header, parent_header, metadata, content] = raw
    ? [{}, {}, {}, { bytes: frames[0] }]
    : frames.slice(3, 7).map((part) => JSON.parse(part))
  const type: string = subscription ? 'SUBSCRIBE' : hb ? (inbound ? 'ping' : 'echo') : header.msg_type
  const hints = (): Record<string, string> => ({
    SUBSCRIBE: tr(
      'SUB が空の購読条件を XPUB に通知します。',
      'SUB sends an empty subscription prefix to XPUB.',
    ),
    iopub_welcome: tr(
      'XPUB から親のない購読確認が届きます。',
      'XPUB confirms the subscription without a parent request.',
    ),
    comm_info_request: tr('開いている Comm の一覧を要求します。', 'Requests the list of open comms.'),
    comm_info_reply: tr(
      'Comm ID ごとに接続先の名前を返します。',
      'Returns the target name for each comm ID.',
    ),
    update_display_data: tr(
      '同じ display_id の出力を置き換えます。',
      'Replaces output with the same display_id.',
    ),
    complete_request: tr(
      'カーソル位置までのコードの補完を求めます。',
      'Requests completions up to the cursor.',
    ),
    complete_reply: tr('補完候補と置換する範囲を返します。', 'Returns matches and the range to replace.'),
    interrupt_request: tr(
      '実行中の処理に割り込みを要求します。',
      'Asks the kernel to interrupt a running cell.',
    ),
    interrupt_reply: tr('Control の要求に応答します。', 'Acknowledges the interrupt on Control.'),
    execute_request: tr(
      'フロントエンドがコードの実行を要求します。',
      'The frontend asks the kernel to run code.',
    ),
    status:
      content.execution_state === 'busy'
        ? tr('カーネルが処理の開始を通知します。', 'The kernel announces that it is busy.')
        : tr('カーネルが待機状態に戻ったことを通知します。', 'The kernel returns to idle.'),
    execute_input: tr('実行するコードと実行番号を配信します。', 'Publishes the code and execution count.'),
    stream:
      content.name === 'stderr'
        ? tr('OStream が標準エラー出力を配信します。', 'OStream publishes standard error.')
        : tr('OStream が標準出力を配信します。', 'OStream publishes standard output.'),
    execute_result: tr(
      '最後の式の値を MIME 形式に変換して配信します。',
      'Publishes the last expression as MIME data.',
    ),
    execute_reply: tr(
      '実行の成否と実行番号を要求元に返します。',
      'Returns execution status and count to the sender.',
    ),
    display_data: tr(
      'IRuby.display が指定したデータを配信します。',
      'Publishes data passed to IRuby.display.',
    ),
    clear_output: tr(
      '表示済みの出力を消去するように指示します。',
      'Asks the frontend to clear displayed output.',
    ),
    error: tr(
      '例外の種類とメッセージ、スタックトレースを配信します。',
      'Publishes the exception type, message and traceback.',
    ),
    input_request: tr('カーネルがユーザーに入力を求めます。', 'The kernel prompts for input.'),
    input_reply: tr(
      '入力した値をカーネルに返して実行を再開します。',
      'Sends the input back and resumes execution.',
    ),
    kernel_info_request: tr(
      'カーネルの実装や言語の情報を要求します。',
      'Requests kernel and language information.',
    ),
    kernel_info_reply: tr(
      'IRuby と Ruby のバージョンなどを返します。',
      'Returns IRuby and Ruby versions and kernel details.',
    ),
    shutdown_request: tr('Control 経由で再起動を要求します。', 'Requests a restart over Control.'),
    shutdown_reply: tr('カーネルが終了要求に応答します。', 'The kernel acknowledges shutdown.'),
    is_complete_request: tr('コードが完結しているか問い合わせます。', 'Checks whether the code is complete.'),
    is_complete_reply: tr(
      'このバージョンの IRuby は常に unknown を返します。',
      'This version of IRuby always returns unknown.',
    ),
    comm_open: tr(
      '対話用の通信を開き、識別子と対象名を配信します。',
      'Opens a comm and publishes its ID and target.',
    ),
    comm_msg: tr('開いた通信の識別子を付けてデータを配信します。', 'Publishes data with the open comm ID.'),
    comm_close: tr('指定した識別子の通信を閉じます。', 'Closes the comm with the specified ID.'),
    ping: tr('生存確認のためバイト列を送信します。', 'Sends a heartbeat probe.'),
    echo: tr('同じバイト列をそのまま返します。', 'Echoes the same bytes.'),
  })
  const summary =
    (subscription ? tr('0x01 · すべて', '0x01 · all') : undefined) ??
    content.protocol_version ??
    content.execution_state ??
    content.status ??
    content.name ??
    content.ename ??
    content.data?.['text/plain'] ??
    content.code ??
    content.prompt ??
    content.target_name ??
    content.comm_id ??
    content.value ??
    content.bytes ??
    (content.restart ? 'restart' : '—')
  return {
    ...event,
    type,
    content,
    get summary() {
      return subscription ? tr('0x01 · すべて', '0x01 · all') : String(summary)
    },
    get hint() {
      return hints()[type] || type
    },
    json: raw ? null : { content, header, parent_header, metadata },
  }
}

export const samples = localized(() => [
  [
    tr('配列と計算', 'Arrays and sums'),
    'numbers = [1, 2, 3, 4, 5]\nsquares = numbers.map { |n| n ** 2 }\n\nputs "Squares: #{squares}"\nsquares.sum',
  ],
  [
    tr('5.0 / 5.5 表示更新', '5.0 / 5.5 display update'),
    'IRuby.display_progress("25%")\nIRuby.display_progress("100%", update: true)',
  ],
  [
    tr('割り込みと再開', 'Interrupt and resume'),
    tr('puts "開始"\nIRuby.checkpoint\nputs "完了"\n42', 'puts "Start"\nIRuby.checkpoint\nputs "Done"\n42'),
  ],
  [tr('Comm を開く', 'Open a comm'), 'chart = IRuby::Comm.new("plot")\nchart.open\nnil'],
  [
    tr('標準出力と警告', 'Output and warnings'),
    tr(
      'puts "こんにちは、IRuby!"\nwarn "This is stderr"\n:done',
      'puts "Hello, IRuby!"\nwarn "This is stderr"\n:done',
    ),
  ],
  [
    tr('例外の発生', 'Raise an exception'),
    tr('puts "計算を開始"\n10 / 0', 'puts "Starting calculation"\n10 / 0'),
  ],
  [
    tr('標準入力', 'Standard input'),
    tr(
      'name = IRuby.input("名前を入力してください")\n"こんにちは、#{name}さん！"',
      'name = IRuby.input("Enter your name")\n"Hello, #{name}!"',
    ),
  ],
  [tr('データの表示', 'Display data'), 'IRuby.display({language: "Ruby", year: 1995})\n42'],
  [
    tr('実行履歴', 'Execution history'),
    tr('puts "前の入力: #{_i}"\nIRuby::Out.last(3)', 'puts "Previous input: #{_i}"\nIRuby::Out.last(3)'),
  ],
  [
    tr('Comm の送信', 'Send a comm'),
    'comm = IRuby::Comm.new("demo")\ncomm.open\ncomm.send(value: 42)\ncomm.close\nnil',
  ],
  [tr('カーネル情報', 'Kernel info'), '', 'kernel_info_request'],
  [tr('コードの完結判定', 'Check completeness'), '', 'is_complete_request'],
  [tr('生存確認', 'Heartbeat'), '', 'heartbeat'],
])

export const help: Record<string, [string, string]> = localized(() => ({
  guide: [
    tr('使い方', 'Guide'),
    tr(
      `
    <h3>5.0 と 5.5 試作で比較する</h3>
    <p>コードは共通です。変数、実行番号、出力、ログは版ごとに保持します。版の切り替えだけではコードは動きません。必要な変数は各版で定義してください。</p>
    <p>「サンプル」から「5.0 / 5.5 表示更新」を選び、「比較」→「両方で実行」を押します。5.0 は 2 行表示し、5.5 は同じ display_id の表示を更新します。メッセージを選ぶと、該当する版の通信に移動します。</p>
    <p>「通信を試す」で接続ログ、Shell・Control の情報照会、Comm 一覧、カーソル位置の補完を確認できます。補完は現在のローカル変数が対象です。5.5 の「割り込みと再開」は IRuby.checkpoint で一時停止します。標準入力待ちでも Control の照会と割り込みが可能です。「停止」は選択中のカーネルを作り直します。</p>
    <h3>5.5 移行ラボ</h3>
    <p>上部の「5.5 移行ラボ」で、現行と試作の結果を切り替えられます。「移行手順」で実装順を、「設計と実装」で各機能のコードと検証項目を確認できます。</p>
    <h3>1　Ruby セルを実行する</h3>
    <p>初回は最初のセルが自動で動きます。2 番目のセルの ▶ を押すと、最初のセルで作った squares から奇数を取り出します。選択中のセルは Shift + Enter でも実行できます。</p><p>「＋ セル」で下に追加し、「すべて実行」で上から順に実行します。各セルを選ぶと前回の出力と通信を確認できます。編集後は実行し直してください。Notebook の保存ボタンでコードと出力を .ipynb に保存できます。ページの更新で編集内容は失われます。</p>
    <h3>2　通信をたどる</h3>
    <p>通信フローの再生ボタンで直近の通信を順に再現します。前後のボタンやスライダーで一通ずつ確認できます。「OMQ 内部」では送信から受信までを追い、キュー実験で購読条件を試せます。「カーネル内部」に切り替えると、同じ実行をメソッド単位で追えます。各部を押して呼び出し履歴から移動できます。</p>
    <h3>3　メッセージを読み比べる</h3>
    <p>ログを選んで JSON、フレーム、処理を切り替えます。「処理」では実際に呼ばれたメソッドとそのソースコードを確認できます。要求の header.msg_id と応答の parent_header.msg_id を照合すると、同じ実行に属することがわかります。</p>
    <p>サンプルから例外や標準入力も試せます。実行中の停止はカーネルを作り直し、変数と履歴を初期化します。</p>
    <p>自分で確認したコードだけを実行してください。Ruby は Worker 内で JavaScript にアクセスできます。</p>`,
      `<h3>Compare 5.0 and the 5.5 prototype</h3><p>Both versions share code. Each keeps separate variables, counts, output and traces. Switching versions does not run code. Define dependencies in each kernel.</p><p>Choose “5.0 / 5.5 display update” under Examples. Select Compare → Run on both. Version 5.0 appends two lines. The 5.5 prototype updates the same display_id. Select a message to inspect the corresponding run.</p><p>Use Probes to see startup, request kernel info on Shell or Control, list comms, or complete local names at the cursor. In 5.5 the interrupt example pauses at IRuby.checkpoint. Query Control or interrupt there or at an input prompt. Stop restarts the selected kernel.</p><h3>5.5 Migration Lab</h3><p>Choose 5.5 Lab to compare individual changes. The migration guide suggests an implementation order. Design &amp; code opens source and test ideas.</p><h3>1　Run a Ruby cell</h3><p>The first cell runs on startup. Run the second to select odd values from squares. Use Shift + Enter to run the selected cell, + Cell to insert below it, and Run all to run from the top. Select a cell to revisit its last trace. Rerun edited code to refresh the output. Save the notebook as .ipynb before reloading to keep your work.</p><h3>2　Follow the messages</h3><p>Use the playback controls to replay one message at a time. In OMQ, follow delivery or experiment with subscription prefixes. In Kernel, step through method calls or select a component for its history.</p><h3>3　Read the log</h3><p>Select JSON, Frames or Calls. Open a method to read its source. Compare header.msg_id with parent_header.msg_id to match requests and replies.</p><p>Only run code you trust. Ruby can access JavaScript in the worker.</p>`,
    ),
  ],
  frontend: [
    'Frontend · Ruby Notebook',
    tr(
      `<p>Ruby の <code>NotebookFrontend</code> がセルのコードを <code>execute_request</code> に入れて Shell に送ります。<code>parent_header.msg_id</code> が要求の ID と一致する応答を受け取り、<code>Cell#apply</code> が IOPub の出力や実行番号をセルに反映します。</p><p>下のメソッドを選ぶと、この通信で動いた Ruby のコードを読めます。</p>`,
      `<p>The Ruby class <code>NotebookFrontend</code> sends cell source to Shell in an <code>execute_request</code>. It checks the <code>parent_header.msg_id</code> on responses. <code>Cell#apply</code> updates output and execution counts.</p><p>Select a method below to inspect the Ruby code that ran for this message.</p>`,
    ),
  ],
  omqHelp: [
    tr('OMQ 内部の見方', 'Reading the OMQ view'),
    tr(
      `<p>5 本の線はチャネルごとの inproc パイプです。左側の Frontend が、右側の IRuby Kernel が用意した接続先に接続します。色の濃い線と矢印が選択中のメッセージの向きです。</p>
    <p>「送信」「ルーティング」「キューに追加」「受信」を押すと、配送の各段階に移動します。ソケットの数字はその時点の受信待ち件数です。四角は先頭の数件を表し、容量の上限を示すものではありません。5.0 の PUB は送信専用です。5.5 試作の XPUB では購読通知も受け取ります。</p>
    <p>ソケットやチャネルを選ぶと、接続先や通信履歴を確認できます。「キュー実験」では独立した PUB と SUB を使って、複数のメッセージをためたり、購読するトピックを選んだりできます。</p>
    <h3>ブラウザ版の通信経路</h3>
    <p>IRuby::Session は識別子、区切り、署名、4 個の JSON をフレームに分けます。OmqAdapter が OMQ のソケットにこの配列を渡します。</p><p>OMQ は両端の通信を支えるライブラリです。図の中央は通信層を表します。独立した中継サーバーはありません。</p><p>この環境ではブラウザ向けの同期エンジンで OMQ の inproc パイプを接続し、送信キューを介さず、相手の受信キューに直接渡します。TCP や外部サーバー、libzmq は使いません。署名用の鍵は空です。</p><a href="https://github.com/zeromq/omq.rb" target="_blank" rel="noopener">OMQ のソース ↗</a>`,
      `<p>Each channel has an inproc pipe. The frontend connects on the left to a socket bound by IRuby on the right. The highlighted arrow shows the selected delivery.</p><p>Choose Send, Route, Enqueue or Receive to visit a phase. Numbers give the queue depth at that moment. Boxes show only the first few slots. PUB in 5.0 only sends. XPUB in the 5.5 prototype also receives subscriptions.</p><p>Select sockets and channels for details and delivery history. Queue lab uses separate PUB and SUB sockets to test prefixes and build up a queue.</p><h3>Transport in the browser</h3><p>IRuby::Session frames a routing ID, delimiter, signature and four JSON objects. OmqAdapter passes them to OMQ. The center of the diagram represents the transport layer.</p><p>The synchronous inproc pipe delivers directly to the receive queue. There is no TCP connection, external server or libzmq dependency. The signing key is empty.</p><a href="https://github.com/zeromq/omq.rb" target="_blank" rel="noopener">OMQ source ↗</a>`,
    ),
  ],
  insideHelp: [
    tr('カーネル内部の見方', 'Reading the kernel view'),
    tr(
      `<p>再生や前後のボタンで、TracePoint が記録した主要メソッドを一つずつたどれます。ログの行を選ぶと、その通信に関連する代表的な処理に移動します。</p>
    <p>点線は今回の実行で確認した呼び出し関係です。実線の矢印は、記録対象のうち最も近い呼び出し元から、選択中の処理への移動を示します。同じ部品内の処理と単独の処理には矢印が出ません。</p>
    <p>各部の数字は実行全体で記録した呼び出し数です。部品を選ぶと、その役割と履歴を確認できます。メソッド名の横のボタンでソースが開きます。</p>
    <h3>実行の流れ</h3><p><code>Kernel#dispatch</code> が要求の種類を読み、busy を送信して対応するメソッドを呼びます。処理が終わると idle を送信します。</p><p>コード実行では <code>PlainBackend</code> が評価を担当します。Wasm では端末に依存する IRB 部分を Binding#eval に置き換え、IRuby の履歴処理を使っています。</p><p>puts は OStream を通じて stream になります。最後の式が nil 以外なら Display が値を変換し、execute_result が配信されます。</p><a href="https://github.com/SciRuby/iruby/blob/41f9d2e4e7f92b4f7ad5abffa0fc4ba27dc5770f/lib/iruby/kernel.rb" target="_blank" rel="noopener">Kernel のソース ↗</a>`,
      `<p>Play or step through Ruby methods recorded by TracePoint. Select a log row to focus on the relevant call.</p><p>Dotted lines show observed calls. A solid arrow links the closest recorded caller to the current component. Calls within a component or without a recorded parent have no arrow.</p><p>Counts cover the whole execution. Select a component to see its role and call history. The button beside the method name opens the source.</p><h3>Execution</h3><p><code>Kernel#dispatch</code> announces busy, calls the handler and announces idle. <code>PlainBackend</code> uses Binding#eval with IRuby history in Wasm. OStream turns puts into stream messages. Display formats a non-nil result for execute_result.</p><a href="https://github.com/SciRuby/iruby/blob/41f9d2e4e7f92b4f7ad5abffa0fc4ba27dc5770f/lib/iruby/kernel.rb" target="_blank" rel="noopener">Kernel source ↗</a>`,
    ),
  ],
  channels: [
    tr('Jupyter のチャネル', 'Jupyter channels'),
    Object.entries(channels)
      .map(
        ([id, [name, client, server, info]]) =>
          `<h3><span class="badge ${id}">${name}</span>　${client} / ${server}</h3><p>${info}</p>`,
      )
      .join('') +
      tr(
        '<p>ソケット名は Frontend / Kernel の順です。図には直近の通信で使った経路を表示します。</p>',
        '<p>Socket types appear in frontend / kernel order. The diagram shows the paths used by the current trace.</p>',
      ),
  ],
}))
