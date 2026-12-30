# IRuby Lab

[Open on GitHub Pages](https://kojix2.github.io/iruby-explorer/)

English · [日本語](README.md)

Run Ruby cells in the browser and follow Jupyter messages through a Ruby frontend, OMQ sockets and the IRuby kernel. The app runs Ruby Wasm locally. It needs no external kernel, local Ruby installation or libzmq.

## Start

Use Node.js 22.14 or later and npm.

```sh
npm ci
npm run dev -- --host 127.0.0.1 --port 5186
```

Open [IRuby Lab](http://127.0.0.1:5186/) and select **EN** or **JA** at the top. The language setting persists in your browser. Switching languages keeps your code, variables, output and traces intact. The selector changes the UI and newly inserted examples. It leaves existing Ruby source and protocol payloads as they are.

Run `npm run build` to create a static site in `dist/`. Serve it over HTTP or HTTPS so the browser can load the worker and Wasm module. The Ruby module is about 31 MB before compression. Runtime assets are bundled locally.

## Try the notebook

The first cell runs on startup. Run the second cell to select odd values from the first cell's `squares` array. Use **Shift + Enter** to run the selected cell, **+ Cell** to add one below, or **Run all** to run nonempty cells from the top until an error. Select an earlier cell to revisit its last trace.

- **Flow** shows the channel, direction and message type. Inspect a row in the log as JSON, multipart frames or Ruby calls. Open a call to see the method source.
- **[OMQ](http://127.0.0.1:5186/#omq)** follows each delivery through sending, routing, enqueueing and receiving. Compare ROUTER identities and SUB prefixes. Queue lab runs on an independent PUB/SUB pair.
- **[Kernel](http://127.0.0.1:5186/#internals)** follows selected TracePoint calls. Solid arrows connect the nearest recorded caller to its callee. Select a component to review calls in this execution. Try tracing a `puts` call through OStream, then the last expression through Display.

The notebook save button writes code and outputs for the selected kernel to an `.ipynb` file. Edited cells without a matching run are saved without stale results. The message log has a separate JSON download. Reloading clears both sessions.

## Compare protocols

The **5.0** and **5.5** kernels use separate workers. They share the source and order of cells. Each has its own variables, history, execution counts, comms, output and traces. Switching kernels does not execute code. Run prerequisite cells in both kernels before comparing dependent code.

1. In **Examples**, choose **5.0 / 5.5 display update**. Select **Compare → Run on both**. This executes the selected cell once in each kernel, including any side effects. Each kernel prompts separately for input.
2. Look for the second `display_data` on 5.0 and `update_display_data` on 5.5. Select a message to inspect its trace. The comparison follows delivery order. Differences in input and kernel history can also affect message content.
3. Under **Probes**, inspect the connection log, request kernel information on Shell or Control, list open comms or request completion at the cursor. Completion uses local names from the current Ruby Binding.
4. On 5.5, run **Interrupt and resume**. At the checkpoint, query Control, resume the cell or interrupt it. Control is also available during input prompts. **Stop** replaces the selected worker and clears its session.

`IRuby.display_progress` and `IRuby.checkpoint` are teaching helpers. On 5.0 they append output and continue. On 5.5 they support updates by display ID across cells and cooperative pauses respectively. Transient display IDs are excluded from notebook exports.

## Migration Lab

Open **[5.5 Lab](http://127.0.0.1:5186/#upgrade)** to run isolated comparisons in a separate worker. Each exercise tests one change. **Design & code** lists relevant methods and further tests. See the [protocol changelog](https://jupyter-client.readthedocs.io/en/stable/messaging.html#changelog).

| Version | Experiments |
| --- | --- |
| 5.0 | Check version declarations, timestamps and parent IDs. |
| 5.1 | List open comms and update previously displayed data. |
| 5.2 | Compare Unicode code point offsets and cursor-aware completion. |
| 5.3 | Interrupt a suspended Fiber and check the two parent IDs. |
| 5.4 | Compare legacy Shell shutdown with existing Control support. |
| 5.5 | Query kernel information during execution, observe XPUB subscriptions and explore optional feature declarations. |

The bundled IRuby declares 5.0. The integrated 5.5 prototype combines selected changes. Neither label certifies complete conformance. Debugging and subshells are not implemented. The 5.5 prototype advertises an empty `supported_features` list.

## Architecture and limits

- [Ruby frontend](src/frontend.rb), [kernel integration](src/kernel.rb), [OMQ engine](src/omq.rb), [protocol experiments](src/upgrade.rb), [notebook UI](src/notebook.ts).
- Selected source from [IRuby 0.8.3](https://github.com/SciRuby/iruby/tree/41f9d2e4e7f92b4f7ad5abffa0fc4ba27dc5770f) and [OMQ 0.31.1](https://github.com/zeromq/omq.rb/tree/2f49d7a0c787da31c1b3c52b683dc25eded5441c) is bundled under `vendor/`. See [third-party notices](public/licenses/).
- Within each worker a single Ruby frontend and kernel use synchronous OMQ inproc pipes. Control dispatch and subscription propagation are modeled for the browser. The app does not test TCP, external clients, HMAC signing or concurrent OS threads. Interrupts require a cooperative pause. Traces are delivered on completion or suspension. Playback timing is illustrative.
- Run only trusted Ruby code. Code can access JavaScript inside the worker. Saved logs may contain source code and input values. Each worker response has a 15-second timeout and a 500-message limit.

## Tests

```sh
npm test
npx playwright install chromium
npm run test:browser
```

The first suite runs Ruby Wasm directly. The browser suite serves a production build and checks both languages, protocol versions, migration experiments and responsive layouts in Chromium. Screenshots go to `test-results/`.
