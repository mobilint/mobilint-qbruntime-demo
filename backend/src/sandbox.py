"""The unprivileged account that visitor code runs under.

guard.py is a usability filter, not a security boundary: the allowed libraries (numpy, torch, cv2, PIL) read and
write files and unpickle data on their own, so an accepted script must be assumed able to run arbitrary code. The
boundary is this account plus the container settings in docker-compose.yml (no `privileged`, only the NPU device
node, read-only source and model mounts).

In the image QBLAB_SANDBOX_USER names the account and the backend (root) drops to it for every process it spawns for
a run. Without the variable the backend runs scripts as itself, which is the developer / test setup; a root backend
refuses to do that.
"""
import logging
import os
import shutil
import signal
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence

log = logging.getLogger("qblab.sandbox")

# World-writable places a script can leave files in; emptied of the sandbox account's files after every run.
SCRATCH_DIRS = ("/tmp", "/var/tmp", "/dev/shm", "/dev/mqueue", "/run/lock")
FREEZE_WINDOW_S = 0.5
# System V IPC objects outlive the processes that made them: /proc/sysvipc/<kind> lists them, ipcrm <flag> removes one.
SYSV_IPC = (("shm", "-m"), ("sem", "-s"), ("msg", "-q"))


class SandboxError(RuntimeError):
    pass


@dataclass(frozen=True)
class Sandbox:
    user: str
    uid: int
    gid: int
    setpriv: str = "setpriv"

    def wrap(self, command: Sequence[str]) -> List[str]:
        """The command started as this account: no supplementary groups, no capabilities, no way to regain any.

        setpriv (util-linux) execs the command after switching, so this works with every event loop; uvloop, which
        uvicorn uses, does not take the `user=` / `group=` arguments of subprocess.
        """
        return [self.setpriv, f"--reuid={self.uid}", f"--regid={self.gid}", "--clear-groups", "--no-new-privs",
                "--inh-caps=-all", "--", *command]

    def own(self, path: Path, mode: int = 0o700) -> None:
        os.chown(path, self.uid, self.gid)
        os.chmod(path, mode)

    def own_tree(self, root: Path) -> None:
        for directory, _, files in os.walk(root):
            os.chown(directory, self.uid, self.gid, follow_symlinks=False)
            for name in files:
                os.chown(os.path.join(directory, name), self.uid, self.gid, follow_symlinks=False)

    def processes(self) -> Dict[int, str]:
        """pid -> "T" (every thread stopped) or "R" for each live process of the account, whatever session or
        process group it moved to.

        The account is taken from the `Uid:` line of /proc/<pid>/status (real, effective, saved, filesystem), which
        a process cannot hide. A process counts as dead only when all of its threads are zombies: a thread group
        whose main thread has exited shows `State: Z` in its own status while the other threads keep running.
        """
        found: Dict[int, str] = {}
        for entry in os.scandir("/proc"):
            if not entry.name.isdigit():
                continue
            try:
                uids = {int(value) for value in _status_fields(os.path.join(entry.path, "status"))["Uid"].split()}
                if self.uid not in uids:
                    continue
                states = set()
                for task in os.scandir(os.path.join(entry.path, "task")):
                    try:
                        states.add(_status_fields(os.path.join(task.path, "status"))["State"].split()[0])
                    except (OSError, KeyError, IndexError):
                        continue  # the thread ended while it was read
            except (OSError, KeyError, ValueError):
                continue  # the process went away while it was read
            states.discard("Z")
            states.discard("X")
            if states:
                found[int(entry.name)] = "T" if states <= {"T", "t"} else "R"
        return found

    def _signal(self, pids: Iterable[int], sig: int) -> None:
        for pid in pids:
            try:
                os.kill(pid, sig)
            except (ProcessLookupError, PermissionError):
                pass

    def kill_all(self, timeout: float = 5.0) -> bool:
        """Kills every process of the account. Returns whether none is left.

        Killing a snapshot would lose against a script that keeps forking, so the processes are frozen first: a
        stopped process cannot fork, each pass can only miss what was born during that pass, and the container's
        pids limit bounds how many there can be. Once a pass finds nothing running, or after FREEZE_WINDOW_S (a
        process in an uninterruptible wait never shows up as stopped), everything is killed on every pass.
        """
        started = time.monotonic()
        deadline = started + timeout
        while True:
            processes = self.processes()
            if not processes:
                return True
            now = time.monotonic()
            if now >= deadline:
                return False
            running = [pid for pid, state in processes.items() if state != "T"]
            self._signal(running, signal.SIGSTOP)
            if not running or now - started >= min(FREEZE_WINDOW_S, timeout / 2):
                self._signal(processes, signal.SIGKILL)
            time.sleep(0.01)

    def purge_ipc(self) -> None:
        """Removes the System V shared memory, semaphores and message queues the account created.

        ipcrm runs as the account itself: only the owner of an object (or CAP_SYS_ADMIN, which the container does
        not have) may remove it.
        """
        ipcrm = shutil.which("ipcrm")
        if ipcrm is None:
            log.warning("ipcrm not found; System V IPC objects of %s are not removed", self.user)
            return
        for kind, flag in SYSV_IPC:
            try:
                with open(f"/proc/sysvipc/{kind}") as handle:
                    header = handle.readline().split()
                    rows = [line.split() for line in handle]
                uid_column = header.index("uid")
            except (OSError, ValueError):
                continue
            # `uid` can be reassigned by the owner (IPC_SET); `cuid`, the creator, cannot.
            owner_columns = [uid_column] + ([header.index("cuid")] if "cuid" in header else [])
            for row in rows:
                if any(len(row) > column and row[column] == str(self.uid) for column in owner_columns):
                    done = subprocess.run(self.wrap([ipcrm, flag, row[1]]), stdin=subprocess.DEVNULL,
                                          capture_output=True, text=True)
                    if done.returncode != 0:
                        log.warning("could not remove %s %s of %s: %s", kind, row[1], self.user, done.stderr.strip())

    def purge_scratch(self, directories: Iterable[str] = SCRATCH_DIRS) -> None:
        for directory in directories:
            try:
                entries = list(os.scandir(directory))
            except OSError:
                continue
            for entry in entries:
                try:
                    if entry.stat(follow_symlinks=False).st_uid != self.uid:
                        continue
                    if entry.is_dir(follow_symlinks=False):
                        remove_tree(entry.path)
                    else:
                        os.unlink(entry.path)
                except OSError:
                    continue


