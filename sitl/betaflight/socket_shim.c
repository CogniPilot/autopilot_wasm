/* Emscripten has no setsockopt, and Betaflight's TCP library (dyad) treats its failure as fatal.
   Linked with -Wl,--wrap=setsockopt: options do not matter between in-memory sockets. */
int __wrap_setsockopt(int fd, int level, int name, const void *value, unsigned length) {
  (void)fd; (void)level; (void)name; (void)value; (void)length;
  return 0;
}
