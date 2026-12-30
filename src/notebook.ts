import { tr } from './i18n'
import { EditorView, keymap } from '@codemirror/view'
import { history, historyKeymap, defaultKeymap, indentWithTab } from '@codemirror/commands'
import { StreamLanguage, syntaxHighlighting, HighlightStyle } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { ruby } from '@codemirror/legacy-modes/mode/ruby'
import { createElement, Play, Trash2 } from 'lucide'
import type { Message } from './protocol'

function makeEditor(parent: HTMLElement, doc: string, run: () => void, edit: () => void) {
  return new EditorView({
    parent,
    doc,
    extensions: [
      EditorView.updateListener.of((update) => {
        if (update.docChanged) edit()
      }),
      history(),
      EditorView.lineWrapping,
      StreamLanguage.define(ruby),
      EditorView.contentAttributes.of({ 'aria-label': tr('Ruby コード', 'Ruby code'), spellcheck: 'false' }),
      keymap.of([
        {
          key: 'Shift-Enter',
          run: () => {
            run()
            return true
          },
        },
        ...defaultKeymap,
        ...historyKeymap,
        indentWithTab,
      ]),
      syntaxHighlighting(
        HighlightStyle.define([
          { tag: [tags.number, tags.bool, tags.atom], color: 'var(--purple)' },
          { tag: [tags.string, tags.special(tags.string)], color: 'var(--green)' },
          { tag: [tags.keyword, tags.operator, tags.meta], color: 'var(--pink)' },
          {
            tag: [
              tags.propertyName,
              tags.function(tags.variableName),
              tags.standard(tags.variableName),
              tags.className,
            ],
            color: 'var(--blue)',
          },
          { tag: tags.comment, color: 'var(--muted)' },
        ]),
      ),
    ],
  })
}

export type Protocol = '5.0' | '5.5'
export type Execution = { data: CellOutput; trace: Message[]; ms: number }
interface CellOutput {
  id: string
  source: string
  count: number
  lines: { kind: string; text: string }[]
  status: string
}
interface Actions {
  select: (messages: Message[]) => void
  run: () => void
  forget: (id: string) => void
}

class CellView {
  node = document.createElement('article')
  editor: EditorView
  trace: Message[] = []
  history = new Map<Protocol, Execution>()
  private source?: string
  private count = document.createElement('span')
  private runtime = document.createElement('span')
  private result = document.createElement('div')
  remove = document.createElement('button')

  constructor(
    readonly id: string,
    code: string,
    book: NotebookView,
  ) {
    this.node.className = 'codeCell'
    const rail = document.createElement('div')
    rail.className = 'cellRail'
    this.count.className = 'execCount'
    const run = document.createElement('button')
    run.title = tr('このセルを実行', 'Run this cell')
    run.append(createElement(Play, { width: 14, height: 14 }))
    run.onclick = () => {
      book.select(this)
      book.actions.run()
    }
    rail.append(this.count, run)
    this.remove.className = 'removeCell'
    this.remove.title = tr('セルを削除', 'Delete cell')
    this.remove.append(createElement(Trash2, { width: 14, height: 14 }))
    this.remove.onclick = (e) => {
      e.stopPropagation()
      book.remove(this)
    }
    const body = document.createElement('div')
    body.className = 'cellBody'
    this.editor = makeEditor(
      body,
      code,
      () => {
        book.select(this)
        book.actions.run()
      },
      () => this.edited(),
    )
    this.runtime.className = 'elapsed'
    this.result.className = 'result'
    this.result.setAttribute('aria-live', 'polite')
    const output = document.createElement('div')
    output.className = 'cellOutput'
    output.append(this.result, this.runtime)
    this.node.append(rail, body, output, this.remove)
    this.node.addEventListener('focusin', (e) => {
      if (e.target !== this.remove) book.select(this)
    })
    this.node.onclick = () => book.select(this)
    this.reset()
  }

  draft() {
    return { id: this.id, code: this.editor.state.doc.toString() }
  }
  edited() {
    const changed = this.source !== undefined && this.source !== this.draft().code
    this.node.classList.toggle('edited', changed)
    this.count.title = changed
      ? tr(
          '編集済み。出力と通信は前回実行時のものです。',
          'Edited. Output and messages are from the last run.',
        )
      : tr('実行番号', 'Execution count')
  }
  reset(running = false) {
    this.trace = []
    this.source = undefined
    this.count.textContent = running ? '[*]' : '[ ]'
    this.runtime.textContent = ''
    this.result.replaceChildren()
    this.edited()
  }
  show(data: CellOutput, trace: Message[], ms: number) {
    this.trace = trace
    this.source = data.source
    this.edited()
    const done = data.status !== 'busy'
    this.count.textContent = done ? '[' + data.count + ']' : '[*]'
    this.runtime.textContent = done ? ms.toFixed(1) + ' ms' : ''
    this.result.replaceChildren(
      ...data.lines.map((line) => {
        const span = document.createElement('span')
        span.className = line.kind
        span.textContent = line.text
        return span
      }),
    )
    if (!data.lines.length && done) this.result.textContent = tr('（出力なし）', '(no output)')
    this.result.scrollTop = this.result.scrollHeight
  }
}

