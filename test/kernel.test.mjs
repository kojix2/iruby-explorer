import { DefaultRubyVM } from '@ruby/wasm-wasi/dist/browser'
import fs from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const { vm } = await DefaultRubyVM(
  await WebAssembly.compile(fs.readFileSync('node_modules/@ruby/3.4-wasm-wasi/dist/ruby+stdlib.wasm')),
)
const files = Object.fromEntries(
  fs
    .globSync(['vendor/**/*.rb', 'src/{omq,kernel,frontend,upgrade}.rb'])
    .map((p) => [p.slice(p.indexOf('/') + 1), fs.readFileSync(p, 'utf8')]),
)
const toRuby = (obj) => vm.wrap(JSON.stringify(obj)).call('to_s')
vm.eval(fs.readFileSync('src/load.rb', 'utf8'))
vm.eval('self').call('install', toRuby(files))
const notebook = vm.eval('Notebook')
const exchange = (obj) => JSON.parse(notebook.call('exchange', toRuby(obj)).toString())
function execute(code) {
  return exchange({ type: 'execute_request', code }).events
}
const content = (e) => JSON.parse(e.frames.at(-1))
const header = (e) => JSON.parse(e.frames[3])
const type = (e) => header(e).msg_type
const types = (events) => events.map(type)
const payload = (events, t) => content(events.find((e) => type(e) === t))

test('Ruby → IRuby → OMQ, multipart frames and correlated replies', () => {
  const events = execute('numbers = [1,2,3]; puts "こんにちは"; numbers.sum')
  assert.deepEqual(types(events), [
    'execute_request',
    'status',
    'execute_input',
    'stream',
    'execute_result',
    'execute_reply',
    'status',
  ])
  assert.deepEqual(
    events.map((e) => e.channel),
    ['shell', 'iopub', 'iopub', 'iopub', 'iopub', 'shell', 'iopub'],
  )
  assert.equal(content(events[1]).execution_state, 'busy')
  assert.equal(content(events.at(-1)).execution_state, 'idle')
  assert.equal(content(events[3]).text, 'こんにちは\n')
  assert.equal(content(events[4]).data['text/plain'], '6')
  assert.equal(new Set(events.map((e) => header(e).msg_id)).size, 7)
  for (const [i, e] of events.entries()) {
    assert.deepEqual(e.frames.slice(1, 3), ['<IDS|MSG>', ''])
    assert.equal(e.inbound, i === 0)
    if (i) assert.deepEqual(JSON.parse(e.frames[4]), header(events[0]))
    assert.ok(e.calls.some((c) => c.name === 'OMQ::Transport::Inproc::Pipe#send_message'))
    for (const c of e.calls) assert.ok(files[c.path].split('\n')[c.line - 1].includes('def '), c.name)
  }
  assert.ok(events[3].calls.some((c) => c.name === 'IRuby::OStream#puts'))
})
test('binding, history and nil', () => {
  assert.equal(payload(execute('numbers.sum + _'), 'execute_result').data['text/plain'], '12')
  assert.equal(payload(execute('_o1'), 'execute_result').data['text/plain'], '6')
  assert.ok(!types(execute('puts :done')).includes('execute_result'))
})
test('exceptions and recovery', () => {
  for (const [code, name] of [
    ['1/0', 'ZeroDivisionError'],
    ['[1,', 'SyntaxError'],
  ]) {
    const events = execute(code)
    assert.equal(payload(events, 'error').ename, name)
    assert.equal(payload(events, 'execute_reply').status, 'error')
    assert.equal(content(events.at(-1)).execution_state, 'idle')
  }
  assert.equal(payload(execute('40+2'), 'execute_result').data['text/plain'], '42')
})
test('stdin uses a suspended fiber and preserves request identity', () => {
  const a = exchange({ type: 'execute_request', code: 'IRuby.input("入力") + IRuby.input("次")' })
  assert.ok(a.waiting)
  const b = exchange({ type: 'input_reply', value: '日本' })
  assert.ok(b.waiting)
  const c = exchange({ type: 'input_reply', value: '語' })
  assert.ok(!c.waiting)
  assert.equal(type(a.events.at(-1)), 'input_request')
  assert.equal(b.events[0].channel, 'stdin')
  assert.equal(a.events.at(-1).delivery.rule, 'strip')
  assert.equal(b.events[0].delivery.rule, 'prepend')
  assert.deepEqual(JSON.parse(b.events[0].frames[4]), header(a.events.at(-1)))
  assert.equal(payload(c.events, 'execute_result').data['text/plain'], '"日本語"')
  assert.deepEqual(JSON.parse(c.events.at(-1).frames[4]), header(a.events[0]))
})
test('display, clear_output, stderr and comm', () => {
  const events = execute('IRuby.display(7); IRuby.clear_output; warn "stderr"; IRuby.html("<i>html</i>")')
  assert.equal(payload(events, 'display_data').data['text/plain'], '7')
  assert.ok(types(events).includes('clear_output'))
  assert.equal(payload(events, 'stream').name, 'stderr')
  assert.equal(payload(events, 'execute_result').data['text/html'], '<i>html</i>')
  assert.deepEqual(
    types(execute('c=IRuby::Comm.new("abc"); c.open; c.send(x: 1); c.close; nil')).slice(3, 6),
    ['comm_open', 'comm_msg', 'comm_close'],
  )
})
test('kernel trace separates frontend calls, nesting and message boundaries', () => {
  const events = execute('puts "a"; puts "b"; 123')
  const calls = (t) => events.find((e) => type(e) === t).calls
  const edges = events
    .flatMap((e) => e.calls)
    .filter((c) => c.caller)
    .map((c) => c.caller + '→' + c.component)
  assert.ok(edges.includes('Kernel→Session'))
  assert.ok(edges.includes('Kernel→EventManager'))
  assert.ok(edges.includes('Kernel→Backend'))
  assert.ok(edges.includes('Backend→OStream'))
  assert.ok(edges.includes('OStream→Session'))
  assert.ok(edges.includes('Kernel→Display'))
  assert.ok(calls('execute_request').every((c) => !c.name.includes('SessionSerialize') || !c.component))
  assert.equal(calls('execute_result').find((c) => c.component === 'Display').caller, 'Kernel')
  assert.equal(
    events.filter(
      (e) => type(e) === 'stream' && e.calls.some((c) => c.caller === 'Backend' && c.component === 'OStream'),
    ).length,
    2,
  )
  const fail = execute('1 / 0')
  assert.ok(fail.every((e) => e.calls.every((c) => c.component !== 'Display')))
  assert.equal(execute('42')[0].calls.find((c) => c.name === 'IRuby::Kernel#dispatch').caller, undefined)
})
test('preserves active kernel trace across a suspended input fiber', () => {
  const a = execute('IRuby.input("name"); IRuby.display(123); 9')
  assert.ok(a.at(-1).calls.some((c) => c.caller === 'Backend' && c.component === 'Session'))
  const b = exchange({ type: 'input_reply', value: 'ruby' }).events
  const display = b.find((e) => type(e) === 'display_data')
  assert.ok(display.calls.some((c) => c.caller === 'Backend' && c.component === 'Display'))
  assert.ok(display.calls.some((c) => c.caller === 'Display' && c.component === 'Session'))
})

