"""Account selection for visitor code. Dropping privileges itself needs root and is exercised in the container."""
import os

import pytest

import sandbox

pytestmark = pytest.mark.skipif(not hasattr(os, "geteuid"), reason="POSIX accounts")


def test_plain_user_runs_scripts_as_itself(monkeypatch):
    monkeypatch.delenv("QBLAB_SANDBOX_USER", raising=False)
    monkeypatch.setattr(os, "geteuid", lambda: 1000)
    assert sandbox.from_env() is None


def test_root_without_an_account_is_refused(monkeypatch):
    monkeypatch.delenv("QBLAB_SANDBOX_USER", raising=False)
    monkeypatch.setattr(os, "geteuid", lambda: 0)
    with pytest.raises(sandbox.SandboxError):
        sandbox.from_env()


def test_account_needs_a_root_backend(monkeypatch):
    monkeypatch.setenv("QBLAB_SANDBOX_USER", "nobody")
    monkeypatch.setattr(os, "geteuid", lambda: 1000)
    with pytest.raises(sandbox.SandboxError):
        sandbox.from_env()


def test_root_and_unknown_accounts_are_refused(monkeypatch):
    monkeypatch.setattr(os, "geteuid", lambda: 0)
    for name in ("root", "no-such-account-qblab"):
        monkeypatch.setenv("QBLAB_SANDBOX_USER", name)
        with pytest.raises(sandbox.SandboxError):
            sandbox.from_env()


def test_named_account_is_resolved(monkeypatch):
    import pwd

    entry = next(e for e in pwd.getpwall() if e.pw_uid != 0 and e.pw_gid != 0)
    monkeypatch.setenv("QBLAB_SANDBOX_USER", entry.pw_name)
    monkeypatch.setattr(os, "geteuid", lambda: 0)
    box = sandbox.from_env()
    assert (box.uid, box.gid) == (entry.pw_uid, entry.pw_gid)
    command = box.wrap(["python", "npu.py"])
    assert command[0].endswith("setpriv") and command[-3:] == ["--", "python", "npu.py"]
    assert {f"--reuid={entry.pw_uid}", f"--regid={entry.pw_gid}", "--clear-groups", "--no-new-privs"} <= set(command)


def test_processes_are_found_by_the_uid_in_status():
    import subprocess
    import sys

    box = sandbox.Sandbox(user="me", uid=os.getuid(), gid=os.getgid())
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        found = box.processes()
        assert os.getpid() in found and child.pid in found
        assert sandbox.Sandbox(user="nobody-here", uid=2 ** 31 - 7, gid=1).processes() == {}
    finally:
        child.kill()
        child.wait()


@pytest.mark.skipif(not os.path.isdir("/proc/self/task"), reason="Linux /proc")
def test_process_with_an_exited_main_thread_still_counts():
    """Its status says `State: Z`, but a thread is alive: it must be seen (and killed), not taken for a zombie."""
    import subprocess
    import sys
    import time

    code = ("import ctypes, threading, time\n"
            "threading.Thread(target=time.sleep, args=(30,)).start()\n"
            "print('up', flush=True)\n"
            "ctypes.CDLL(None).syscall(60, 0)\n")  # exit(2) of the main thread only
    child = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE)
    try:
        assert child.stdout.readline().strip() == b"up"
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            with open(f"/proc/{child.pid}/status") as handle:
                if "State:\tZ" in handle.read():
                    break
            time.sleep(0.05)
        else:
            pytest.skip("the main thread did not become a zombie on this kernel")
        box = sandbox.Sandbox(user="me", uid=os.getuid(), gid=os.getgid())
        assert box.processes().get(child.pid) == "R"
    finally:
        child.kill()
        child.wait()


def test_remove_tree_handles_a_tree_deeper_than_the_recursion_limit(tmp_path):
    import sys

    root = tmp_path / "deep"
    root.mkdir()
    here = os.open(root, os.O_RDONLY)
    start = os.open(".", os.O_RDONLY)
    try:
        os.fchdir(here)
        for _ in range(sys.getrecursionlimit() + 500):
            os.mkdir("d")
            os.chdir("d")
    finally:
        os.fchdir(start)
        os.close(here)
        os.close(start)
    assert sandbox.remove_tree(root) and not root.exists()
