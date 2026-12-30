import { tr } from './i18n'
import type { Execution, Protocol } from './notebook'
import type { Message } from './protocol'
import './compare.css'

const versions: Protocol[] = ['5.0', '5.5']
const el = (id: string) => document.getElementById(id)!

export function compareCell(
  code: string,
  history: Map<Protocol, Execution>,
  modal: (title: string, html: string) => void,
  execute: () => void,
  inspect: (version: Protocol, index: number) => void,
) {
  const entries = versions
    .map((v) => history.get(v))
    .map((entry) => (entry?.data.source === code ? entry : undefined))
  const traces = entries.map((e) => e?.trace ?? [])
  const complete = entries.every(Boolean)
  // Compare deliveries in log order. Session IDs and timestamps are deliberately
  // omitted: two independent executions always generate different headers.
  const differences = Array.from({ length: Math.max(...traces.map((t) => t.length)) }, (_, i) => {
    const [a, b] = traces.map((t) => t[i])
    if (!complete) return []
    if (!a || !b) return [tr('片方のみ', 'One side only')]
    if (a.type !== b.type) return ['msg_type']
    const fields: string[] = []
    if (a.channel !== b.channel) fields.push('channel')
    for (const key of new Set([...Object.keys(a.content), ...Object.keys(b.content)])) {
      if (JSON.stringify(a.content[key]) !== JSON.stringify(b.content[key])) fields.push('content.' + key)
    }
    return fields
  })
  const summary = !complete
    ? tr('現在のコードで実行した結果だけを表示します。', 'Only runs matching the current code are shown.')
    : differences.some((d) => d.length)
      ? tr(
          '受信順に並べ、違いのある項目を示しています。実行番号や変数、入力の違いも含まれます。',
          'Rows follow delivery order. Highlights include differences in execution counts, variables and input.',
        )
      : tr(
          '種類・順序・本文は同じです。ヘッダーの version と配信ソケットを比較できます。',
          'Message types, order and content match. Compare the header version and publishing socket.',
        )
  modal(
    tr('セルの通信を比較', 'Compare cell messages'),
    tr(
      `
    <p>同じコードを 5.0、5.5 試作の順に 1 回ずつ実行します。変数と履歴はカーネル別です。標準入力はそれぞれで回答してください。</p>
    <button class="primary" id="runBoth">両方で実行</button>
    <div id="sideBySide"></div>
    <p class="comparisonNote">${summary} 行を選ぶと該当する通信を開きます。</p>
    <div id="sequence"></div>`,
      `<p>Run this code once on 5.0, then once on the 5.5 prototype. Each kernel has its own variables and history. Answer input prompts separately.</p><button class="primary" id="runBoth">Run on both</button><div id="sideBySide"></div><p class="comparisonNote">${summary} Select a row to inspect its message.</p><div id="sequence"></div>`,
    ),
  )
  el('runBoth').onclick = execute
  for (const [i, version] of versions.entries()) {
    const entry = entries[i]
    const pane = document.createElement('section')
    const h = document.createElement('b')
    h.textContent =
      version + (i ? tr(' 試作', ' prototype') : '') + (entry ? '　[' + entry.data.count + ']' : '')
    const pre = document.createElement('pre')
    pre.textContent = entry
      ? entry.data.lines.map((l) => l.text).join('') || tr('（出力なし）', '(no output)')
      : tr('未実行', 'Not run')
    const label = document.createElement('small')
    const stream = entry?.trace.find((m) => m.channel === 'iopub')
    if (stream)
      label.textContent =
        'version ' +
        stream.json?.header.version +
        ' · ' +
        stream.delivery.sender +
        ' · ' +
        entry!.trace.length +
        tr(' 通', ' messages')
    pane.append(h, pre, label)
    el('sideBySide').append(pane)
  }
  const item = (m: Message | undefined, side: number, row: number, fields: string[]) => {
    if (!m) return document.createElement('span')
    const button = document.createElement('button')
    button.className = m.channel + (fields.length ? ' changed' : '')
    button.textContent = (m.inbound ? '→ ' : '← ') + m.type + (m.type === 'status' ? ' · ' + m.summary : '')
    if (fields.length) {
      const diff = document.createElement('small')
      diff.textContent = fields.join(' · ')
      button.append(diff)
    }
    button.title = m.channel + ' · ' + m.summary
    button.onclick = () => inspect(versions[side], row)
    return button
  }
  differences.forEach((fields, i) => {
    el('sequence').append(...traces.map((t, side) => item(t[i], side, i, fields)))
  })
}