test('records real socket pairs and delivery transformations in the Wasm pipe', () => {
  const topology = JSON.parse(notebook.call('topology').toString())
  assert.deepEqual(Object.keys(topology), ['shell', 'iopub', 'stdin', 'control', 'hb'])
  const events = execute('puts "hello"; 42')
  for (const event of events) {
    const { delivery: d, channel, inbound, calls } = event
    const { endpoint, client, server } = topology[channel]
    assert.equal(d.endpoint, endpoint)
    assert.deepEqual([d.sender, d.receiver], inbound ? [client, server] : [server, client])
    assert.equal(d.accepted, true)
    assert.deepEqual([d.before, d.queued, d.remaining], [0, 1, 0])
    assert.deepEqual(
      calls.filter((c) => c.name.startsWith('OMQ::WasmEngine#')).map((c) => c.name.split('#')[1]),
      ['enqueue_send', 'route', 'enqueue', 'dequeue_recv'],
    )
    if (channel === 'shell') {
      assert.equal(d.identity, 'notebook')
      assert.deepEqual([d.rule, d.sent, d.received], inbound ? ['prepend', 6, 7] : ['strip', 7, 6])
    } else {
      assert.deepEqual([d.rule, d.sent, d.received], ['subscribe', 7, 7])
      assert.deepEqual(d.prefixes, [''])
      assert.equal(d.topic, event.frames[0])
    }
  }
  assert.equal(events[3].delivery.topic, 'stream.stdout')
})

