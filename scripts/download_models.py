"""Download everything the tracks need so the demo runs offline (run through ./download.sh).

- Every `mobilint/...` repository named in backend/tracks/*/track.yaml (option values, defaults and
  server_command; the aries-rb builds) into HF_HUB_CACHE (./hf/hub, mounted read-only at /hf/hub in the backend
  container).
- The mblt_vision artifacts of track C (`vision_models` in track.yaml) into ./hf/mblt_model_zoo/aries-rb/<file>, the
  layout MBLT_Engine expects in ~/.mblt_model_zoo (mounted at /mblt_model_zoo, copied into the home of each run).

Older revisions are pruned right after each download to save disk space.
"""
import os
import re
import sys
from pathlib import Path
from typing import Dict, Iterable, List, Set

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("HF_HUB_CACHE", str(ROOT / "hf" / "hub"))
VISION_CACHE = Path(os.environ.get("QBLAB_VISION_CACHE", ROOT / "hf" / "mblt_model_zoo"))

import yaml  # noqa: E402
from huggingface_hub import hf_hub_download, scan_cache_dir, snapshot_download  # noqa: E402
from huggingface_hub.errors import EntryNotFoundError  # noqa: E402

BOARD = "aries-rb"
REPO_RE = re.compile(r"^mobilint/[A-Za-z0-9._-]+$")


def _strings(value) -> Iterable[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from _strings(item)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from _strings(item)


def repos_of(meta: dict) -> Set[str]:
    repos: Set[str] = set()
    for text in _strings({k: v for k, v in meta.items() if k != "vision_models"}):
        for token in text.split():
            if REPO_RE.match(token):
                repos.add(token)
    return repos


def prune(repo: str, keep: str) -> None:
    """Delete the cached revisions of repo other than keep. Blobs that keep still uses stay in place."""
    cache = scan_cache_dir()
    old = [rev.commit_hash for info in cache.repos if info.repo_type == "model" and info.repo_id == repo
           for rev in info.revisions if rev.commit_hash != keep]
    if old:
        strategy = cache.delete_revisions(*old)
        strategy.execute()
        print(f"Removed {len(old)} older revision(s) of {repo}, freed {strategy.expected_freed_size_str}")


def main() -> int:
    tracks_dir = ROOT / "backend" / "tracks"
    repos: Set[str] = set()
    vision_models: List[Dict[str, str]] = []
    for track_yaml in sorted(tracks_dir.glob("*/track.yaml")):
        meta = yaml.safe_load(track_yaml.read_text(encoding="utf-8")) or {}
        repos |= repos_of(meta)
        vision_models += list(meta.get("vision_models") or [])

    failed: List[str] = []
    for repo in sorted(repos):
        try:
            snapshot = Path(snapshot_download(repo))
        except Exception as exc:
            print(f"WARNING: {repo} was not downloaded: {exc}", file=sys.stderr)
            failed.append(repo)
            continue
        print(f"Downloaded {repo} ({snapshot.name})")
        prune(repo, snapshot.name)

    VISION_CACHE.mkdir(parents=True, exist_ok=True)
    for entry in vision_models:
        try:
            path = hf_hub_download(repo_id=entry["repo_id"], filename=entry["filename"], subfolder=BOARD,
                                   revision=entry.get("revision", "main"), local_dir=str(VISION_CACHE))
        except EntryNotFoundError:
            # aries-rb is the only board: without this file the Track C task cannot run offline.
            print(f"WARNING: {entry['repo_id']} has no {BOARD} build of {entry['filename']}", file=sys.stderr)
            failed.append(entry["repo_id"])
            continue
        except Exception as exc:
            print(f"WARNING: {entry['repo_id']} was not downloaded: {exc}", file=sys.stderr)
            failed.append(entry["repo_id"])
            continue
        print(f"Downloaded {entry['repo_id']} -> {path}")

    if failed:
        print("WARNING: not downloaded (private repositories need `hf auth login`): " + ", ".join(failed),
              file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
