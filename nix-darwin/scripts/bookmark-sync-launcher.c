// bookmark-sync-launcher: the one program that holds Full Disk Access for the
// bookmark sync (DOT-63, docs/decisions/DOT-63.md). launchd starts it, and it
// starts node with the sync script and nothing else.
//
// macOS gives the privacy grant of a launchd job to the program that launchd
// starts, and to each child of that program. So this program starts node as a
// child and waits. It does not replace itself with node: the grant would then
// be the grant of node.
//
// It takes no argument, and it gives the child an environment of its own.
// So a variable such as NODE_OPTIONS, or one that moves the files of the
// script, cannot reach node. Both paths belong to root: the node of the
// system profile, and the copy of the script that nix-darwin links in /etc.
// Code that runs as the login user can start this program, but it cannot
// change what the program runs.
//
// The paths are fixed text, not Nix store paths, so this file compiles to the
// same program when node or the script changes. The grant then stays.
#include <errno.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <pwd.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

// A test builds with other paths. The flake builds with these.
#ifndef NODE
#define NODE "/run/current-system/sw/bin/node"
#endif
#ifndef SCRIPT
#define SCRIPT "/etc/bookmark-sync/bookmark-sync"
#endif

int main(void) {
  const struct passwd *pw = getpwuid(getuid());
  if (pw == NULL || pw->pw_dir == NULL || pw->pw_name == NULL) {
    fprintf(stderr, "bookmark-sync-launcher: cannot find the home folder of the user\n");
    return 1;
  }

  // The script names this program when it has no access to the Safari folder.
  char self[PATH_MAX] = "";
  char resolved[PATH_MAX] = "";
  uint32_t size = sizeof self;
  if (_NSGetExecutablePath(self, &size) != 0 || realpath(self, resolved) == NULL) resolved[0] = '\0';

  char home[PATH_MAX + 8];
  char user[512];
  char grant[PATH_MAX + 32];
  snprintf(home, sizeof home, "HOME=%s", pw->pw_dir);
  snprintf(user, sizeof user, "USER=%s", pw->pw_name);
  snprintf(grant, sizeof grant, "BOOKMARK_SYNC_GRANT_TO=%s", resolved);
  char *const envp[] = {home, user, "PATH=/usr/bin:/bin:/usr/sbin:/sbin", grant, NULL};
  char *const argv[] = {NODE, SCRIPT, "--scheduled", NULL};

  pid_t pid;
  const int rc = posix_spawn(&pid, NODE, NULL, NULL, argv, envp);
  if (rc != 0) {
    fprintf(stderr, "bookmark-sync-launcher: cannot start %s: %s\n", NODE, strerror(rc));
    return 1;
  }
  int status;
  while (waitpid(pid, &status, 0) < 0) {
    if (errno != EINTR) {
      fprintf(stderr, "bookmark-sync-launcher: cannot wait for node: %s\n", strerror(errno));
      return 1;
    }
  }
  return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}