test('separate PUB/SUB experiment filters by prefix and preserves FIFO across subscription changes', () => {
  const lab = vm.eval('QueueLab')
  const action = (op, params = {}) => JSON.parse(lab.call('exchange', toRuby({ op, ...params })).toString())
  assert.deepEqual(action('state').topics, [])
  action('subscribe', { prefix: 'stream' })
  assert.equal(action('send', { topic: 'status' }).delivery.accepted, false)
  assert.deepEqual(action('send', { topic: 'stream.stdout' }).topics, ['stream.stdout'])
  assert.equal(action('send', { topic: 'stream.stderr' }).delivery.queued, 2)
  action('subscribe', { prefix: 'status' })
  assert.equal(action('send', { topic: 'stream.stdout' }).delivery.accepted, false)
  assert.deepEqual(action('send', { topic: 'status' }).topics, ['stream.stdout', 'stream.stderr', 'status'])
  assert.equal(action('receive').received, 'stream.stdout')
  const notebookEvents = execute('puts "independent"')
  assert.equal(notebookEvents[3].delivery.queued, 1)
  assert.deepEqual(action('state').topics, ['stream.stderr', 'status'])
  assert.equal(action('receive').received, 'stream.stderr')
  assert.deepEqual(action('reset').topics, [])
  assert.equal(action('state').prefix, '')
})

test('Ruby frontend sequences cells, resumes stdin and exports code and outputs', () => {
  const cells = [
    { id: 'first', code: 'base = 9; puts "ready"; base' },
    { id: 'blank', code: '  ' },
    { id: 'second', code: 'base + IRuby.input("加算").to_i' },
    { id: 'third', code: 'IRuby.display(base); nil' },
  ]
  const a = exchange({ type: 'run_all', cells })
  assert.equal(a.cell.id, 'first')
  assert.equal(a.cell.status, 'ok')
  assert.deepEqual(a.cell.lines, [
    { kind: 'stdout', text: 'ready\n' },
    { kind: 'value', text: '9\n' },
  ])
  assert.equal(a.next_id, 'second')
  assert.ok(a.events[0].calls.some((c) => c.name === 'NotebookFrontend#request'))
  assert.ok(a.events[3].calls.some((c) => c.name === 'NotebookFrontend::Cell#apply'))
  const b = exchange({ type: 'next_cell' })
  assert.ok(b.waiting)
  assert.equal(b.prompt, '加算')
  assert.equal(b.cell.status, 'busy')
  const c = exchange({ type: 'input_reply', value: '3' })
  assert.equal(c.cell.count, a.cell.count + 1)
  assert.equal(c.cell.id, b.cell.id)
  assert.equal(c.cell.lines[0].text, '12\n')
  assert.equal(c.next_id, 'third')
  const d = exchange({ type: 'next_cell' })
  assert.equal(d.next_id, null)
  assert.equal(d.cell.lines[0].text, '9\n')
  const nb = exchange({ type: 'export', cells }).notebook
  assert.deepEqual(
    nb.cells.map((c) => c.execution_count),
    [a.cell.count, null, c.cell.count, d.cell.count],
  )
  assert.deepEqual(
    nb.cells.flatMap((c) => c.outputs.map((o) => o.output_type)),
    ['stream', 'execute_result', 'execute_result', 'display_data'],
  )
  assert.deepEqual(nb.cells[2].outputs[0].data, { 'text/plain': '12' })
  cells[2].code = 'changed'
  assert.deepEqual(exchange({ type: 'export', cells }).notebook.cells[2].outputs, [])
  exchange({ type: 'forget', id: 'first' })
  assert.deepEqual(exchange({ type: 'export', cells }).notebook.cells[0].outputs, [])
})

test('Ruby frontend clears only on next output when requested and stops batch on failure', () => {
  const run = (code) => exchange({ type: 'execute_request', id: 'x', code }).cell.lines.map((l) => l.text)
  assert.deepEqual(run('puts "a"; IRuby.clear_output(true); nil'), ['a\n'])
  assert.deepEqual(run('puts "a"; IRuby.clear_output(true); 15'), ['15\n'])
  assert.deepEqual(run('puts "a"; IRuby.clear_output; nil'), [])
  const cells = [
    { id: 'bad', code: '1/0' },
    { id: 'skip', code: '10' },
  ]
  const result = exchange({ type: 'run_all', cells })
  assert.equal(result.next_id, null)
  assert.equal(result.cell.status, 'error')
  assert.equal(result.cell.lines[0].kind, 'error')
  const [bad, skip] = exchange({ type: 'export', cells }).notebook.cells
  assert.equal(bad.outputs[0].ename, 'ZeroDivisionError')
  assert.equal(skip.execution_count, null)
})

