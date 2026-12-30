import { DefaultRubyVM } from '@ruby/wasm-wasi/dist/browser'
import wasmUrl from '@ruby/3.4-wasm-wasi/dist/ruby+stdlib.wasm?url'
import install from './load.rb?raw'

const files = import.meta.glob(
  ['../vendor/**/*.rb', './omq.rb', './frontend.rb', './upgrade.rb', './kernel.rb'],
  {
    eager: true,
    query: '?raw',
    import: 'default',
  },
)

function fail(error: unknown) {
  self.postMessage({ error: String(error) })
}

async function boot() {
  const response = await fetch(wasmUrl)
  if (!response.ok) throw new Error('Ruby Wasm HTTP ' + response.status)
  const module = await WebAssembly.compile(await response.arrayBuffer())
  const { vm } = await DefaultRubyVM(module, { consolePrint: false })
  const toRuby = (data: unknown) => vm.wrap(JSON.stringify(data)).call('to_s')
  const sources = Object.fromEntries(
    Object.entries(files).map(([key, value]) => [key.replace(/^(\.\.\/vendor\/|\.\/)/, ''), value]),
  )
  vm.eval(install)
  const protocol = self.name === 'notebook-5.5' ? '5.5' : '5.0'
  const versions = vm.eval('self').call('install', toRuby(sources), vm.wrap(protocol).call('to_s')).toString()
  const notebook = vm.eval('Notebook')
  const lab = vm.eval('QueueLab')
  self.onmessage = ({ data }) => {
    if (data.upgrade) {
      try {
        self.postMessage({
          id: data.id,
          runs: JSON.parse(notebook.call('compare', toRuby(data.upgrade)).toString()),
        })
      } catch (error) {
        fail(error)
      }
      return
    }
    if (data.lab) {
      try {
        self.postMessage({ lab: JSON.parse(lab.call('exchange', toRuby(data.lab)).toString()) })
      } catch (error) {
        self.postMessage({ labError: String(error) })
      }
      return
    }
    try {
      const result = notebook.call('exchange', toRuby(data)).toString()
      if (result.length > 4_000_000) throw new Error('Output too large / 出力が大きすぎます。')
      self.postMessage(JSON.parse(result))
    } catch (error) {
      fail(error)
    }
  }
  self.postMessage({
    versions: JSON.parse(versions),
    topology: JSON.parse(notebook.call('topology').toString()),
  })
}
boot().catch(fail)
