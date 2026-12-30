# Shared by the integrated Notebook and the isolated migration exercises.
module Upgrade
  VERSIONS = {'info'=>'5.5', 'comm'=>'5.1', 'display'=>'5.1', 'cursor'=>'5.2',
              'interrupt'=>'5.3', 'shutdown'=>'5.4', 'control'=>'5.5', 'welcome'=>'5.5'}.freeze

  module Headers
    attr_accessor :wire_version

    private def make_header(message_type)
      super.merge(version: wire_version)
    end
  end

  module Control
    def around_control(msg)
      control_state(msg, :busy)
      yield
    ensure
      control_state(msg, :idle)
    end

    def control_state(msg, state)
      frames = serialize_frames(['status'], make_header(:status), msg[:header], {}, {execution_state: state})
      adapter.send(@iopub_socket, frames)
    end
  end

  module KernelInfo
    def info_content
      {protocol_version: session.wire_version, implementation: 'iruby',
       implementation_version: IRuby::VERSION, status: :ok,
       language_info: {name: 'ruby', version: RUBY_VERSION, mimetype: 'application/x-ruby', file_extension: '.rb'},
       banner: "IRuby #{IRuby::VERSION} (with #{session.description})",
       help_links: [{text: 'Ruby Documentation', url: 'https://ruby-doc.org/'}],
       supported_features: []}
    end

    def kernel_info_request(msg)
      session.send(:reply, :kernel_info_reply, info_content)
    end

    def control_info(msg)
      session.send_control(msg, :kernel_info_reply, info_content)
    end
  end

  module Discovery
    def comm_info_request(msg)
      filter = msg[:content]['target_name']
      entries = IRuby::Comm.comm.each_with_object({}) do |(id, comm), found|
        name = comm.target_name
        found[id] = {target_name: name} if !filter || name == filter
      end
      session.send(:reply, :comm_info_reply, status: :ok, comms: entries)
    end
  end

  module Progress
    def display_progress(value, update: false, id: 'progress')
      session.send(:publish, update ? :update_display_data : :display_data,
                   data: IRuby::Display.display(value), metadata: {},
                   transient: {display_id: id.to_s})
      nil
    end
  end

  # Both sides use the same small candidate source in place of IRB in WASI.
  module Locals
    def complete(prefix)
      eval_binding.local_variables.map(&:to_s).grep(/\A#{Regexp.escape(prefix)}/)
    end
  end

  module Completion
    def complete_request(msg)
      code, pos = msg[:content].values_at('code', 'cursor_pos')
      prefix = code[0...pos][/\p{Word}*\z/]
      session.send(:reply, :complete_reply, status: :ok, metadata: {},
                   matches: @backend.complete(prefix), cursor_start: pos - prefix.length, cursor_end: pos)
    end
  end

  module Interruptible
    def interrupt_request(msg, task)
      task.raise(Interrupt, 'Control interrupt') if task.alive?
      session.send_control(msg, :interrupt_reply, status: :ok)
    end
  end

  module Publisher
    def make_pub_socket(protocol, host, port)
      return super unless Upgrade.xpub
      socket = OMQ::XPUB.new(linger: 1)
      socket.bind("#{protocol}://#{host}:#{port}")
      [socket, port]
    end
  end

  module Welcome
    def welcome
      frame = adapter.recv(@iopub_socket).first
      return unless frame.getbyte(0) == 1
      content = {subscription: frame.byteslice(1..)}
      frames = serialize_frames(['iopub_welcome'], make_header(:iopub_welcome), {}, {}, content)
      adapter.send(@iopub_socket, frames)
    end
  end

  class << self
    attr_accessor :xpub
  end

  def start(version)
    raise 'Unsupported protocol' unless %w[5.0 5.5].include?(version)
    @protocol = version
    Upgrade.xpub = version == '5.5'
    versions = JSON.parse(boot)
    @frontend.version = version
    @kernel.instance_variable_get(:@backend).extend(Locals)
    if Upgrade.xpub
      @kernel.session.extend(Headers, Control, Welcome)
      @kernel.session.wire_version = version
      @kernel.extend(KernelInfo, Discovery, Completion, Progress, Interruptible)
    end
    # Capture connection messages separately from cell executions.
    @trace.enable do
      propagate_subscription if Upgrade.xpub
      process('type'=>'kernel_info_request')
    end
    startup = @events
    @events = []
    @calls = []
    versions.merge(protocol: version, startup: startup).to_json
  end

  def propagate_subscription
    sub = @clients[:iopub].engine
    sub.enqueue_send(["\x01#{sub.prefixes.first}".b])
    @kernel.session.welcome
  end

  def notebook_control(type)
    session = @kernel.session
    msg = session.recv_control
    if @protocol == '5.5'
      session.around_control(msg) do
        if type == 'interrupt_request'
          @kernel.interrupt_request(msg, @task)
        else
          @kernel.control_info(msg)
        end
      end
    else
      @frontend.unhandled_control
    end
  end

  def compare(json)
    args = JSON.parse(json)
    name = args.fetch('name')
    version = VERSIONS.fetch(name)
    [false, true].map do |trial|
      OMQ::WasmEngine::BOUND.clear
      IRuby::Comm.comm.clear
      Upgrade.xpub = trial && name == 'welcome'
      boot
      session = @kernel.session
      session.extend(Control) if trial && %w[control interrupt].include?(name)
      # The client version is identical in the two runs.
      @frontend.version = version
      if trial && name != 'shutdown'
        session.extend(Headers)
        session.wire_version = version
        @kernel.extend(KernelInfo) if version == '5.5'
      end
      if name == 'comm'
        @kernel.extend(Discovery) if trial
        setup_cell('IRuby::Comm.new("plot").open; IRuby::Comm.new("table").open; nil')
      elsif name == 'cursor'
        @kernel.instance_variable_get(:@backend).extend(Locals)
        @kernel.extend(Completion) if trial
        setup_cell('squares = [1,4,9]; nil')
      end
      @trace.enable { experiment(name, args, trial) }
      {events: @events, topology: JSON.parse(topology), cell: @frontend.view[:cell],
       welcomed: @frontend.welcomed}
    end.to_json
  end

  def setup_cell(code)
    process('type'=>'execute_request', 'code'=>code)
    @events = []
    @calls = []
  end

  def experiment(name, args, trial)
    session = @kernel.session
    case name
    when 'info'
      process('type'=>'kernel_info_request')
    when 'comm'
      filter = args['option'] == 'all' ? {} : {target_name: 'plot'}
      @frontend.request('comm_info_request', filter)
      @kernel.dispatch
    when 'display'
      @kernel.extend(Progress) if trial
      code = if trial
        'k = IRuby::Kernel.instance; k.display_progress("25%"); k.display_progress("100%", update: true)'
      else
        'IRuby.display("25%"); IRuby.display("100%")'
      end
      process('type'=>'execute_request', 'code'=>code)
    when 'cursor'
      prefix = args['option'] == 'ascii' ? '"x"; squ' : '"💎"; squ'
      @frontend.request('complete_request', {code: prefix + ' + 1', cursor_pos: prefix.length})
      @kernel.dispatch
    when 'interrupt'
      @kernel.extend(Interruptible) if trial
      process('type'=>'execute_request', 'code'=>'puts "start"; Fiber.yield; puts "end"; 42')
      @frontend.control_probe('interrupt_request')
      msg = session.recv_control
      # The stock control loop ignores all but shutdown. Let the original
      # request finish if no message interrupt handler is installed.
      if trial
        session.around_control(msg) { @kernel.interrupt_request(msg, @task) }
      else
        @task.resume
      end
    when 'shutdown'
      if trial
        process('type'=>'shutdown_request')
      else
        @frontend.request('shutdown_request', {restart: true})
        @kernel.dispatch
      end
    when 'control'
      process('type'=>'kernel_info_request')
      busy = args['option'] == 'busy'
      if busy
        process('type'=>'execute_request', 'code'=>'puts "start"; Fiber.yield; 42')
      end
      @frontend.control_probe('kernel_info_request')
      msg = session.recv_control
      session.around_control(msg) { @kernel.control_info(msg) } if trial
      @task.resume if busy
    when 'welcome'
      if trial
        # The browser pipe emulates propagation of the existing SUB prefix.
        session.extend(Welcome)
        propagate_subscription
      end
      process('type'=>'kernel_info_request')
    end
  end
end

IRuby::Comm.class_eval { attr_reader :target_name }
IRuby::SessionAdapter::OmqAdapter.prepend(Upgrade::Publisher)
Notebook.extend(Upgrade)

# Small Notebook helpers for running identical source in both kernels.
module IRuby
  def self.display_progress(value, update: false, id: 'progress')
    kernel = Kernel.instance
    return display(value) unless kernel.respond_to?(:display_progress)
    kernel.display_progress(value, update: update, id: id)
  end

  def self.checkpoint
    Fiber.yield if Kernel.instance.respond_to?(:interrupt_request)
    nil
  end
end