test('kernel info, completeness, heartbeat and control', () => {
  const info = exchange({ type: 'kernel_info_request' })
  assert.match(payload(info.events, 'kernel_info_reply').banner, /omq/)
  assert.equal(
    payload(exchange({ type: 'is_complete_request', code: 'if true' }).events, 'is_complete_reply').status,
    'unknown',
  )
  const hb = exchange({ type: 'heartbeat' })
  assert.deepEqual(
    hb.events.map((e) => e.frames),
    [['ping'], ['ping']],
  )
  assert.ok(hb.events.every((e) => e.channel === 'hb'))
  assert.deepEqual(
    hb.events.map(({ delivery: d }) => [d.sender, d.receiver, d.rule, d.received, d.remaining]),
    [
      ['REQ', 'REP', 'direct', 1, 0],
      ['REP', 'REQ', 'direct', 1, 0],
    ],
  )
  const stop = exchange({ type: 'shutdown_request' })
  assert.deepEqual(types(stop.events), ['shutdown_request', 'shutdown_reply'])
  assert.ok(stop.events.every((e) => e.channel === 'control'))
  assert.deepEqual(
    stop.events.map((e) => e.delivery.rule),
    ['prepend', 'strip'],
  )
  assert.deepEqual(content(stop.events[1]), { status: 'ok', restart: true })
})

