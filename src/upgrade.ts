import { tr, localized } from './i18n'
import { decode, type FrameSet, type Message, type Topology } from './protocol'
import './upgrade.css'

const el = (id: string) => document.getElementById(id)!
const variant = el('variant') as HTMLSelectElement
const spec = 'https://jupyter-client.readthedocs.io/en/stable/messaging.html#'
type Run = {
  events: FrameSet[]
  topology: Topology
  cell?: { lines: { text: string }[] }
  welcomed?: boolean
}
type Observation = { label: string; row: number; checks: [boolean, string][] }
type Experiment = {
  key: string
  version: string
  short: string
  title: string
  question: string
  probe: string
  section: string
  options?: [string, string][]
  design: string
  verify: string
  sources: string[]
  observe: (messages: Message[], run: Run, option: string) => Observation
}
const hasParent = (request?: Message, reply?: Message) =>
  !!request?.json && request.json.header.msg_id === reply?.json?.parent_header.msg_id
const info = (m: Message[]) => m.find((x) => x.type === 'kernel_info_reply')
const exercises: Experiment[] = localized(() => [
  {
    key: 'info',
    version: '5.0',
    short: tr('現状を測る', 'Baseline'),
    title: tr('どこで版を宣言する？', 'Where is the version set?'),
    question: tr(
      '5.5 のクライアントから同じ要求を送ります。返信のヘッダーと本文でカーネルの宣言を照合してください。',
      'A 5.5 client sends the same request to both kernels. Compare the version in the reply header and body.',
    ),
    probe: 'Shell → kernel_info_request',
    section: 'changelog',
    design: tr(
      'IRuby::Session#make_header と Kernel#kernel_info_request に 5.0 が別々に書かれています。プロトコル版を一元化し、全送信経路で参照するのが最初の試作です。5.1 で必須になった date は同梱版も送信済みです。5.1 では connect_request と aborted も非推奨になり、エラーには error を使います。',
      'IRuby::Session#make_header and Kernel#kernel_info_request each hardcode 5.0. Use one version for all outgoing messages. IRuby already includes date, required since 5.1. That release also deprecated connect_request and aborted. Use error for failures.',
    ),
    verify: tr(
      '古いクライアントでも通常実行・例外・入力・履歴を試し、親 ID、busy と idle、未知のフィールドの扱いを回帰テストします。宣言と完全な適合性は別に検証します。',
      'Test execution, exceptions, input and history with older clients. Verify parent IDs, busy and idle, and handling of unknown fields. Test conformance separately.',
    ),
    sources: [
      'iruby/session.rb:make_header',
      'iruby/kernel.rb:kernel_info_request',
      'upgrade.rb:make_header',
      'upgrade.rb:info_content',
    ],
    observe(m) {
      const reply = info(m),
        h = reply?.json?.header,
        v = reply?.content.protocol_version
      return {
        label: tr('宣言 ', 'Version ') + (v ?? tr('なし', 'missing')),
        row: m.findIndex((x) => x === reply),
        checks: [
          [
            !!v && m.filter((x) => !x.inbound).every((x) => x.json?.header.version === v),
            tr('全返信の version と protocol_version が一致', 'All reply versions match protocol_version'),
          ],
          [
            !!h?.date && Number.isFinite(Date.parse(h.date)) && hasParent(m[0], reply),
            tr('date と要求元の msg_id を確認', 'Valid date and matching parent ID'),
          ],
        ],
      }
    },
  },
  {
    key: 'comm',
    version: '5.1',
    short: tr('Comm 一覧', 'Comm list'),
    title: tr('開いている Comm を探す', 'Discover open comms'),
    question: tr(
      'plot と table を事前に開きます。Comm を送受信できるカーネルは、接続中の相手も一覧にできるでしょうか。',
      'We open plot and table first. Can a kernel that sends comm messages also list its open connections?',
    ),
    probe: 'comm_info_request',
    section: 'comm-info',
    options: [
      ['plot', tr('plot のみ', 'plot only')],
      ['all', tr('すべて', 'All')],
    ],
    design: tr(
      'Comm.open が登録した Comm.comm を参照し、target_name が指定されたときだけ絞ります。試作では Comm に名前の読み取り口を追加し、Kernel#dispatch が呼ぶ comm_info_request を実装しました。現行の未知の要求は IOPub の error になります。',
      'Read the registry populated by Comm.open. Filter only when target_name is present. The prototype exposes the name on Comm and implements comm_info_request for Kernel#dispatch. The current kernel publishes an IOPub error for an unknown request.',
    ),
    verify: tr(
      'close 済みの ID は含めず、該当なしでは空の comms を返します。登録と削除が並行する場合は一覧取得時の一貫性も確認します。',
      'Exclude closed IDs and return an empty comms object if nothing matches. Test concurrent opens and closes.',
    ),
    sources: ['iruby/comm.rb:open', 'iruby/kernel.rb:dispatch', 'upgrade.rb:comm_info_request'],
    observe(m, _, opt) {
      const i = m.findIndex((x) => x.type === 'comm_info_reply'),
        r = m[i]
      const names = Object.values<{ target_name: string }>(r?.content.comms ?? {})
        .map((c) => c.target_name)
        .sort()
      return {
        label: r ? names.join(' · ') || tr('0 件', '0 comms') : tr('応答なし', 'No reply'),
        row: r ? i : 1,
        checks: [
          [
            r?.content.status === 'ok' && hasParent(m[0], r),
            tr('Shell に comm_info_reply を返す', 'Shell returns comm_info_reply'),
          ],
          [
            names.join() === (opt === 'all' ? 'plot,table' : 'plot'),
            tr('指定条件と一覧が一致', 'Results match the filter'),
          ],
        ],
      }
    },
  },
  {
    key: 'display',
    version: '5.1',
    short: tr('表示の更新', 'Display'),
    title: tr('出力を上書きする', 'Update output in place'),
    question: tr(
      '進捗を 25% から 100% に変えます。出力を追加する場合と、同じ display_id を使って更新する場合を比べます。',
      'Change progress from 25% to 100%. Compare appending a new line with updating the same display_id.',
    ),
    probe: 'display_data → update_display_data',
    section: 'update-display-data',
    design: tr(
      '初回は display_data に transient.display_id を添え、更新時は同じ ID と新しい MIME データを送ります。Ruby フロントエンドは一致した表示だけを差し替えます。transient は保存用の出力から除外します。',
      'Send display_data with transient.display_id, then the same ID with new MIME data. The frontend replaces matching displays and excludes transient from saved output.',
    ),
    verify: tr(
      '試作は同一セル内の更新です。実用版では別のセルからの更新、同じ ID の複数表示、clear_output 後の登録解除と再起動時の破棄も検証します。',
      'This exercise updates one cell. Test cross-cell updates, multiple displays with the same ID, clear_output and restart cleanup.',
    ),
    sources: ['iruby/utils.rb:display', 'upgrade.rb:display_progress', 'frontend.rb:apply'],
    observe(m, run) {
      const i = m.map((x) => x.type.includes('display_data')).lastIndexOf(true),
        d = m[i],
        first = m.find((x) => x.type === 'display_data')
      const lines = run.cell?.lines ?? []
      return {
        label: lines.map((l) => l.text.trim().replaceAll('"', '')).join(' · '),
        row: i,
        checks: [
          [
            d?.type === 'update_display_data' &&
              !!d.content.transient?.display_id &&
              d.content.transient.display_id === first?.content.transient?.display_id,
            tr('更新と初回の display_id が一致', 'Both messages use the same display_id'),
          ],
          [
            lines.length === 1 && lines[0].text.includes('100%'),
            tr('出力欄は 100% の 1 件だけ', 'Only 100% remains'),
          ],
        ],
      }
    },
  },
  {
    key: 'cursor',
    version: '5.2',
    short: tr('補完位置', 'Completion'),
    title: tr('文字の途中で補完する', 'Complete at the cursor'),
    question: tr(
      '縦線がカーソルです。絵文字を含む文字列で、補完候補と置換範囲を確認します。右側の「+ 1」は残せるでしょうか。',
      'The bar marks the cursor. Check the matches and replacement range after an emoji. Can you preserve the trailing “+ 1”?',
    ),
    probe: '"💎"; squ│ + 1',
    section: 'completion',
    options: [
      ['emoji', tr('絵文字', 'Emoji')],
      ['ascii', 'ASCII'],
    ],
    design: tr(
      '5.2 の位置は Unicode コードポイント数です。絵文字の例では UTF-16 の位置は 9、コードポイントでは 8 です。ブラウザでは Array.from(code.slice(0, offset)).length で変換できます。IRuby は Ruby 文字列を使いますが、現行の補完は行末から空白を探すため、カーソル後の式も読んでしまいます。ASCII でも再現します。',
      'Version 5.2 counts Unicode code points. Here the UTF-16 offset is 9 and the code point offset is 8. Use Array.from(code.slice(0, offset)).length in JavaScript. The current handler scans from the end and includes text after the cursor even in ASCII.',
    ),
    verify: tr(
      '試作は両側とも IRB の代わりに Binding の変数名を使います。実装時は inspect_request、複数行、結合文字、文末での補完、返信範囲をエディタの位置に戻す処理も確認します。',
      'Both runs use local names from Binding instead of IRB. Test inspect_request, multiline input, combining characters, completion at the end and conversion back to editor offsets.',
    ),
    sources: ['iruby/kernel.rb:complete_request', 'upgrade.rb:complete_request', 'upgrade.rb:complete'],
    observe(m) {
      const i = m.findIndex((x) => x.type === 'complete_reply'),
        c = m[i]?.content
      const { code, cursor_pos: pos } = m[0].content
      const start = c?.cursor_start,
        end = c?.cursor_end
      return {
        label: c ? start + ' → ' + end : tr('応答なし', 'No reply'),
        row: i,
        checks: [
          [
            end === pos && Array.from(code).slice(start, end).join('') === 'squ',
            tr('置換範囲は squ の 3 文字', 'The range covers only squ'),
          ],
          [
            c?.matches?.includes('squares') === true,
            tr('候補に squares が含まれる', 'Matches include squares'),
          ],
        ],
      }
    },
  },
  {
    key: 'interrupt',
    version: '5.3',
    short: tr('割り込み', 'Interrupt'),
    title: tr('実行中に割り込む', 'Interrupt a running cell'),
    question: tr(
      'start を出した直後に Fiber を一時停止し、Control に割り込み要求を送ります。実行と割り込みの親 ID に注目してください。',
      'The Fiber pauses after printing start. A Control interrupt follows. Compare the execution and interrupt parent IDs.',
    ),
    probe: 'Control → interrupt_request',
    section: 'kernel-interrupt',
    design: tr(
      'メッセージ割り込みは選択制です。利用時は kernelspec に interrupt_mode を message と指定します。同梱の Control ループは終了要求だけを扱います。実験ではその分岐を同期的に再現し、試作では停止点にある Fiber に Interrupt を送ります。Shell の親を保ったまま別の Control 要求に返信します。',
      'Message interrupts are optional. Set interrupt_mode to message in the kernelspec to use them. The original Control loop handles only shutdown. We reproduce that branch synchronously. The prototype raises Interrupt in a suspended Fiber, preserving the Shell parent while replying on Control.',
    ),
    verify: tr(
      'この試作は協調的な中断です。無限ループやネイティブ処理中の強制中断は扱いません。実機では独立した Control 受信、割り込み対象の管理、入力待ちの解除と次のセルの実行を確認します。Notebook の停止ボタンは Worker を再生成します。',
      'Cooperative interruption cannot forcibly stop an infinite loop or native call. Test independent Control handling, targeting, input cancellation and recovery on a real kernel. Stop in the notebook replaces its worker.',
    ),
    sources: [
      'iruby/kernel.rb:start_control_thread',
      'upgrade.rb:interrupt_request',
      'upgrade.rb:control_state',
      'iruby/session.rb:send_control',
    ],
    observe(m) {
      const req = m.find((x) => x.type === 'interrupt_request'),
        reply = m.find((x) => x.type === 'interrupt_reply'),
        execution = m.find((x) => x.type === 'execute_reply')
      const error = m.find((x) => x.type === 'error')
      return {
        label: error?.content.ename ?? tr('最後まで実行', 'Completed'),
        row: m.indexOf(reply ?? req!),
        checks: [
          [
            hasParent(req, reply) && reply?.content.status === 'ok',
            tr('割り込み要求に interrupt_reply を返す', 'The interrupt receives an interrupt_reply'),
          ],
          [
            hasParent(m[0], execution) &&
              execution?.content.status === 'error' &&
              error?.content.ename === 'Interrupt',
            tr('元の実行を Interrupt で終了', 'Execution ends with Interrupt'),
          ],
        ],
      }
    },
  },
  {
    key: 'shutdown',
    version: '5.4',
    short: tr('終了経路', 'Shutdown'),
    title: tr('終了要求をどこに送る？', 'Where to send shutdown?'),
    question: tr(
      'Shell 経由の終了要求は非推奨です。既存の 2 経路を、Notebook とは別のカーネルで試します。',
      'Shutdown over Shell is deprecated. Try both existing routes in kernels separate from your notebook.',
    ),
    probe: 'shutdown_request  { restart: true }',
    section: 'kernel-shutdown',
    design: tr(
      'Control 経由の終了は同梱 IRuby で実装済みです。左は旧 Shell 経路、右はアプリで使用中の Control 経路です。後者では Session#recv_control と send_control が専用の経路と親を使います。ブラウザでは Control スレッドの終了分岐を同期実行します。',
      'IRuby already supports Control shutdown. The left side uses the legacy Shell path. The right uses Control. Session#recv_control and send_control preserve the route and parent. The browser runs the shutdown branch synchronously.',
    ),
    verify: tr(
      '既存の Shell ハンドラーを互換用に残すかを決め、実行中・待機中の両方で restart の真偽、ソケットの解放、再起動後の新しい session を実機で確認します。この実験は終了応答までです。',
      'Decide whether to keep the Shell handler for compatibility. Test both restart flags, socket cleanup and new sessions while busy and idle. This exercise ends at the shutdown reply.',
    ),
    sources: [
      'iruby/kernel.rb:shutdown_request',
      'iruby/kernel.rb:start_control_thread',
      'iruby/session.rb:send_control',
    ],
    observe(m) {
      const i = m.findIndex((x) => x.type === 'shutdown_reply'),
        r = m[i]
      return {
        label: r?.channel === 'control' ? 'Control' : 'Shell',
        row: i,
        checks: [
          [
            r?.channel === 'control' && hasParent(m[0], r),
            tr('Control の要求元に返信', 'Replies to the Control sender'),
          ],
          [
            r?.content.status === 'ok' && r?.content.restart === true,
            tr('status と restart を確認', 'Checks status and restart'),
          ],
        ],
      }
    },
  },
  {
    key: 'control',
    version: '5.5',
    short: tr('情報の照会', 'Kernel info'),
    title: tr('Control でも情報を返す', 'Ask on Control too'),
    question: tr(
      'Shell、Control の順に同じ kernel_info_request を送ります。2 本目の要求にも応答が返るかを比べてください。',
      'Send kernel_info_request on Shell and then Control. Does the second request get a reply?',
    ),
    probe: 'kernel_info_request × 2',
    options: [
      ['idle', tr('待機中', 'Idle')],
      ['busy', tr('実行中', 'Busy')],
    ],
    section: 'messages-on-the-control-router-dealer-channel',
    design: tr(
      'カーネル情報を組み立てる処理を共通化し、Control でも返信します。現行の Control ループは終了以外の要求を読み捨てます。ここではその分岐を同期的に再現します。「実行中」を選ぶと、Shell 側が Fiber.yield で待つ間に Control の要求を処理します。試作の状態通知には Control の親ヘッダーを明示し、Shell の親と混ざらないようにします。',
      'Reuse the kernel info builder for Control. The original loop ignores requests other than shutdown. Choose Busy to send the request while Shell waits at Fiber.yield. The prototype sets the parent for Control status messages explicitly.',
    ),
    verify: tr(
      'Shell が長時間塞がっていても Control から照会できるか、複数クライアントでも返信の identity と parent_header が正しいかを実機で検証します。',
      'Test responsiveness while Shell is blocked. Check routing identities and parent headers with multiple clients.',
    ),
    sources: [
      'iruby/kernel.rb:start_control_thread',
      'upgrade.rb:info_content',
      'upgrade.rb:control_info',
      'upgrade.rb:control_state',
    ],
    observe(m, _, option) {
      const replies = m.filter((x) => x.type === 'kernel_info_reply'),
        r = replies.find((x) => x.channel === 'control')
      const exec = m.find((x) => x.type === 'execute_request')
      const done = m.find((x) => x.type === 'execute_reply')
      const checks: Observation['checks'] = [
        [
          hasParent(
            m.find((x) => x.channel === 'control'),
            r,
          ),
          tr('Control 固有の親 ID で応答', 'Reply uses the Control parent ID'),
        ],
        [
          !!r && JSON.stringify(replies[0].content) === JSON.stringify(r.content),
          tr('Shell と Control の本文が一致', 'Shell and Control bodies match'),
        ],
      ]
      if (option === 'busy')
        checks.push([
          hasParent(exec, done) && done?.content.status === 'ok',
          tr('実行再開後も Shell の親 ID を維持', 'Shell parent survives resume'),
        ])
      return {
        label: replies.length + tr(' / 2 応答', ' / 2 replies'),
        row: m.indexOf(r ?? m.find((x) => x.channel === 'control')!),
        checks,
      }
    },
  },
  {
    key: 'welcome',
    version: '5.5',
    short: tr('購読確認', 'Welcome'),
    title: tr('購読開始を確かめる', 'Confirm subscription'),
    question: tr(
      'SUB が全トピックを購読します。XPUB では購読の通知を受け取り、最初の配信より前に接続を確認できます。',
      'SUB subscribes to all topics. XPUB receives a subscription event and can confirm delivery before regular messages begin.',
    ),
    probe: 'SUB → XPUB → iopub_welcome',
    section: 'welcome-message',
    design: tr(
      'OmqAdapter が作る PUB を OMQ::XPUB に替え、受信した購読開始を検出します。実験は Wasm の inproc パイプに 0x01 と空の購読条件を渡して通知を再現します。これは Jupyter の JSON 要求ではありません。親を持たない welcome をフロントエンドが通常の親 ID 検査より先に受け取ります。',
      'Use OMQ::XPUB in OmqAdapter. The Wasm pipe receives 0x01 and an empty prefix to model subscription propagation. This is an OMQ event. Handle the parentless welcome before checking parent IDs.',
    ),
    verify: tr(
      '本番では購読の伝播を各アダプターで確認し、解除・再接続・複数購読をテストします。welcome はクライアントを識別できません。重複を許容し、旧カーネルの接続時に永遠に待たないようにします。',
      'Test propagation on each adapter, unsubscribe, reconnect and multiple subscribers. Welcome cannot identify a client. Accept duplicates and avoid waiting forever with older kernels.',
    ),
    sources: [
      'iruby/session_adapter.rb:make_pub_socket',
      'upgrade.rb:make_pub_socket',
      'upgrade.rb:welcome',
      'frontend.rb:receive',
    ],
    observe(m, run) {
      const i = m.findIndex((x) => x.type === 'iopub_welcome'),
        r = m[i]
      return {
        label:
          run.topology.iopub.server + (r ? tr(' · 確認あり', ' · ready') : tr(' · 確認なし', ' · no reply')),
        row: Math.max(0, i),
        checks: [
          [
            m[0].type === 'SUBSCRIBE' && m[0].delivery.receiver === 'XPUB',
            tr('XPUB が購読開始を受信', 'XPUB receives the subscription'),
          ],
          [
            !!run.welcomed && !!r?.json && !Object.keys(r.json.parent_header).length,
            tr('親のない welcome を SUB が受信', 'SUB receives a parentless welcome'),
          ],
        ],
      }
    },
  },
  {
    key: 'features',
    version: '5.5',
    short: tr('任意機能', 'Features'),
    title: tr('追加機能を宣言する？', 'Advertise optional features?'),
    question: tr(
      '対応を宣言した機能だけをクライアントが使います。実装前の段階で、どの要求を送らずに済むかを確かめます。',
      'The client only uses advertised features. See which requests it can skip before the kernel implements them.',
    ),
    probe: 'supported_features',
    section: 'kernel-info',
    options: [
      ['debugger', 'Debugger'],
      ['kernel subshells', 'Subshell'],
    ],
    design: tr(
      '5.5 の supported_features は任意の配列です。旧 debugger フラグは非推奨です。試作は空配列を返します。デバッグとサブシェルは独立した拡張で、ここではどちらも実装・宣言しません。',
      'Version 5.5 adds the optional supported_features array and deprecates the debugger flag. The prototype returns an empty array. Debugging and subshells are independent extensions. Neither is implemented or advertised here.',
    ),
    verify: tr(
      'デバッガーは Control の debug_request / debug_reply と IOPub の debug_event に DAP を載せます。サブシェルは Control の create / list / delete と Shell の任意ヘッダー subshell_id を使います。省略時はメインで実行します。',
      'Debugging carries DAP in debug_request and debug_reply on Control and debug_event on IOPub. Subshells use create, list and delete on Control and the optional subshell_id header on Shell. Omit the ID for the main shell.',
    ),
    sources: ['upgrade.rb:info_content', 'iruby/kernel.rb:start_control_thread'],
    observe(m, _, opt) {
      const r = info(m),
        list = r?.content.supported_features
      const supported = Array.isArray(list) && list.includes(opt)
      return {
        label: Array.isArray(list) ? JSON.stringify(list) : tr('フィールドなし', 'Field absent'),
        row: m.findIndex((x) => x === r),
        checks: [
          [Array.isArray(list), tr('任意の supported_features を明示', 'Includes supported_features')],
          [
            !supported && m.every((x) => !['debug_request', 'create_subshell_request'].includes(x.type)),
            (opt === 'debugger' ? 'debug_request' : 'create_subshell_request') +
              tr(' の送信を見送る', ' skipped'),
          ],
        ],
      }
    },
  },
])

