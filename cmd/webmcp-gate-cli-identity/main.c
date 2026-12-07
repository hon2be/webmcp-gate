#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>
#include <libproc.h>
#include <sys/proc_info.h>
#include <sys/socket.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

struct endpoint {
    int kind;
    uint64_t handle, peer;
};

static struct endpoint endpoint(pid_t pid, int fd, int kind) {
    struct pipe_fdinfo pipe;
    if (kind == PROX_FDTYPE_PIPE &&
        proc_pidfdinfo(pid, fd, PROC_PIDFDPIPEINFO, &pipe, sizeof(pipe)) == sizeof(pipe))
        return (struct endpoint){kind, pipe.pipeinfo.pipe_handle, pipe.pipeinfo.pipe_peerhandle};
    struct socket_fdinfo socket;
    if (kind == PROX_FDTYPE_SOCKET &&
        proc_pidfdinfo(pid, fd, PROC_PIDFDSOCKETINFO, &socket, sizeof(socket)) == sizeof(socket) &&
        socket.psi.soi_family == AF_UNIX && socket.psi.soi_kind == SOCKINFO_UN)
        return (struct endpoint){kind, socket.psi.soi_so, socket.psi.soi_proto.pri_un.unsi_conn_so};
    return (struct endpoint){0};
}

static int peers(struct endpoint a, struct endpoint b) {
    return a.kind == b.kind && a.handle && a.peer && a.handle == b.peer && a.peer == b.handle;
}

static int holds_stdio(pid_t relay, pid_t parent) {
    struct endpoint channels[2];
    for (int fd = 0; fd < 2; ++fd) {
        channels[fd] = endpoint(relay, fd, PROX_FDTYPE_PIPE);
        if (!channels[fd].handle) channels[fd] = endpoint(relay, fd, PROX_FDTYPE_SOCKET);
        if (!channels[fd].handle || !channels[fd].peer) return 0;
    }
    int size = proc_pidinfo(parent, PROC_PIDLISTFDS, 0, NULL, 0);
    if (size <= 0 || size > 8*1024*1024) return 0;
    size += 32 * sizeof(struct proc_fdinfo);
    struct proc_fdinfo *fds = malloc(size);
    if (!fds) return 0;
    int bytes = proc_pidinfo(parent, PROC_PIDLISTFDS, 0, fds, size);
    int found = 0;
    for (int i = 0; bytes > 0 && i < bytes / (int)sizeof(*fds) && found != 3; ++i) {
        struct endpoint other = endpoint(parent, fds[i].proc_fd, fds[i].proc_fdtype);
        for (int fd = 0; fd < 2; ++fd) if (peers(channels[fd], other)) found |= 1 << fd;
    }
    free(fds);
    return found == 3;
}

static const char *signed_cli(pid_t pid) {
    CFNumberRef value = CFNumberCreate(NULL, kCFNumberIntType, &pid);
    const void *keys[] = { kSecGuestAttributePid }, *values[] = { value };
    CFDictionaryRef attrs = CFDictionaryCreate(NULL, keys, values, 1,
        &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    SecCodeRef code = NULL;
    OSStatus status = SecCodeCopyGuestWithAttributes(NULL, attrs, kSecCSDefaultFlags, &code);
    CFRelease(attrs);
    CFRelease(value);
    if (status != errSecSuccess) return NULL;
    struct { const char *name; CFStringRef requirement; } candidates[] = {
        {"codex", CFSTR("anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"2DC432GLL2\" and identifier \"codex\"")},
        {"claude-code", CFSTR("anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"Q6L2SF6YDW\" and identifier \"com.anthropic.claude-code\"")}
    };
    const char *result = NULL;
    for (size_t i = 0; i < sizeof(candidates)/sizeof(*candidates); ++i) {
        SecRequirementRef requirement = NULL;
        if (SecRequirementCreateWithString(candidates[i].requirement, kSecCSDefaultFlags, &requirement) != errSecSuccess) continue;
        status = SecCodeCheckValidity(code, kSecCSStrictValidate, requirement);
        CFRelease(requirement);
        if (status == errSecSuccess) { result = candidates[i].name; break; }
    }
    CFRelease(code);
    return result;
}

int main(void) {
    pid_t relay = getppid();
    struct proc_bsdinfo info = {0}, after = {0};
    if (proc_pidinfo(relay, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) != sizeof(info)) return 1;
    pid_t parent = info.pbi_ppid;
    if (parent <= 1 || !holds_stdio(relay, parent)) return 1;
    const char *name = signed_cli(parent);
    if (!name || !holds_stdio(relay, parent) || getppid() != relay ||
        proc_pidinfo(relay, PROC_PIDTBSDINFO, 0, &after, sizeof(after)) != sizeof(after) ||
        after.pbi_ppid != (uint32_t)parent) return 1;
    puts(name);
    return 0;
}
