/* sys/prctl.h for PX4 under Emscripten, which has no such header. Ours, Apache-2.0.
 * PX4's posix layer calls prctl(PR_SET_NAME, ...) to name a task's thread; under
 * Emscripten the name is kept by pthread_setname_np instead (src/pthread_names.c),
 * so prctl here does nothing and reports success. Put this directory on the
 * include path (-I) of the PX4 build.
 */
#pragma once
#define PR_SET_NAME 15
#define PR_GET_NAME 16
static inline int prctl(int option, ...) { (void)option; return 0; }
