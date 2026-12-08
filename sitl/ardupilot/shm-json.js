// ArduPilot's JSON physics link over shared memory, for a simulator running in the same page or process.
// Linked into the "shared-memory physics" ArduPilot builds with
//   -Wl,--wrap=select,--wrap=recvfrom,--wrap=sendto --js-library=sitl/ardupilot/shm-json.js
// (see firmware/ardupilot.json and .github/workflows/firmware.yml). ArduPilot's source is not changed.
//
// Why: SIM_JSON waits for each sensor line in select() with a timeout, then recvfrom(MSG_DONTWAIT). Under
// Emscripten a socket call on a pthread is proxied to the module's main thread, and select on a socket does not
// block, so ArduPilot polls, each poll a round trip between threads. Here the JSON socket is served inside the
// calling thread: select blocks on the channel with Atomics.wait, so a frame costs no thread hop on ArduPilot's side.
//
// Which socket: the first one ArduPilot sends to port 9002 (SIM_JSON's control port). Every other socket, and the
// JSON socket too when the host has not provided a channel, takes Emscripten's usual path: select through poll (as
// Emscripten's own select does) and sendto/recvfrom through its socket syscalls. So without a channel this build
// behaves like the plain one.
//
// The channel is a SharedArrayBuffer the host sets as globalThis.fwChannel in every thread that runs ArduPilot,
// before the module starts (a page can hand it to each pthread Worker as its first message; Node can use
// worker_threads' environment data). At least 1088 + 8 * 4096 bytes:
//   Int32 [0]  servo packets written by ArduPilot (it adds 1 after each, and notifies)
//   Int32 [1]  servo packets taken by the host (the host's own count)
//   Int32 [2]  sensor lines released to ArduPilot (the host adds and notifies)
//   Int32 [3]  sensor lines read by ArduPilot
//   servo packets: 8 slots of 128 bytes from byte 64; slot k = packet k % 8, an Int32 length, then the bytes.
//   lines: 8 slots of 4096 bytes from byte 1088; slot k = line k % 8, an Int32 length, then the bytes.
// Int32 [4..15] are free for the host (for example, lines staged before release). Like datagrams on a socket,
// every packet and every line is kept in order until it is taken; neither side runs more than 8 ahead.
// One servo packet gets at least one line (two for the first, as SIM_JSON's parser needs two line ends), so select
// waits for a line without a deadline: a host that stops answering stops ArduPilot, as a stopped simulator would.
addToLibrary({
  $shmJson: {fd: -1},
  __wrap_sendto__deps: ['$shmJson', '__syscall_sendto'],
  __wrap_sendto: (fd, buf, len, flags, addr, addrlen) => {
    const port = addr ? (HEAPU8[addr + 2] << 8) | HEAPU8[addr + 3] : 0;
    const channel = globalThis.fwChannel;
    if (channel && (fd === shmJson.fd || (port === 9002 && shmJson.fd < 0))) {
      shmJson.fd = fd;
      const head = new Int32Array(channel, 0, 16), written = Atomics.load(head, 0), slot = 64 + (written % 8) * 128;
      // A full queue waits for the host to take a packet, as a socket's buffer would hold the sender.
      while (written - Atomics.load(head, 1) >= 8) Atomics.wait(head, 1, Atomics.load(head, 1), 10);
      new Int32Array(channel, slot, 1)[0] = len;
      new Uint8Array(channel).set(HEAPU8.subarray(buf, buf + len), slot + 4);
      Atomics.add(head, 0, 1);
      Atomics.notify(head, 0);
      return len;
    }
    const sent = ___syscall_sendto(fd, buf, len, flags, addr, addrlen);
    if (sent < 0) { HEAP32[___errno_location() >> 2] = -sent; return -1; }
    return sent;
  },
  __wrap_select__deps: ['$shmJson', '__syscall_poll', '$stackSave', '$stackAlloc', '$stackRestore'],
  __wrap_select: (nfds, readfds, writefds, exceptfds, timeout) => {
    const fd = shmJson.fd, channel = globalThis.fwChannel;
    if (channel && fd >= 0 && nfds === fd + 1 && readfds && !writefds && !exceptfds) {
      const head = new Int32Array(channel, 0, 16), read = Atomics.load(head, 3);
      if (Atomics.load(head, 2) === read) Atomics.wait(head, 2, read);
      const ready = Atomics.load(head, 2) !== Atomics.load(head, 3);
      HEAPU8[readfds + (fd >> 3)] = ready ? 1 << (fd & 7) : 0;
      return ready ? 1 : 0;
    }
    // Any other select, as Emscripten's own: through poll.
    const isSet = (set, n) => set && (HEAPU8[set + (n >> 3)] >> (n & 7)) & 1;
    const fds = [];
    for (let n = 0; n < nfds; n++) {
      const events = (isSet(readfds, n) ? 1 : 0) | (isSet(writefds, n) ? 4 : 0); // POLLIN, POLLOUT
      if (events) fds.push([n, events]);
    }
    const ms = timeout ? HEAP32[timeout >> 2] * 1000 + Math.floor(HEAP32[(timeout + 8) >> 2] / 1000) : -1;
    const top = stackSave(), list = stackAlloc(8 * Math.max(1, fds.length));
    fds.forEach(([n, events], k) => { HEAP32[(list + 8 * k) >> 2] = n; HEAP16[(list + 8 * k + 4) >> 1] = events; HEAP16[(list + 8 * k + 6) >> 1] = 0; });
    const polled = ___syscall_poll(list, fds.length, ms);
    if (polled < 0) { stackRestore(top); HEAP32[___errno_location() >> 2] = -polled; return -1; }
    for (const set of [readfds, writefds, exceptfds]) if (set) HEAPU8.fill(0, set, set + ((nfds + 7) >> 3));
    let ready = 0;
    fds.forEach(([n, events], k) => {
      const revents = HEAP16[(list + 8 * k + 6) >> 1], mark = set => { HEAPU8[set + (n >> 3)] |= 1 << (n & 7); ready++; };
      if ((events & 1) && (revents & (1 | 8 | 16))) mark(readfds); // POLLIN, POLLERR, POLLHUP
      if ((events & 4) && (revents & (4 | 8))) mark(writefds);      // POLLOUT, POLLERR
    });
    stackRestore(top);
    return ready;
  },
  __wrap_recvfrom__deps: ['$shmJson', '__syscall_recvfrom'],
  __wrap_recvfrom: (fd, buf, len, flags, addr, addrlen) => {
    const channel = globalThis.fwChannel;
    if (channel && fd === shmJson.fd) {
      const head = new Int32Array(channel, 0, 16), read = Atomics.load(head, 3);
      if (Atomics.load(head, 2) === read) { HEAP32[___errno_location() >> 2] = {{{ cDefs.EAGAIN }}}; return -1; }
      const slot = 1088 + (read % 8) * 4096, n = Math.min(new Int32Array(channel, slot, 1)[0], len);
      HEAPU8.set(new Uint8Array(channel, slot + 4, n), buf);
      Atomics.add(head, 3, 1);
      return n;
    }
    const received = ___syscall_recvfrom(fd, buf, len, flags, addr, addrlen);
    if (received < 0) { HEAP32[___errno_location() >> 2] = -received; return -1; }
    return received;
  },
});
