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
  // An outgoing socket: an already open memory socket instead of a WebSocket to the destination.
  const createPeer = SOCKFS.websocket_sock_ops.createPeer;
  SOCKFS.websocket_sock_ops.createPeer = function (sock, addr, port) {
    return typeof addr == 'object' ? createPeer(sock, addr) : createPeer(sock, memorySocket(port, addr));
  };
  // Bytes into a bound port: the first delivery connects one client for that port.
  const clients = new Map();
  net.deliver = (port, bytes) => {
    const server = servers.get(port);
    if (!server) return false;
    let client = clients.get(port);
    if (!client) { client = memorySocket(port, '127.0.0.1', 40000 + port); clients.set(port, client); server.accept(client); }
    client.deliver(bytes);
    return true;
  };
  net.bound = () => [...servers.keys()];
});
