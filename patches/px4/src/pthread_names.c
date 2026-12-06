/* Thread names for PX4 under Emscripten. Ours, Apache-2.0.
 *
 * Emscripten's pthread.h declares pthread_setname_np and pthread_getname_np
 * but its libc does not define them. PX4 names its tasks and work queues and
 * reads the names back for listings, so this keeps a small table keyed by
 * thread. A name longer than 15 characters is cut, as on Linux. A thread with
 * no stored name reads back as an empty string.
 */
#include <errno.h>
#include <pthread.h>
#include <string.h>

#define NAME_SLOTS 128
#define NAME_LENGTH 16 /* 15 characters and the terminator, as on Linux */

static struct {
	pthread_t thread;
	char name[NAME_LENGTH];
	int used;
} slots[NAME_SLOTS];
static pthread_mutex_t slots_lock = PTHREAD_MUTEX_INITIALIZER;

int pthread_setname_np(pthread_t thread, const char *name)
{
	int free_slot = -1;
	pthread_mutex_lock(&slots_lock);
	for (int i = 0; i < NAME_SLOTS; i++) {
		if (slots[i].used && pthread_equal(slots[i].thread, thread)) {
			free_slot = i;
			break;
		}
		if (!slots[i].used && free_slot < 0) {
			free_slot = i;
		}
	}
	if (free_slot < 0) {
		pthread_mutex_unlock(&slots_lock);
		return ENOMEM;
	}
	slots[free_slot].thread = thread;
	slots[free_slot].used = 1;
	strncpy(slots[free_slot].name, name, NAME_LENGTH - 1);
	slots[free_slot].name[NAME_LENGTH - 1] = '\0';
	pthread_mutex_unlock(&slots_lock);
	return 0;
}

int pthread_getname_np(pthread_t thread, char *name, size_t length)
{
	if (length == 0) {
		return ERANGE;
	}
	name[0] = '\0';
	pthread_mutex_lock(&slots_lock);
	for (int i = 0; i < NAME_SLOTS; i++) {
		if (slots[i].used && pthread_equal(slots[i].thread, thread)) {
			if (strlen(slots[i].name) >= length) {
				pthread_mutex_unlock(&slots_lock);
				return ERANGE;
			}
			strcpy(name, slots[i].name);
			break;
		}
	}
	pthread_mutex_unlock(&slots_lock);
	return 0;
}
