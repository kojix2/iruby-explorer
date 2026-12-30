# A single-client Jupyter frontend. The view supplies editor snapshots and
# paints the returned lines. All protocol decisions live on this side.
class NotebookFrontend
  include IRuby::SessionSerialize
  attr_reader :clients, :welcomed
  attr_writer :version

  class Cell
    attr_reader :id, :source, :status

    def initialize(id, source)
      @id, @source = id, source
      @outputs = []
      @status = 'busy'
    end

    def apply(type, content)
      display_id = content.dig('transient', 'display_id')
      if type == 'update_display_data'
        return unless display_id
        changed = false
        @outputs.each do |entry|
          next unless @displays&.fetch(entry, nil) == display_id
          changed = true
          entry.merge!(content.slice('data', 'metadata'))
        end
        return changed
      end
      case type
      when 'execute_input', 'execute_reply'
        @count = content['execution_count'] if content.key?('execution_count')
        @status = content.fetch('status') if type == 'execute_reply'
      when 'clear_output'
        @clear = content['wait']
        clear_outputs unless @clear
      when 'stream', 'error', 'execute_result', 'display_data'
        clear_outputs if @clear
        @clear = false
        fields = case type
        when 'stream' then %w[name text]
        when 'error' then %w[ename evalue traceback]
        when 'execute_result' then %w[data metadata execution_count]
        else %w[data metadata]
        end
        @outputs << content.slice(*fields).merge('output_type' => type)
        if display_id
          @displays ||= {}.compare_by_identity
          @displays[@outputs.last] = display_id
        end
      end
    end

    def clear_outputs
      @outputs.clear
      @displays&.clear
    end

    def line(output)
      case output['output_type']
      when 'stream'
        {kind: output['name'] == 'stderr' ? 'error' : 'stdout', text: output['text']}
      when 'error'
        {kind: 'error', text: "#{output['ename']}: #{output['evalue']}\n"}
      else
        data = output.fetch('data')
        value = data.fetch('text/plain') { data.values.first }
        {kind: output['output_type'] == 'execute_result' ? 'value' : 'display', text: "#{value}\n"}
      end
    end

    def view
      {id: @id, source: @source, count: @count, status: @status, lines: @outputs.map { |o| line(o) }}
    end

    def export
      {cell_type: 'code', metadata: {}, source: @source, execution_count: @count, outputs: @outputs}
    end
  end

  def initialize(ports)
    @session = SecureRandom.uuid
    @cells = {}
    @queue = []
    @clients = {}
    ports.each do |name, port|
      client = case name
      when :iopub then OMQ::SUB.new(subscribe: '')
      when :hb then OMQ::REQ.new
      else OMQ::DEALER.new
      end
      client.identity = 'notebook'
      client.connect("inproc://lab:#{port}")
      @clients[name] = client
    end
  end

  # Only send the next cell once the current one has completed. A suspended
  # stdin request must retain both the original msg_id and the batch.
  def submit(data)
    type = data.fetch('type')
    if type == 'input_reply'
      raise 'No input requested' unless @input_header
      request(type, {value: data.fetch('value')}, :stdin, @input_header)
      @input_header = @prompt = nil
      return type
    end

    @cell = @notice = nil
    if type == 'run_all'
      @queue = data.fetch('cells').reject { |draft| draft.fetch('code').strip.empty? }
    elsif type != 'next_cell'
      @queue.clear
    end
    if %w[run_all next_cell].include?(type)
      data = @queue.shift or raise 'No runnable cell'
      type = 'execute_request'
    end
    case type
    when 'heartbeat'
      @clients[:hb] << 'ping'
    when 'shutdown_request'
      request(type, {restart: true}, :control)
    when 'execute_request'
      @cell = Cell.new(data.fetch('id', 'cell-1'), data.fetch('code'))
      @cells[@cell.id] = @cell
      request(type, {code: @cell.source, silent: false, store_history: true,
                     user_expressions: {}, allow_stdin: true, stop_on_error: true})
    when 'kernel_info_request' then request(type, {})
    when 'control_info' then control_probe('kernel_info_request')
    when 'comm_info_request'
      request(type, data['target'] ? {target_name: data['target']} : {})
    when 'complete_request'
      request(type, {code: data.fetch('code'), cursor_pos: data.fetch('cursor')})
    when 'is_complete_request' then request(type, {code: data.fetch('code')})
    else raise 'Unsupported request'
    end
    type
  end

  def request(type, content, name = :shell, parent = {})
    header = {msg_type: type, msg_id: SecureRandom.uuid, date: Time.now.utc.iso8601,
              username: 'notebook', session: @session, version: @version || '5.0'}
    @pending = header[:msg_id] unless name == :stdin
    @clients.fetch(name) << serialize_frames([], header, parent, {}, content)
  end

  def clear_updates
    @updates = {}
    @notice = nil
  end

  def cancel_input
    @input_header = @prompt = nil
    @queue.clear
  end

  def unhandled_control
    @control_id = nil
    @notice = {ja: '5.0 ではこの Control 要求に応答しません。', en: '5.0 does not reply to this Control request.'}
  end

  def control_probe(type)
    original = @pending
    request(type, {}, :control)
    @control_id = @pending
    @pending = original
  end

  def receive(name)
    parts = @clients.fetch(name).receive
    if name == :hb
      @notice = "ping → #{parts.first}"
      return parts
    end
    msg = unserialize(parts)
    if name == :iopub && msg[:header]['msg_type'] == 'iopub_welcome'
      @welcomed = true if msg[:parent_header].empty? && msg[:content]['subscription'] == ''
      return parts
    end
    if name == :control && @control_id && msg[:parent_header]['msg_id'] == @control_id
      @notice = msg[:header]['msg_type'] == 'interrupt_reply' ? {ja: '割り込みを処理しました。', en: 'Interrupt handled.'} :
        "Control · #{msg[:content]['banner']} · Protocol #{msg[:content]['protocol_version']}"
      @control_id = nil
      return parts
    end
    return parts unless msg[:parent_header]['msg_id'] == @pending

    type = msg[:header]['msg_type']
    content = msg[:content]
    case type
    when 'input_request'
      @input_header = msg[:header]
      @prompt = content['prompt']
    when 'kernel_info_reply'
      @notice = "#{content['banner']} · Ruby #{content.dig('language_info', 'version')}"
    when 'comm_info_reply'
      names = content['comms'].values.map { |c| c['target_name'] }
      @notice = {ja: "Comm #{names.size} 件　#{names.join(', ')}", en: "Open comms (#{names.size})　#{names.join(', ')}"}
    when 'complete_reply'
      matches = content['matches'].first(8).join(', ')
      @notice = {ja: "補完 #{content['cursor_start']} → #{content['cursor_end']}　#{matches.empty? ? '候補なし' : matches}", en: "Completion #{content['cursor_start']} → #{content['cursor_end']}　#{matches.empty? ? 'No matches' : matches}"}
    when 'update_display_data'
      @cells.each_value do |cell|
        if cell.apply(type, content) && cell != @cell
          (@updates ||= {})[cell.id] = cell.view
        end
      end
    when 'is_complete_reply' then @notice = "status: #{content['status']}"
    when 'shutdown_reply' then @notice = {ja: 'カーネルを再起動しました。', en: 'Kernel restarted.'}
    else
      @notice = {ja: '未対応の要求です。IOPub の error を確認してください。', en: 'Unsupported request. Inspect the IOPub error.'} if type == 'error' && !@cell
      @cell&.apply(type, content)
      @queue.clear if @cell&.status == 'error'
    end
    parts
  end

  def view
    {cell: @cell&.view, updates: @updates&.values, prompt: @prompt, notice: @notice, next_id: @queue.first&.fetch('id')}
  end

  def forget(id)
    @cells.delete(id)
  end

  def export(drafts)
    cells = drafts.map do |draft|
      id, code = draft.values_at('id', 'code')
      # Don't attach stale output to edited source.
      cell = @cells[id]
      cell = Cell.new(id, code) unless cell&.source == code
      cell.export
    end
    {nbformat: 4, nbformat_minor: 4, cells: cells,
     metadata: {kernelspec: {name: 'ruby', display_name: 'Ruby', language: 'ruby'},
                language_info: {name: 'ruby', version: RUBY_VERSION}}}
  end
end