def remove_tree(path) -> bool:
    """Deletes a directory tree a script may have shaped. Returns whether it is gone.

    shutil.rmtree recurses once per directory level on Python 3.12 and raises RecursionError on a tree nested a
    few thousand levels deep; `rm -rf` walks any depth.
    """
    path = str(path)
    try:
        shutil.rmtree(path, ignore_errors=True)
    except RecursionError:
        pass
    if os.path.lexists(path):
        subprocess.run(["rm", "-rf", "--", path], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL)
    gone = not os.path.lexists(path)
    if not gone:
        log.error("could not remove %s", path)
    return gone


def _status_fields(path: str) -> Dict[str, str]:
    with open(path, "r", errors="replace") as handle:
        return dict(line.split(":", 1) for line in handle if ":" in line)


def from_env() -> Optional[Sandbox]:
    """The account named by QBLAB_SANDBOX_USER; None when scripts run as the backend's own (non-root) user."""
    is_root = hasattr(os, "geteuid") and os.geteuid() == 0
    name = os.environ.get("QBLAB_SANDBOX_USER", "").strip()
    if not name:
        if is_root:
            raise SandboxError("the backend runs as root: set QBLAB_SANDBOX_USER to an unprivileged account, "
                               "visitor code is never executed as root")
        return None
    if not is_root:
        raise SandboxError(f"QBLAB_SANDBOX_USER={name} needs a root backend to switch accounts; unset it to run "
                           "scripts as the current user")
    import pwd  # POSIX only

    try:
        entry = pwd.getpwnam(name)
    except KeyError:
        raise SandboxError(f"QBLAB_SANDBOX_USER={name}: no such account") from None
    if entry.pw_uid == 0 or entry.pw_gid == 0:
        raise SandboxError(f"QBLAB_SANDBOX_USER={name} is a root account")
    setpriv = shutil.which("setpriv")
    if setpriv is None:
        raise SandboxError("setpriv (util-linux) is needed to start scripts as another account")
    return Sandbox(user=name, uid=entry.pw_uid, gid=entry.pw_gid, setpriv=setpriv)