vm.eval("require 'upgrade'")
const compare = (name, option) => JSON.parse(notebook.call('compare', toRuby({ name, option })).toString())
test('5.0 audit compares actual header dates, versions and optional feature declarations', () => {
  const [before, after] = compare('info')
  for (const [run, version] of [
    [before, '5.0'],
    [after, '5.5'],
  ]) {
    const [request, ...responses] = run.events
    assert.equal(header(request).version, '5.5')
    assert.ok(
      responses.every((r) => header(r).version === version && Number.isFinite(Date.parse(header(r).date))),
    )
    assert.equal(payload(responses, 'kernel_info_reply').protocol_version, version)
    for (const r of responses) assert.deepEqual(JSON.parse(r.frames[4]), header(request))
  }
  assert.deepEqual(payload(after.events, 'kernel_info_reply').supported_features, [])
  assert.equal(payload(before.events, 'kernel_info_reply').supported_features, undefined)
})
test('5.1 comm discovery and transient display replacement', () => {
  for (const option of ['plot', 'all']) {
    const [a, b] = compare('comm', option)
    assert.deepEqual(types(a.events), ['comm_info_request', 'error'])
    const entries = payload(b.events, 'comm_info_reply').comms
    assert.deepEqual(
      Object.values(entries)
        .map((e) => e.target_name)
        .sort(),
      option === 'all' ? ['plot', 'table'] : ['plot'],
    )
  }
  const [a, b] = compare('display')
  assert.equal(a.cell.lines.length, 2)
  assert.equal(b.cell.lines.length, 1)
  assert.equal(b.cell.lines[0].text, '"100%"\n')
  assert.deepEqual(
    payload(b.events, 'display_data').transient,
    payload(b.events, 'update_display_data').transient,
  )
  const exported = exchange({ type: 'export', cells: [{ id: b.cell.id, code: b.cell.source }] }).notebook
    .cells[0].outputs
  assert.equal(exported[0].transient, undefined)
  assert.equal(exported[0].data['text/plain'], '"100%"')
})
test('5.2 completion uses code points and excludes the suffix on both input variants', () => {
  for (const option of ['emoji', 'ascii']) {
    const [a, b] = compare('cursor', option)
    const { code, cursor_pos } = content(b.events[0])
    assert.equal(cursor_pos, 8)
    assert.equal(code.indexOf(' +'), option === 'emoji' ? 9 : 8)
    assert.equal(payload(a.events, 'complete_reply').cursor_start, 11)
    assert.deepEqual(payload(b.events, 'complete_reply'), {
      status: 'ok',
      metadata: {},
      matches: ['squares'],
      cursor_start: 5,
      cursor_end: 8,
    })
  }
})
test('5.3 interrupt keeps concurrent shell and control parents separate', () => {
  const [a, b] = compare('interrupt')
  assert.equal(payload(a.events, 'execute_reply').status, 'ok')
  assert.equal(payload(b.events, 'error').ename, 'Interrupt')
  assert.equal(payload(b.events, 'execute_reply').status, 'error')
  assert.equal(payload(b.events, 'interrupt_reply').status, 'ok')
  assert.equal(b.cell.lines.length, 2)
  const [exec, ctrl] = b.events.filter((e) => e.inbound)
  const matching = (req) => b.events.filter((e) => JSON.parse(e.frames[4]).msg_id === header(req).msg_id)
  assert.deepEqual(types(matching(ctrl)), ['status', 'interrupt_reply', 'status'])
  assert.deepEqual(types(matching(exec)), [
    'status',
    'execute_input',
    'stream',
    'error',
    'execute_reply',
    'status',
  ])
})
test('5.4 shutdown and 5.5 second kernel_info path on control', () => {
  const [legacy, current] = compare('shutdown')
  assert.equal(legacy.events[0].channel, 'shell')
  assert.deepEqual(
    current.events.map((e) => e.channel),
    ['control', 'control'],
  )
  assert.deepEqual(payload(current.events, 'shutdown_reply'), { restart: true, status: 'ok' })
  const [a, b] = compare('control')
  assert.equal(a.events.at(-1).inbound, true)
  const [shell, ctrl] = b.events.filter((e) => type(e) === 'kernel_info_reply')
  assert.equal(ctrl.channel, 'control')
  assert.deepEqual(content(shell), content(ctrl))
  const request = b.events.find((e) => e.channel === 'control')
  assert.deepEqual(JSON.parse(ctrl.frames[4]), header(request))
  assert.notDeepEqual(JSON.parse(shell.frames[4]), header(request))
})
test('5.5 XPUB receives SUB prefix before sending a parentless welcome, isolation on reset', () => {
  const [a, b] = compare('welcome')
  assert.equal(a.topology.iopub.server, 'PUB')
  assert.equal(b.topology.iopub.server, 'XPUB')
  const [subscription, welcome] = b.events
  assert.equal(subscription.delivery.receiver, 'XPUB')
  assert.deepEqual(subscription.frames, ['\x01'])
  assert.equal(type(welcome), 'iopub_welcome')
  assert.deepEqual(JSON.parse(welcome.frames[4]), {})
  assert.deepEqual(content(welcome), { subscription: '' })
  assert.equal(b.welcomed, true)
  assert.equal(compare('info')[0].topology.iopub.server, 'PUB')
})
test('5.5 control probe during a suspended execute preserves parent IDs and resumes the cell', () => {
  const [, trial] = compare('control', 'busy')
  const messages = trial.events
  const ctrl = messages.find((e) => e.channel === 'control')
  const exec = messages.find((e) => type(e) === 'execute_request')
  const matching = (req) => messages.filter((e) => JSON.parse(e.frames[4]).msg_id === header(req).msg_id)
  assert.deepEqual(types(matching(ctrl)), ['status', 'kernel_info_reply', 'status'])
  assert.deepEqual(types(matching(exec)), [
    'status',
    'execute_input',
    'stream',
    'execute_result',
    'execute_reply',
    'status',
  ])
  assert.equal(trial.cell.lines.at(-1).text, '42\n')
})

async function runtime(version) {
  const { vm } = await DefaultRubyVM(
    await WebAssembly.compile(fs.readFileSync('node_modules/@ruby/3.4-wasm-wasi/dist/ruby+stdlib.wasm')),
  )
  const str = (s) => vm.wrap(s).call('to_s')
  vm.eval(fs.readFileSync('src/load.rb', 'utf8'))
  const ready = JSON.parse(
    vm
      .eval('self')
      .call('install', str(JSON.stringify(files)), str(version))
      .toString(),
  )
  const kernel = vm.eval('Notebook')
  const request = (data) => JSON.parse(kernel.call('exchange', str(JSON.stringify(data))).toString())
  return { ready, request, execute: (code, id = 'first') => request({ type: 'execute_request', code, id }) }
}