export class NotebookView {
  active: CellView
  private cells: CellView[] = []
  protocol: Protocol = '5.0'
  private seq = 0
  private refocus = false

  constructor(
    private root: HTMLElement,
    code: string,
    readonly actions: Actions,
  ) {
    this.active = this.insert(0, code)
    this.insert(1, 'squares.select(&:odd?)')
    this.active.node.classList.add('activeCell')
  }
  private insert(i: number, code: string) {
    const cell = new CellView('cell-' + ++this.seq, code, this)
    this.root.insertBefore(cell.node, this.cells[i]?.node ?? null)
    this.cells.splice(i, 0, cell)
    return cell
  }
  select(cell: CellView) {
    if (this.root.inert) return
    this.active.node.classList.remove('activeCell')
    this.active = cell
    cell.node.classList.add('activeCell')
    this.actions.select(cell.trace)
  }
  activate(id: string) {
    this.select(this.cells.find((c) => c.id === id)!)
  }
  add() {
    const cell = this.insert(this.cells.indexOf(this.active) + 1, '')
    this.select(cell)
    cell.editor.focus()
    this.reveal()
  }
  remove(cell: CellView) {
    const i = this.cells.indexOf(cell)
    if (
      cell.draft().code &&
      !window.confirm(tr('このセルと出力を削除しますか？', 'Delete this cell and its output?'))
    )
      return
    this.actions.forget(cell.id)
    this.cells.splice(i, 1)
    cell.editor.destroy()
    cell.node.remove()
    if (!this.cells.length) this.insert(0, '')
    if (cell === this.active) this.select(this.cells[Math.min(i, this.cells.length - 1)])
  }
  drafts() {
    return this.cells.map((c) => c.draft())
  }
  lock(locked: boolean) {
    if (locked && !this.root.inert) this.refocus = this.active.editor.hasFocus
    this.root.inert = locked
    if (!locked && this.refocus && document.activeElement === document.body) this.active.editor.focus()
  }
  translate() {
    for (const cell of this.cells) {
      cell.node.querySelector('.cm-content')?.setAttribute('aria-label', tr('Ruby コード', 'Ruby code'))
      cell.node.querySelector<HTMLButtonElement>('.cellRail button')!.title = tr(
        'このセルを実行',
        'Run this cell',
      )
      cell.remove.title = tr('セルを削除', 'Delete cell')
      cell.edited()
      const data = cell.history.get(this.protocol)?.data
      if (data && data.status !== 'busy' && !data.lines.length)
        cell.node.querySelector('.result')!.textContent = tr('（出力なし）', '(no output)')
    }
  }
  switchTo(version: Protocol) {
    this.protocol = version
    for (const cell of this.cells) {
      const entry = cell.history.get(version)
      if (entry) cell.show(entry.data, entry.trace, entry.ms)
      else cell.reset()
    }
    this.reveal()
  }
  reset() {
    this.cells.forEach((c) => {
      c.history.delete(this.protocol)
      c.reset()
    })
  }
  start() {
    this.active.reset(true)
    this.reveal()
  }
  output(data: CellOutput, messages: Message[], ms: number) {
    const cell = this.cells.find((c) => c.id === data.id)!
    cell.history.set(this.protocol, { data, trace: messages, ms })
    cell.show(data, messages, ms)
    this.reveal()
  }
  updateDisplay(data: CellOutput) {
    const cell = this.cells.find((c) => c.id === data.id)
    const previous = cell?.history.get(this.protocol)
    if (!cell || !previous) return
    previous.data = data
    cell.show(data, previous.trace, previous.ms)
  }
  private reveal() {
    const cell = this.active.node.getBoundingClientRect()
    const pane = this.root.getBoundingClientRect()
    if (cell.bottom > pane.bottom - 8) this.root.scrollTop += cell.bottom - pane.bottom + 8
    else if (cell.top < pane.top + 8) this.root.scrollTop += cell.top - pane.top - 8
  }
}
