# Entry point for the single-worker subset of OMQ.
%w[protocol/zmtp/codec/frame protocol/zmtp/mechanism/null
   omq/version omq/backend omq/options omq/queue_interface omq/readable
   omq/writable omq/socket omq/router_dealer omq/pub_sub omq/req_rep
   omq/routing/prefix_set omq/transport/inproc/pipe].each { |file| require file }

# Pipe uses a promise for asynchronous close notifications. All our pipes
# live for the lifetime of one worker, with no async waiters.
module Async
  class Promise
    def resolve(value)
      @value = value
    end
  end
end

module OMQ
  module Reactor
    def self.run(**)
      yield
    end
  end

  class Socket
    private def default_backend
      :wasm
    end
  end

  # One frontend and one kernel. Bind always precedes connect. Direct pipe
  # delivery is synchronous, so no scheduler, threads or OS sockets are needed.
  class WasmEngine
    BOUND = {}
    PEERS = { DEALER: :ROUTER, SUB: :PUB, REQ: :REP }
    attr_reader :type, :options, :prefixes, :endpoint, :last_delivery, :last_route
    attr_writer :pipe

    def initialize(type, options)
      @type, @options = type, options
      @inbox = []
      @prefixes = Routing::PrefixSet.new
    end

    def capture_parent_task(parent:); end
    def on_io_thread? = false
    def subscribe(prefix) = @prefixes.add(prefix.b)
    def unsubscribe(prefix) = @prefixes.delete(prefix.b)
    def pending_topics = @inbox.map { |parts, _| parts.first }

    # Pipe invokes its receive transform before enqueue. Record the decision
    # at that point, including messages rejected by a subscription or ID.
    def route(parts, sender, identity)
      case type
      when :ROUTER
        rule = :prepend
        result = [identity, *parts].freeze
      when :DEALER
        rule = :strip
        result = parts.drop(1).freeze if parts.first == identity
      when :SUB
        rule = :subscribe
        result = parts if prefixes.match?(parts.first)
      else
        rule = :direct
        result = parts
      end
      @last_route = {endpoint: endpoint, sender: sender, receiver: type,
                     rule: rule, accepted: !result.nil?, before: @inbox.length,
                     sent: parts.length, received: result&.length || 0}
      @last_route[:identity] = identity if [:prepend, :strip].include?(rule)
      @last_route.merge!(topic: parts.first, prefixes: prefixes.to_a) if rule == :subscribe
      result
    end

    # Keep observations with their message even if several are queued before
    # the first read. An empty poll (e.g. heartbeat) is not a delivery.
    def enqueue(parts)
      @inbox.push([parts, @last_route])
      @last_route[:queued] = @inbox.length
    end

    def dequeue_recv
      return if @inbox.empty?
      parts, @last_delivery = @inbox.shift
      @last_delivery[:remaining] = @inbox.length
      parts
    end

    def bind(endpoint)
      raise 'duplicate endpoint' if BOUND.key?(endpoint)
      BOUND[endpoint] = self
      @endpoint = endpoint
    end

    def connect(endpoint)
      server = BOUND.fetch(endpoint)
      raise 'incompatible socket pair' unless PEERS.fetch(type) == server.type || (type == :SUB && server.type == :XPUB)
      identity = options.identity.b.freeze
      upstream = @pipe = Transport::Inproc::Pipe.new(peer_type: server.type.to_s, peer_identity: server.options.identity)
      downstream = server.pipe = Transport::Inproc::Pipe.new(peer_type: type.to_s, peer_identity: identity)
      upstream.wire_direct_recv(server, ->(msg) { server.route(msg, type, identity) })
      downstream.wire_direct_recv(self, ->(msg) { route(msg, server.type, identity) })
      @endpoint = endpoint
    end

    def enqueue_send(parts)
      @pipe.send_message(parts)
    end
  end

  Backend.register(:wasm, WasmEngine)
end

# Separate sockets for the interactive queue experiment. No Jupyter
# subscriber, kernel state, or recorded delivery is modified here.
module QueueLab
  def self.exchange(json)
    action = JSON.parse(json)
    unless @sub
      endpoint = 'inproc://queue-lab'
      @pub = OMQ::PUB.new
      @pub.bind(endpoint)
      @sub = OMQ::SUB.new(subscribe: '')
      @sub.connect(endpoint)
    end
    engine = @sub.engine
    case action.fetch('op')
    when 'reset'
      @sub.receive until engine.pending_topics.empty?
      engine.prefixes.to_a.each { |p| @sub.unsubscribe(p) }
      @sub.subscribe('')
    when 'subscribe'
      engine.prefixes.to_a.each { |p| @sub.unsubscribe(p) }
      @sub.subscribe(action.fetch('prefix'))
    when 'send'
      topic = action.fetch('topic')
      raise 'Queue full' if engine.pending_topics.size >= 8
      @pub << [topic, '{}']
      delivery = engine.last_route
    when 'receive'
      received = @sub.receive&.first
    when 'state'
      # Read-only snapshot
    else raise 'Unknown action'
    end
    {topics: engine.pending_topics, prefix: engine.prefixes.first,
     received: received, delivery: delivery}.to_json
  end
end