test('independent Notebook sessions run identical cells with versioned headers and actual PUB/XPUB', async () => {
  const classic = await runtime('5.0')
  const modern = await runtime('5.5')
  const code = 'IRuby.display_progress(25); IRuby.display_progress(100, update: true)'
  assert.equal(modern.ready.startup[0].frames[0], '\x01')
  assert.equal(type(modern.ready.startup[1]), 'iopub_welcome')
  assert.equal(type(classic.ready.startup[0]), 'kernel_info_request')
  for (const [book, v, socket, n] of [
    [classic, '5.0', 'PUB', 2],
    [modern, '5.5', 'XPUB', 1],
  ]) {
    const { events, cell } = book.execute(code)
    assert.ok(events.every((e) => header(e).version === v))
    assert.ok(events.filter((e) => e.channel === 'iopub').every((e) => e.delivery.sender === socket))
    assert.equal(cell.count, 1)
    assert.equal(cell.lines.length, n)
    assert.equal(
      payload(
        book.ready.startup.filter((e) => e.frames.length > 1),
        'kernel_info_reply',
      ).protocol_version,
      v,
    )
  }
  classic.execute('x=123')
  modern.execute('x=456')
  assert.equal(classic.execute('x').cell.lines[0].text, '123\n')
  assert.equal(modern.execute('x').cell.lines[0].text, '456\n')
  assert.equal(classic.request({ type: 'control_info' }).events.length, 1)
  const c = modern.request({ type: 'control_info' })
  assert.deepEqual(types(c.events), ['kernel_info_request', 'status', 'kernel_info_reply', 'status'])
  assert.deepEqual(payload(c.events, 'kernel_info_reply').supported_features, [])
  const shell = modern.request({ type: 'kernel_info_request' })
  assert.deepEqual(payload(c.events, 'kernel_info_reply'), payload(shell.events, 'kernel_info_reply'))
})

test('5.5 integrated Notebook updates other cells, completes live names and queries live Comms', async () => {
  const { execute, request } = await runtime('5.5')
  const code = 'IRuby.display_progress(1,id:"n")'
  execute(code)
  execute('IRuby.display_progress(2,id:"m")', 'second')
  const update = execute('IRuby.display_progress(3,update:true,id:"n")', 'third')
  assert.deepEqual(
    update.updates.map((c) => c.id),
    ['first'],
  )
  assert.equal(update.updates[0].lines[0].text, '3\n')
  const nb = request({ type: 'export', cells: [{ id: 'first', code }] }).notebook
  assert.equal(nb.cells[0].outputs[0].data['text/plain'], '3')
  assert.ok(!('transient' in nb.cells[0].outputs[0]))
  execute('squares = 123; c=IRuby::Comm.new("plot"); c.open; nil')
  const comms = () =>
    Object.values(payload(request({ type: 'comm_info_request' }).events, 'comm_info_reply').comms)
  assert.deepEqual(comms(), [{ target_name: 'plot' }])
  execute('c.close')
  assert.deepEqual(comms(), [])
  const comp = payload(
    request({ type: 'complete_request', code: '"💎"; squ + 1', cursor: 8 }).events,
    'complete_reply',
  )
  assert.deepEqual([comp.cursor_start, comp.cursor_end, comp.matches], [5, 8, ['squares']])
})

test('5.5 Notebook interrupts suspended input or execution and recovers without reboot', async () => {
  const { request, execute } = await runtime('5.5')
  const a = execute('x=12; IRuby.checkpoint; x*2')
  assert.ok(a.waiting)
  const c = request({ type: 'control_info' })
  assert.ok(c.waiting)
  assert.deepEqual(JSON.parse(c.events[2].frames[4]), header(c.events[0]))
  const resumed = request({ type: 'resume' })
  assert.equal(resumed.cell.lines[0].text, '24\n')
  assert.deepEqual(JSON.parse(resumed.events[0].frames[4]), header(a.events[0]))
  const b = request({
    type: 'run_all',
    cells: [
      { id: 'a', code: 'IRuby.input("Stop")' },
      { id: 'b', code: 'x=42' },
    ],
  })
  assert.equal(b.prompt, 'Stop')
  const stopped = request({ type: 'interrupt_request' })
  assert.equal(stopped.next_id, null)
  assert.equal(stopped.waiting, false)
  assert.equal(stopped.prompt, null)
  assert.equal(stopped.cell.status, 'error')
  assert.equal(payload(stopped.events, 'interrupt_reply').status, 'ok')
  assert.equal(execute('x').cell.lines[0].text, '12\n')
  assert.equal(payload(request({ type: 'shutdown_request' }).events, 'shutdown_reply').status, 'ok')
})
