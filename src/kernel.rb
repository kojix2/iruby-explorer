require 'json'
require 'stringio'
require 'omq'
%w[version logger event_manager session kernel backend ostream display formatter utils comm].each do |file|
  require "iruby/#{file}"
end

require 'frontend'

IRuby.logger = Logger.new(nil)

# No terminal, IRB or io-console in WASI. Retain the History prepend and
# one binding per kernel, including _, _i, _o1 etc.
class IRuby::PlainBackend
  def initialize
    @eval_path = '(iruby)'
    @main = TOPLEVEL_BINDING.eval('self').dup
    init_main_object(@main)
    @context = @main.instance_eval('binding', @eval_path)
  end

  def eval_binding = @context
  def eval(code, store_history) = @context.eval(code, @eval_path, 1)
end

# Only handle the built-in text formats. No host mime database.
module IRuby::Display
  def self.ascii?(mime)
    mime.start_with?('text/') || %w[application/json application/javascript image/svg+xml].include?(mime)
  end
end

class IRuby::Session
  def setup_heartbeat
    @hb_socket, = adapter.make_rep_socket(config['transport'], config['ip'], config['hb_port'])
  end

  def echo
    adapter.heartbeat_loop(@hb_socket)
  end

  def request_input(prompt)
    frames = serialize(@last_recvd_msg[:idents], make_header(:input_request), {prompt: prompt, password: false})
    adapter.send(@stdin_socket, frames)
    Fiber.yield
    recv_input
  end
end

module IRuby
  def self.input(prompt = 'Input')
    Kernel.instance.session.request_input(prompt)
  end
end

# The frontend observes actual deliveries. Keep the kernel-side routing
# envelope for inspection, including the identity removed by a ROUTER.
module ObserveHeartbeat
  def receive(...)
    super.tap { |parts| Notebook.record(self, parts, true) if parts }
  end
end
OMQ::REP.prepend(ObserveHeartbeat)

module ObserveAdapter
  def send(socket, frames)
    super
    Notebook.receive(socket, frames)
  end

  def recv(socket)
    super.tap { |frames| Notebook.record(socket, frames, true) if frames }
  end
end
IRuby::SessionAdapter::OmqAdapter.prepend(ObserveAdapter)

