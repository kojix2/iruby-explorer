export type Language = 'ja' | 'en'
export let language: Language = localStorage.getItem('iruby.language') === 'en' ? 'en' : 'ja'
export const tr = (ja: string, en: string) => (language === 'en' ? en : ja)

// Refresh shared label tables in dependency order without replacing their references.
const refresh: Array<() => void> = []
export function localized<T extends object>(build: () => T): T {
  const table = build()
  refresh.push(() => Object.assign(table, build()))
  return table
}

// Only bind text and attributes in the original HTML shell. Runtime output,
// Ruby source, protocol data and user input are never scanned for translation.
const labels: Record<string, string> = {
  '5.5 移行ラボ': '5.5 Lab',
  実行環境の詳細: 'Runtime details',
  起動中: 'Starting',
  使い方: 'Guide',
  ダークモード: 'Dark mode',
  移行の実験: 'Migration experiments',
  再実験: 'Retry',
  実験条件: 'Experiment settings',
  表示する通信を選択: 'Select trace',
  設計と実装: 'Design & code',
  公式仕様: 'Spec',
  次へ: 'Next',
  サンプル: 'Examples',
  サンプルを選択: 'Choose an example',
  'Notebook を保存 (.ipynb)': 'Save notebook (.ipynb)',
  カーネルを再起動: 'Restart kernel',
  'IRuby 5.0 宣言のカーネル': 'Original IRuby kernel (5.0)',
  '5.5 試作カーネル': '5.5 prototype kernel',
  '5.5 試作': '5.5 Trial',
  通信を試す: 'Probes',
  接続ログ: 'Connection log',
  'カーネル情報 · Shell': 'Kernel info · Shell',
  'カーネル情報 · Control': 'Kernel info · Control',
  'Comm 一覧': 'List comms',
  カーソル位置で補完: 'Complete at cursor',
  比較: 'Compare',
  コードセル: 'Code cells',
  'Control 照会': 'Query Control',
  再開: 'Resume',
  割り込み: 'Interrupt',
  送信: 'Send',
  '選択したセルを実行 (Shift + Enter)': 'Run selected cell (Shift + Enter)',
  実行: 'Run',
  選択したセルの下に追加: 'Insert a cell below',
  セル: 'Cell',
  上から順に実行: 'Run cells from the top',
  すべて実行: 'Run all',
  表示の切り替え: 'View',
  通信フロー: 'Flow',
  'OMQ 内部': 'OMQ',
  カーネル内部: 'Kernel',
  チャネルについて: 'About channels',
  キュー実験: 'Queue lab',
  'OMQ 内部の見方': 'Reading the OMQ view',
  カーネル内部の見方: 'Reading the kernel view',
  通信フローを拡大: 'Expand diagram',
  'OMQ 内部を表示': 'Explore OMQ',
  内部を見る: 'Explore',
  カーネル内部を表示: 'Explore the kernel',
  配送の段階: 'Delivery phases',
  'OMQ のコードを見る': 'View OMQ source',
  メソッドのコードを見る: 'View method source',
  前のメッセージ: 'Previous message',
  再生: 'Play',
  次のメッセージ: 'Next message',
  再生位置: 'Playback position',
  再生速度: 'Playback speed',
  メッセージログ: 'Message log',
  チャネルで絞り込み: 'Filter by channel',
  'ログを JSON で保存': 'Save log as JSON',
  チャネル: 'Channel',
  方向: 'Dir.',
  メッセージタイプ: 'Message type',
  内容: 'Content',
  メッセージ詳細: 'Details',
  フレーム: 'Frames',
  処理: 'Calls',
  コピー: 'Copy',
  閉じる: 'Close',
}
const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
while (walker.nextNode()) {
  const node = walker.currentNode
  const original = node.nodeValue!
  const key = original.trim()
  if (Object.hasOwn(labels, key))
    refresh.push(() => {
      node.nodeValue = original.replace(key, tr(key, labels[key]))
    })
}
for (const node of document.querySelectorAll('[title],[aria-label]')) {
  for (const attr of ['title', 'aria-label']) {
    const key = node.getAttribute(attr)
    if (key && Object.hasOwn(labels, key)) refresh.push(() => node.setAttribute(attr, tr(key, labels[key])))
  }
}

export function applyLanguage(next: Language) {
  language = next
  document.documentElement.lang = language
  for (const update of refresh) update()
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-lang]')) {
    button.setAttribute('aria-pressed', String(button.dataset.lang === language))
  }
}
applyLanguage(language)
