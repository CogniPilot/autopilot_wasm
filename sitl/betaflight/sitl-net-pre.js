// SITL network shim for a firmware built to WebAssembly (our code, Apache-2.0; passed to emcc as --pre-js).
// A SITL firmware opens UDP and TCP sockets to talk to its simulator. Emscripten carries those over
// WebSockets, and a socket that binds or listens needs a WebSocket *server*, which no browser has. This shim
// replaces both ends inside Emscripten's socket layer with in-memory sockets, so nothing leaves the
// Worker: the host feeds bytes in with sitlNet.deliver(port, bytes) and receives what the firmware sends
// to any address through sitlNet.onSend(port, bytes). Ports are the ones the firmware binds or sends to.
Module.preRun = (Module.preRun || []).concat(() => {
  const net = globalThis.sitlNet = globalThis.sitlNet || {};
  const servers = new Map();
  net.onSend = net.onSend || (() => {});
  // A string a minifier keeps: the workflow checks that each build's module carries this shim's current version.
  net.version = 'sitl-net 2';
  // A socket object that SOCKFS can wire either way: node style (.on) or browser style (.onmessage).
  // `port` is the port the host knows this traffic by; `remotePort` is what the firmware sees as its peer.
  function memorySocket(port, address, remotePort = port) {
    const handlers = {};
    return {
      readyState: 1, CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3, binaryType: 'arraybuffer',
      _socket: {remoteAddress: address || '127.0.0.1', remotePort},
      on(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
      send(data) {
        const bytes = new Uint8Array(data.buffer ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data);
        if (bytes.length === 10 && bytes[0] === 255 && bytes[1] === 255 && bytes[2] === 255 && bytes[3] === 255) return; // port announce
        net.onSend(port, bytes);
      },
      deliver(bytes) {
        const copy = new Uint8Array(bytes).buffer;
        for (const fn of handlers.message || []) fn(new Uint8Array(copy), true);
        if (this.onmessage) this.onmessage({data: copy});
      },
      close() { this.readyState = 3; for (const fn of handlers.close || []) fn(); if (this.onclose) this.onclose({}); },
    };
  }
  // A listening socket: what SOCKFS's own listen does, with the server kept in memory.
  SOCKFS.websocket_sock_ops.listen = function (sock, backlog) {
    if (sock.server) throw new FS.ErrnoError(28);
    const port = sock.sport, connections = {};
    sock.server = {on(type, fn) { connections[type] = fn; }, close() {}};
    servers.set(port, {sock, accept(client) {
      if (sock.type === 1) {
        const newsock = SOCKFS.createSocket(sock.family, sock.type, sock.protocol);
        const peer = SOCKFS.websocket_sock_ops.createPeer(newsock, client);
        newsock.daddr = peer.addr; newsock.dport = peer.port;
        sock.pending.push(newsock);
        SOCKFS.emit('connection', newsock.stream.fd);
      } else {
        SOCKFS.websocket_sock_ops.createPeer(sock, client);
        SOCKFS.emit('connection', sock.stream.fd);
      }
    }});
    SOCKFS.emit('listen', sock.stream.fd);
  };
  // An outgoing socket: an already open memory socket instead of a WebSocket to the destination. It is kept by
  // destination port, so the host can answer on a connection the firmware opened (a TCP client, such as PX4's
  // simulator_mavlink connecting to its simulator) with the same sitlNet.deliver.
  const createPeer = SOCKFS.websocket_sock_ops.createPeer, outgoing = new Map();
  SOCKFS.websocket_sock_ops.createPeer = function (sock, addr, port) {
    if (typeof addr == 'object') return createPeer(sock, addr);
    const socket = memorySocket(port, addr);
    outgoing.set(port, socket);
    return createPeer(sock, socket);
  };
  // Bytes into a bound port (the first delivery connects one client for that port), or else into the
  // firmware's own connection to that port.
  const clients = new Map();
  net.deliver = (port, bytes) => {
    const server = servers.get(port);
    if (!server) { const socket = outgoing.get(port); if (!socket) return false; socket.deliver(bytes); return true; }
    let client = clients.get(port);
    if (!client) { client = memorySocket(port, '127.0.0.1', 40000 + port); clients.set(port, client); server.accept(client); }
    client.deliver(bytes);
    return true;
  };
  net.bound = () => [...servers.keys()];
  net.connected = () => [...outgoing.keys()];
  // Wake a poll() that a pthread is blocked in when bytes arrive. Emscripten proxies poll() from a worker to this
  // thread and passes a callback that ends the wait early; SOCKFS's poll ignores it, so a poll with a timeout
  // always waited out the whole timeout even when data had arrived (PX4's simulator_mavlink polls for 1 s per
  // step). Keep each callback per descriptor and call it on SOCKFS's 'message' and 'connection' events. The poll
  // syscall clears them when the wait ends, whichever way it ends.
  const POLLIN = 1, basePoll = SOCKFS.stream_ops.poll, waiters = new Map();
  SOCKFS.stream_ops.poll = function (stream, timeout, notify) {
    const mask = basePoll.call(this, stream);
    if (notify) {
      let set = waiters.get(stream.fd);
      if (!set) waiters.set(stream.fd, set = new Set());
      set.add(notify);
      notify.registerCleanupFunc(() => set.delete(notify));
    }
    return mask;
  };
  const emit = SOCKFS.emit;
  SOCKFS.emit = function (event, param) {
    emit.call(this, event, param);
    if (event === 'message' || event === 'connection') for (const wake of [...(waiters.get(param) || [])]) wake(POLLIN);
  };
});