type Hooks = {
  open: (key: string) => void
  show: (messages: Message[], topology?: Topology, row?: number) => void
  modal: (title: string, body: string) => void
  source: (pre: HTMLElement, path: string, method: string) => Promise<void>
}
export class UpgradeLab {
  private worker?: Worker
  private serial = 0
  private results: { run: Run; messages: Message[]; result: Observation }[] = []
  private lesson = exercises[0]
  private selected = 1
  get key() {
    return this.lesson.key
  }
  constructor(private hooks: Hooks) {
    for (const [i, item] of exercises.entries()) {
      const button = document.createElement('button')
      button.id = 'try-' + item.key
      button.innerHTML = '<small>' + item.version + '</small><strong>' + item.short + '</strong>'
      button.title = i + 1 + ' / ' + exercises.length + '　' + item.title
      button.onclick = () => hooks.open(item.key)
      el('road').append(button)
    }
    el('before').onclick = () => this.view(0)
    el('after').onclick = () => this.view(1)
    variant.onchange = () => this.execute()
    el('repeat').onclick = () => this.execute()
    el('design').onclick = () => this.design()
    el('advanceLesson').onclick = () =>
      hooks.open(exercises[(exercises.indexOf(this.lesson) + 1) % exercises.length].key)
  }
  close() {
    this.worker?.terminate()
    this.worker = undefined
    this.results = []
    this.serial++
  }
  translate(active: boolean) {
    exercises.forEach((item, i) => {
      const button = el('try-' + item.key)
      button.querySelector('strong')!.textContent = item.short
      button.title = i + 1 + ' / ' + exercises.length + '　' + item.title
    })
    if (!active) return
    const previous = variant.value
    this.lesson = exercises.find((item) => item.key === this.key)!
    this.labels()
    variant.value = previous
    if (this.results.length) {
      for (const r of this.results) r.result = this.lesson.observe(r.messages, r.run, previous)
      this.view(this.selected)
    }
  }
  open(key: string) {
    this.lesson = exercises.find((l) => l.key === key) ?? exercises[0]
    this.labels()
    this.selected = 1
    this.execute()
  }
  private labels() {
    const l = this.lesson
    for (const item of exercises) el('try-' + item.key).setAttribute('aria-pressed', String(l === item))
    el('milestone').textContent = l.version
    el('experimentTitle').textContent = l.title
    el('premise').textContent = l.question
    variant.replaceChildren()
    for (const [value, label] of l.options ?? []) variant.add(new Option(label, value))
    variant.hidden = !l.options
    ;(el('spec') as HTMLAnchorElement).href = spec + l.section
    this.setRunLabels()
  }
  private setRunLabels() {
    const l = this.lesson
    const labels =
      l.key === 'shutdown'
        ? [tr('旧経路', 'Legacy'), tr('現行の推奨経路', 'Recommended')]
        : [
            tr('現行 IRuby', 'Current IRuby'),
            tr('試作 ', 'Prototype ') + (l.key === 'info' ? '5.5' : l.version),
          ]
    for (const [i, id] of ['before', 'after'].entries()) {
      const button = el(id) as HTMLButtonElement
      button.disabled = true
      button.querySelector('b')!.textContent = labels[i]
      button.querySelector('span')!.textContent = tr('計測中…', 'Measuring…')
    }
  }
  private execute() {
    const l = this.lesson
    this.results = []
    this.hooks.show([])
    el('probeCode').textContent =
      l.key === 'cursor' && variant.value === 'ascii' ? l.probe.replace('💎', 'x') : l.probe
    this.setRunLabels()
    el('checks').textContent = tr(
      '専用の Ruby Wasm で比較しています…',
      'Running both kernels in a separate Ruby Wasm worker…',
    )
    if (!this.worker) {
      const worker = (this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }))
      worker.onerror = (e) => this.failed(e.message)
      worker.onmessage = ({ data }) => {
        if (data.versions) {
          this.submit()
          return
        }
        if (data.error) return this.failed(data.error)
        if (data.id !== this.serial) return
        try {
          this.results = data.runs.map((run: Run) => {
            const messages = run.events.map(decode)
            return { run, messages, result: this.lesson.observe(messages, run, variant.value) }
          })
          this.view(this.selected)
        } catch (e) {
          this.failed(String(e))
        }
      }
    } else this.submit()
  }
  private submit() {
    this.worker?.postMessage({
      id: ++this.serial,
      upgrade: { name: this.key === 'features' ? 'info' : this.key, option: variant.value },
    })
  }
  private failed(error: string) {
    this.close()
    el('checks').textContent = tr('実験を再試行してください。 ', 'Try the experiment again. ') + error
    for (const id of ['before', 'after']) el(id).querySelector('span')!.textContent = tr('取得失敗', 'Failed')
  }
  private view(index: number) {
    this.selected = index
    this.results.forEach(({ result }, i) => {
      const button = el(i ? 'after' : 'before') as HTMLButtonElement
      button.disabled = false
      button.setAttribute('aria-pressed', String(i === index))
      button.querySelector('span')!.textContent = result.label
    })
    const { run, messages, result } = this.results[index]
    el('checks').replaceChildren(
      ...result.checks.map(([ok, text]) => {
        const line = document.createElement('p')
        line.className = ok ? 'met' : 'unmet'
        line.textContent = text
        return line
      }),
    )
    this.hooks.show(messages, run.topology, Math.max(0, result.row))
  }
  guide() {
    this.hooks.modal(
      tr('5.5 移行ラボの使い方', '5.5 Migration Lab guide'),
      tr(
        `
      <p>上の項目を選ぶと、専用の Ruby Wasm で比較実験が走ります。2 つの結果を押して、ログ、フレーム、処理を見比べてください。✓ はその条件が成立、× は不成立を示します。</p>
      <h3>1　既存の動作をテストで固定する</h3>
      <p>宣言値、date、親 ID、入出力順を記録します。ヘッダーと kernel_info_reply の版を一元化します。5.4 の Control 終了は現行の経路を活用できます。</p>
      <h3>2　Shell と表示の変更を分ける</h3>
      <p>Comm の検索、Unicode の補完範囲、表示更新を個別にテストします。表示更新にはフロントエンドの対応も必要です。</p>
      <h3>3　Control と IOPub を検証する</h3>
      <p>実行中の情報照会で、Shell と Control の親が混ざらないか確認します。XPUB の購読確認は OMQ と各アダプターで検証します。メッセージ割り込みは採用する場合に試します。</p>
      <h3>4　対応範囲を決めて公開する</h3>
      <p>任意の機能は動作を確認してから宣言します。実際の Jupyter クライアントで新旧の組み合わせをテストし、公開版の宣言を最後に更新します。</p>
      <p>各実験は独立した部分試作です。Notebook のコード、変数、履歴は変更しません。</p>`,
        `<p>Choose a topic to run both cases in a dedicated Ruby Wasm worker. Select a result to compare the log, frames, calls and sockets. A check mark means the condition held. A cross means it did not.</p><h3>1　Capture current behavior</h3><p>Record versions, date, parent IDs and message order. Use one source for the version in headers and kernel_info_reply. Reuse the Control shutdown path.</p><h3>2　Test Shell and output separately</h3><p>Test comm discovery, Unicode ranges and display updates independently. Display updates also need frontend support.</p><h3>3　Verify Control and IOPub</h3><p>Request kernel information during execution and check that parent IDs stay separate. Test XPUB subscriptions in OMQ and each adapter. Test message interrupts if you support them.</p><h3>4　Decide what to release</h3><p>Advertise only tested features. Test older and newer Jupyter clients and kernels, then update the published version.</p><p>Each exercise isolates one change and leaves notebook code, variables and history intact.</p>`,
      ),
    )
  }
  private design() {
    const l = this.lesson
    const plan =
      variant.value === 'debugger'
        ? tr(
            '最初の実験は DAP の initialize と debugInfo です。次に dumpCell、ブレークポイント、停止イベント、inspectVariables と再開を往復させます。copyToGlobals は個別に対応可否を返します。',
            'Start with DAP initialize and debugInfo. Then test dumpCell, breakpoints, stopped events, inspectVariables and resume. Report support for copyToGlobals separately.',
          )
        : tr(
            'create_subshell_request で ID を取り、通常の実行と同時に別の Shell 要求を送ります。list_subshell_request と delete_subshell_request、終了後の ID、割り込み先と親 ID を確認します。独立した実行スレッドが必要です。',
            'Get an ID with create_subshell_request and run another Shell request concurrently. Test list_subshell_request, delete_subshell_request, expired IDs, interrupt targeting and parent IDs. Subshells require separate threads.',
          )
    this.hooks.modal(
      l.version + '　' + l.title,
      tr('<h3>変更点</h3><p>', '<h3>Changes</h3><p>') +
        l.design +
        tr('</p><h3>次の検証</h3><p>', '</p><h3>Next tests</h3><p>') +
        l.verify +
        '</p>' +
        (l.key === 'features'
          ? '<p>' +
            plan +
            tr(
              '</p><h3>クライアントの判断を試す</h3><label><input id="pretend" type="checkbox"> 対応を宣言したと仮定する</label><pre id="decision"></pre><p>これは送信前の設計例です。メッセージは送信しません。</p>',
              '</p><h3>Try a client decision</h3><label><input id="pretend" type="checkbox"> Assume the kernel advertises support</label><pre id="decision"></pre><p>This previews a decision without sending a request.</p>',
            )
          : '') +
        tr(
          '<h3>関連する Ruby コード</h3><div id="patches"></div><p class="scope">同梱の IRuby 0.8.3 と OMQ を別の Worker で動かし、項目ごとに必要な変更だけを試します。各試作は独立しており、版全体への適合判定は行いません。</p>',
          '<h3>Related Ruby source</h3><div id="patches"></div><p class="scope">A dedicated worker runs the bundled IRuby 0.8.3 and OMQ. Each exercise isolates a change. It does not certify full conformance.</p>',
        ),
    )
    if (l.key === 'features') {
      const pretend = el('pretend') as HTMLInputElement
      const feature = variant.value
      const render = () => {
        const list = pretend.checked ? [feature] : []
        const message = feature === 'debugger' ? 'debug_request (DAP initialize)' : 'create_subshell_request'
        el('decision').textContent =
          'supported_features = ' +
          JSON.stringify(list) +
          '\n' +
          (list.includes(feature)
            ? 'Control → ' + message
            : tr('未対応のため送信しない', 'Unsupported, skipping request'))
      }
      pretend.onchange = render
      render()
    }
    for (const location of l.sources) {
      const [path, name] = location.split(':')
      const item = document.createElement('details')
      const label = document.createElement('summary')
      label.textContent =
        (path === 'upgrade.rb' ? tr('試作　', 'Prototype　') : tr('現行　', 'Current　')) + path + ' #' + name
      const pre = document.createElement('pre')
      item.append(label, pre)
      item.ontoggle = () => {
        if (item.open && !pre.textContent) void this.hooks.source(pre, path, name)
      }
      el('patches').append(item)
    }
  }
}