module Notebook
  extend self
  PORTS = {shell: 1, iopub: 2, stdin: 3, control: 4, hb: 5}

  def boot
    @task = nil
    config = {'transport'=>'inproc', 'ip'=>'lab', 'key'=>''}
    PORTS.each { |key, port| config["#{key}_port"] = port }
    File.write('/kernel.json', config.to_json)
    @kernel = IRuby::Kernel.new('/kernel.json', 'omq')
    @frontend = NotebookFrontend.new(PORTS)
    @clients = @frontend.clients
    @events = []
    @calls = []
    @trace = TracePoint.new(:call, :return) { |tp| trace_call(tp) }
    {ruby: RUBY_VERSION, iruby: IRuby::VERSION, omq: OMQ::VERSION}.to_json
  end

  # Each batch ends at an actual delivery. Exclude Ruby stdlib and the
  # user's code, while retaining IRuby events, serialization and transport.
  WATCH = %i[submit request apply dispatch send_status execute_request eval trigger stop_running echo
             kernel_info_request info_content control_info around_control control_state interrupt_request welcome display_progress
             comm_info_request complete_request complete is_complete_request error_content request_input
             recv_input puts write printf session_send display clear_output open close
             send receive recv recv_control send_control heartbeat_loop
             serialize_frames unserialize enqueue_send send_message route enqueue dequeue_recv].freeze

  # These labels correspond to the nodes in the kernel view. Session's
  # serialization and socket adapter are shown within the Session node.
  COMPONENTS = {
    'Upgrade::KernelInfo'=>'Kernel', 'Upgrade::Discovery'=>'Kernel', 'Upgrade::Progress'=>'Display',
    'Upgrade::Interruptible'=>'Kernel', 'Upgrade::Completion'=>'Kernel', 'Upgrade::Locals'=>'Backend',
    'Upgrade::Welcome'=>'Session', 'Upgrade::Control'=>'Session',
    'IRuby::Kernel' => 'Kernel', 'IRuby::Session' => 'Session',
    'IRuby::SessionSerialize' => 'Session', 'IRuby::SessionAdapter::OmqAdapter' => 'Session',
    'IRuby::History' => 'Backend', 'IRuby::PlainBackend' => 'Backend',
    'IRuby::OStream' => 'OStream', 'IRuby::Display' => 'Display', 'IRuby::Utils' => 'Display',
    'IRuby::EventManager' => 'EventManager', 'IRuby::Comm' => 'Comm'
  }.freeze

  def trace_call(tp)
    return unless WATCH.include?(tp.method_id) && tp.path.start_with?('/lab/')
    owner = tp.defined_class.to_s.sub(/\A#<Class:(.*)>\z/, '\1')
    return if owner.start_with?('Observe')

    # The notebook also includes SessionSerialize. Only the kernel side
    # belongs in this graph. Thread#[] is fiber-local and survives stdin
    # yields as well as message boundaries inside the same dispatch.
    node = COMPONENTS[owner] unless tp.self.is_a?(NotebookFrontend)
    if node
      stack = Thread.current[:iruby_path] ||= []
      if tp.event == :return
        stack.pop
        return
      end
      parent = stack.last
      stack.push(node)
    end
    return if tp.event == :return || @calls.size >= 100

    name = "#{owner}##{tp.method_id}"
    name += "(#{tp.binding.local_variable_get(:event)})" if owner == 'IRuby::EventManager' && tp.method_id == :trigger
    call = {name: name, path: tp.path.delete_prefix('/lab/'), line: tp.lineno}
    call[:component] = node if node
    call[:caller] = parent if parent && parent != node
    @calls << call
  end

  def topology
    @clients.transform_values do |client|
      endpoint = client.last_endpoint
      server = OMQ::WasmEngine::BOUND.fetch(endpoint)
      {endpoint: endpoint, client: client.engine.type, server: server.type}
    end.to_json
  end

  def channel(socket)
    PORTS.key(socket.last_endpoint.split(':').last.to_i)
  end

  def record(socket, frames, inbound)
    raise 'Too many messages' if @events.size >= 500
    name = channel(socket)
    receiver = inbound ? socket : @clients.fetch(name)
    @events << {channel: name, inbound: inbound, calls: @calls, delivery: receiver.engine.last_delivery,
                frames: frames.map { |part| part.dup.force_encoding('UTF-8') }}
    @calls = []
  end

  def receive(socket, frames)
    parts = @frontend.receive(channel(socket))
    raise 'Delivery failure' unless parts == (socket.is_a?(OMQ::ROUTER) ? frames.drop(1) : frames).map(&:b)
    record(socket, frames, false)
  end

  def exchange(json)
    data = JSON.parse(json)
    case data['type']
    when 'export' then return {notebook: @frontend.export(data.fetch('cells'))}.to_json
    when 'forget'
      @frontend.forget(data.fetch('id'))
      return '{}'
    end
    @frontend.clear_updates
    @trace.enable { process(data) }
    result = @frontend.view.merge(events: @events, waiting: !!@task&.alive?).to_json
    @events = []
    @calls = []
    result
  end

  def process(data)
    if @task&.alive?
      case data.fetch('type')
      when 'resume'
        return @task.resume
      when 'interrupt_request', 'control_info'
        type = data['type'] == 'control_info' ? 'kernel_info_request' : 'interrupt_request'
        @frontend.cancel_input if type == 'interrupt_request'
        @frontend.control_probe(type)
        return notebook_control(type)
      when 'input_reply'
        # Continue through submit so stdin gets its own parent header.
      else raise 'Cell is suspended'
      end
    end
    case @frontend.submit(data)
    when 'control_info'
      notebook_control('kernel_info_request')
    when 'heartbeat'
      @kernel.session.echo
      record(@clients[:hb], @frontend.receive(:hb), false)
    when 'input_reply'
      @task.resume
    when 'shutdown_request'
      session = @kernel.session
      msg = session.recv_control
      @kernel.__send__(:stop_running)
      session.send_control(msg, :shutdown_reply, status: :ok, restart: msg[:content]['restart'])
    else
      @task = Fiber.new { @kernel.dispatch }
      @task.resume
    end
  end
end
