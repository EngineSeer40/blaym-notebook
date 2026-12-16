"""The notebook registry: identity, the active instance, the heartbeat, durable records."""

from __future__ import annotations

import json
from itertools import count
from pathlib import Path

import pytest
from hypothesis import HealthCheck, given, settings, strategies as st

from blaym_notebook.recording.registry import DEFAULT_ALIVE_WINDOW_MS, Registry
from blaym_notebook.recording.registry_store import FolderRegistryStore
from blaym_notebook.testing.fakes import FakeClock
from blaym_notebook_types import NotebookFingerprint, NotebookRegistration

WINDOW = DEFAULT_ALIVE_WINDOW_MS


class Counter:
    def __init__(self, prefix="nb"):
        self._n = count(1)
        self._p = prefix

    def new(self):
        return f"{self._p}{next(self._n)}"


class Env:
    """A registry over a folder, a fake clock and a fake file system (a set of paths)."""

    def __init__(self, root: Path, files=None, probe=None, clock=None, ids=None):
        self.root = root
        self.files: set[str] = set() if files is None else files
        self.clock = clock or FakeClock()
        self.ids = ids or Counter()
        self.store = FolderRegistryStore(root)
        self.probe = probe
        self.reg = Registry(self.store, self.clock, self.ids, probe=probe, path_exists=self.files.__contains__)

    def restart(self):
        return Env(self.root, self.files, self.probe, self.clock, self.ids)


def registration(path="a.ipynb", instance="i1", ids=("c1", "c2"), source_hash="h", **kw):
    stable = kw.pop("stable", True)
    fp = NotebookFingerprint(
        nbformat="4.5" if stable else "4.4",
        sourceHash=source_hash,
        cellIds=list(ids) if stable else None,
    )
    return NotebookRegistration(
        path=path, editor="jupyterlab", instanceId=instance, cellIdsStable=stable,
        fingerprint=fp, cellAliases=kw.pop("aliases", {}), **kw,
    )


@pytest.fixture
def env(tmp_path):
    e = Env(tmp_path)
    e.files.add("a.ipynb")
    return e


def test_first_register_creates_a_record_with_recording_off(env):
    s = env.reg.register(registration())
    assert (s.recording, s.active, s.notebookId, s.explorationId) == (False, True, "nb1", "nb1")
    assert s.notices == [] and not s.needsRegister
    files = list((env.root / "notebooks").glob("*_metadata.json"))
    assert [f.name for f in files] == ["nb1_metadata.json"]
    data = json.loads(files[0].read_text())
    assert data["recording"] is False and data["path"] == "a.ipynb" and data["version"] == 2


def test_one_instance_records_a_notebook_and_a_stale_one_or_a_takeover_hands_it_over(env):
    env.reg.register(registration(instance="i1", setRecording=True))
    s = env.reg.register(registration(instance="i2", setRecording=False))
    assert (s.active, s.reason, s.holderInstanceId) == (False, "other_recorder_active", "i1")
    assert s.recording is True  # the refused instance changed nothing
    assert env.reg.gate_ingest("i1", "nb1") == "ok"
    assert env.reg.gate_ingest("i2", "nb1") == "not_active_recorder"
    env.clock._ms += WINDOW + 1  # the holder goes quiet
    s = env.reg.register(registration(instance="i2"))
    assert s.active and s.needsResync
    assert env.reg.gate_ingest("i1", "nb1") == "not_active_recorder"
    assert env.reg.status("nb1", "i1").active is False  # the old holder coming back does not take it back
    s = env.reg.register(registration(instance="i1", takeover=True))  # a takeover wins while the holder is alive
    assert s.active and s.needsResync
    assert env.reg.gate_ingest("i2", "nb1") == "not_active_recorder"


def test_rename_copy_and_move_follow_or_split_the_notebook_id(env):
    fp = dict(ids=("c1", "c2", "c3"), source_hash="edited")
    a = env.reg.register(registration(setRecording=True))
    env.reg.note_rename("a.ipynb", "b.ipynb")
    env.files.discard("a.ipynb")
    env.files.add("b.ipynb")
    again = env.reg.register(registration(path="b.ipynb", **fp))
    assert again.notebookId == a.notebookId and again.notices == []
    rec = env.store.load_all()[0]
    assert rec["path"] == "b.ipynb" and rec["previousPaths"] == ["a.ipynb"]
    env.files.add("copy.ipynb")  # a copy while the original exists is a new notebook
    c = env.reg.register(registration(path="copy.ipynb", instance="i2", **fp))
    assert c.notebookId != a.notebookId
    assert [n.code for n in c.notices] == ["copied"] and c.recording is False and c.active
    env.files.discard("b.ipynb")  # a move while the original is gone follows the id
    env.files.add("moved.ipynb")
    m = env.reg.register(registration(path="moved.ipynb", **fp))
    assert m.notebookId == a.notebookId and m.recording is True
    assert [n.code for n in m.notices] == ["moved"]
    assert len(env.store.load_all()) == 2


class _Probe:
    def __init__(self, cells):
        self.cells = cells

    def runs_open(self, exploration_id):
        return 0

    def cell_revisions(self, exploration_id):
        return dict(self.cells)

    def open_gaps(self, exploration_id):
        return []


def test_a_move_and_the_bind_list_measure_the_history_now_not_the_record(tmp_path):
    probe = _Probe({"c1": 1, "c2": 1})
    env = Env(tmp_path, probe=probe)
    env.files.add("a.ipynb")
    a = env.reg.register(registration(setRecording=True))  # registered with c1, c2
    probe.cells = {f"c{i}": 1 for i in range(1, 6)}  # work after the last open: the history now has c1..c5
    five = dict(ids=tuple(f"c{i}" for i in range(1, 6)), source_hash="later")
    env.files.add("copy.ipynb")  # (a) the original is present: a copy, listed for binding by what the history holds now
    c = env.reg.register(registration(path="copy.ipynb", instance="i2", **five))
    assert c.notebookId != a.notebookId and [n.code for n in c.notices] == ["copied"]
    listed = env.reg.candidates(c.notebookId, False)
    assert [(x["notebookId"], x["sharedCells"]) for x in listed] == [(a.notebookId, 1.0)]
    env.files.discard("a.ipynb")  # (b) the original is gone: the file is that notebook, moved
    env.files.add("moved.ipynb")
    m = env.reg.register(registration(path="moved.ipynb", instance="i3", **five))
    assert m.notebookId == a.notebookId and [n.code for n in m.notices] == ["moved"]


def test_aliases_and_liveness(env):
    s = env.reg.register(registration(aliases={"m1": "b1"}))
    assert env.reg.aliases(s.notebookId) == {"m1": "b1"}
    assert env.reg.alias_for(s.notebookId, "m1") == "b1" and env.reg.alias_for(s.notebookId, "zz") == "zz"
    env.reg.register(registration(aliases={"m1": "b2"}))
    assert env.reg.alias_for(s.notebookId, "m1") == "b2"
    assert env.reg.is_alive(s.notebookId)
    env.clock._ms += WINDOW + 1
    assert not env.reg.is_alive(s.notebookId)
    env.reg.status(s.notebookId, "i1")
    assert env.reg.is_alive(s.notebookId)
    assert not env.reg.is_alive("unknown")


def test_scan_marks_missing_and_never_deletes(env):
    env.reg.register(registration())
    env.files.discard("a.ipynb")
    assert env.reg.scan(env.files.__contains__) == ["nb1"]
    assert env.store.load_all()[0]["pathMissing"] is True
    env.files.add("a.ipynb")
    assert env.reg.scan(env.files.__contains__) == []
    assert env.store.load_all()[0]["pathMissing"] is False


# ---- durability ----------------------------------------------------------------------


class Crash(Exception):
    pass


def test_a_crash_while_writing_a_record_never_leaves_a_half_read_or_partial_record(tmp_path):
    e = Env(tmp_path)
    e.files.add("a.ipynb")
    e.reg.register(registration(setRecording=True))
    before = (tmp_path / "notebooks" / "nb1_metadata.json").read_bytes()

    class Faulty(FolderRegistryStore):
        def _commit(self, tmp, final):
            assert tmp.read_bytes()  # the temp file is fully written when the crash comes
            raise Crash

    faulty = Registry(Faulty(tmp_path), e.clock, e.ids, path_exists=e.files.__contains__)
    with pytest.raises(Crash):
        faulty.register(registration(instance="i7", setRecording=False))
    assert (tmp_path / "notebooks" / "nb1_metadata.json").read_bytes() == before
    assert not list((tmp_path / "notebooks").glob("*.tmp"))
    # an orphaned temp file from a real kill is ignored on load
    (tmp_path / "notebooks" / ".nb1_metadata.json.dead.tmp").write_text('{"half')
    assert e.restart().reg.register(registration()).recording is True
    # a crash on the first write leaves no record
    fresh = tmp_path / "fresh"
    fresh.mkdir()

    class FaultyFirst(FolderRegistryStore):
        def _commit(self, tmp, final):
            raise Crash

    r = Registry(FaultyFirst(fresh), FakeClock(), Counter(), path_exists=lambda p: True)
    with pytest.raises(Crash):
        r.register(registration())
    assert FolderRegistryStore(fresh).load_all() == []


def test_unknown_future_version_is_left_untouched_and_counted(tmp_path):
    folder = tmp_path / "notebooks"
    folder.mkdir()
    future = folder / "zz_metadata.json"
    future.write_text(json.dumps({"version": 99, "notebookId": "zz", "recording": True, "createdMs": 1,
                                  "fingerprint": {"nbformat": "4.5", "sourceHash": "h", "cellIds": ["c1", "c2"]},
                                  "path": "a.ipynb", "cellIdsStable": True, "extra": "kept"}))
    (folder / "bad_metadata.json").write_text("{not json")
    original = future.read_bytes()
    e = Env(tmp_path)
    e.files.add("a.ipynb")
    assert e.reg.counters["future_version"] == 1 and e.reg.counters["unreadable"] == 1
    s = e.reg.register(registration())
    assert s.notebookId != "zz" and s.recording is False  # the future record is not used
    assert future.read_bytes() == original


# ---- generated sequences -------------------------------------------------------------

PATHS = ["a", "b", "c"]
OPS = st.one_of(
    st.tuples(st.just("register"), st.sampled_from(PATHS), st.sampled_from(["i1", "i2", "i3"]),
              st.booleans(), st.sampled_from([0, 1, 2]), st.booleans()),
    st.tuples(st.just("close"), st.sampled_from(PATHS), st.sampled_from(["i1", "i2", "i3"])),
    st.tuples(st.just("heartbeat"), st.sampled_from(PATHS), st.sampled_from(["i1", "i2", "i3"])),
    st.tuples(st.just("rename"), st.sampled_from(PATHS), st.sampled_from(PATHS)),
    st.tuples(st.just("delete"), st.sampled_from(PATHS)),
    st.tuples(st.just("wait"), st.sampled_from([1_000, WINDOW // 2, WINDOW + 1])),
    st.tuples(st.just("restart")),
)
CELLS = [("c1", "c2"), ("c3", "c4"), ("c1", "c5")]


class _NoDelete(FolderRegistryStore):
    def delete(self, notebook_id):
        raise AssertionError("a record was deleted")


@settings(max_examples=50, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(st.lists(OPS, max_size=40))
def test_generated_sequences_keep_the_invariants(tmp_path_factory, ops):
    root = tmp_path_factory.mktemp("gen")
    files: set[str] = set()
    clock = FakeClock()
    ids = Counter()

    def build():
        return Registry(_NoDelete(root), clock, ids, path_exists=files.__contains__)

    reg = build()
    known: set[str] = set()
    for op in ops:
        kind = op[0]
        if kind == "register":
            _, path, inst, takeover, cells, _stable = op
            files.add(path)
            s = reg.register(registration(path=path, instance=inst, ids=CELLS[cells], takeover=takeover))
            known.add(s.notebookId)
            assert s.active == (reg.gate_ingest(inst, s.notebookId) == "ok")
        elif kind == "close":
            nb = reg.notebook_id_for_path(op[1])
            if nb:
                reg.close(nb, op[2])
        elif kind == "heartbeat":
            nb = reg.notebook_id_for_path(op[1])
            if nb:
                s = reg.status(nb, op[2])
                assert s.active == (reg.gate_ingest(op[2], nb) == "ok")
        elif kind == "rename":
            if op[1] in files and op[1] != op[2]:
                reg.note_rename(op[1], op[2])
                files.discard(op[1])
                files.add(op[2])
        elif kind == "delete":
            files.discard(op[1])
        elif kind == "wait":
            clock._ms += op[1]
        else:
            reg = build()
        # invariants
        records = FolderRegistryStore(root).load_all()
        rec_ids = [r["notebookId"] for r in records]
        assert len(rec_ids) == len(set(rec_ids))  # one record per notebook id
        assert known <= set(rec_ids)  # no record is ever deleted
        for nb in rec_ids:
            holders = [i for i in ("i1", "i2", "i3") if reg.gate_ingest(i, nb) == "ok"]
            assert len(holders) <= 1  # at most one active instance per notebook


MODEL_OPS = st.lists(st.one_of(
    st.tuples(st.just("register"), st.sampled_from(["i1", "i2", "i3"]), st.booleans()),
    st.tuples(st.just("heartbeat"), st.sampled_from(["i1", "i2", "i3"])),
    st.tuples(st.just("close"), st.sampled_from(["i1", "i2", "i3"])),
    st.tuples(st.just("wait"), st.sampled_from([1_000, WINDOW // 2, WINDOW + 1])),
), max_size=60)


@settings(max_examples=50, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(MODEL_OPS)
def test_active_instance_matches_a_simple_reference_model(tmp_path_factory, ops):
    from blaym_notebook.recording.registry_store import FolderRegistryStore
    clock = FakeClock()
    reg = Registry(FolderRegistryStore(tmp_path_factory.mktemp("m")), clock, Counter(), path_exists=lambda p: True)
    nb = None
    holder, seen = None, {}
    for op in ops:
        if op[0] == "wait":
            clock._ms += op[1]
            continue
        inst = op[1]
        now = clock.now_ms()
        if op[0] == "register":
            s = reg.register(registration(instance=inst, takeover=op[2]))
            nb = s.notebookId
            seen[inst] = now
            if holder is None or op[2] or now - seen.get(holder, -10**12) > WINDOW or holder == inst:
                holder = inst
            # (the model: a holder that was heard within the window keeps the notebook)
        elif nb is None:
            continue
        elif op[0] == "heartbeat":
            if inst not in seen:
                assert reg.status(nb, inst).needsRegister
                continue
            prev_seen = dict(seen)
            reg.status(nb, inst)
            seen[inst] = now
            if holder is None or holder == inst or now - prev_seen.get(holder, -10**12) > WINDOW:
                holder = inst
        else:
            reg.close(nb, inst)
            seen.pop(inst, None)
            if holder == inst:
                holder = None
        if nb is not None:
            assert [i for i in ("i1", "i2", "i3") if reg.gate_ingest(i, nb) == "ok"] == ([holder] if holder else [])


def test_an_adopted_notebook_is_a_clean_recording_record_the_watcher_ignores_and_register_finds(env):
    from blaym_notebook.recording.outside import OutsideChangeDetector, content_hash, parse_notebook

    nb = parse_notebook(json.dumps({"nbformat": 4, "nbformat_minor": 5, "metadata": {}, "cells": [
        {"id": "c1", "cell_type": "code", "source": "x = 1", "metadata": {}, "outputs": []}]}))
    digest = content_hash(nb)
    env.reg.adopt("blaym-demo/d.ipynb", "demo-id", nb, digest)
    assert env.reg.recording("demo-id") is False and env.reg.watched() == []
    assert env.reg.register(registration(path="blaym-demo/d.ipynb", ids=("c1",), setRecording=True)).recording
    assert env.reg.watched() == [("demo-id", "blaym-demo/d.ipynb", digest)]
    decision = OutsideChangeDetector(env.clock, env.ids, editor="jupyterlab", origin_id="w").inspect(
        "demo-id", "blaym-demo/d.ipynb", nb, digest, {})
    assert decision.kind == "ignore" and decision.event is None
    status = env.restart().reg.register(registration(path="blaym-demo/d.ipynb", ids=("c1",), source_hash="other"))
    assert status.notebookId == "demo-id" and status.recording


def test_the_same_file_seen_from_two_roots_stays_one_record_and_is_never_moved(tmp_path):
    files = {"/w/proj/nb.ipynb"}
    ids = Counter()
    clock = FakeClock()

    def open_from(root):
        base = root.rstrip("/") + "/"
        return Registry(FolderRegistryStore(tmp_path), clock, ids, root=root,
                        path_exists=lambda p: base + p in files, abs_exists=files.__contains__)

    first = open_from("/w/proj").register(registration(path="nb.ipynb"))
    wider = open_from("/w")
    status = wider.register(registration(path="proj/nb.ipynb"))
    assert status.notebookId == first.notebookId and status.notices == []
    rec = wider._records[first.notebookId]
    assert (rec["root"], rec["path"], rec["previousPaths"], rec["version"]) == ("/w", "proj/nb.ipynb", [], 2)
    assert open_from("/w").scan(lambda p: "/w/" + p in files) == []


def test_a_confident_match_gets_its_own_record_and_is_listed_a_partial_one_only_with_include_all(env):
    ids = tuple(f"c{i}" for i in range(10))
    a = env.reg.register(registration(ids=ids, setRecording=True))
    env.files.discard("a.ipynb")  # the original is gone
    env.files.add("half.ipynb")
    p = env.reg.register(registration(path="half.ipynb", ids=ids[:5] + ("x1", "x2", "x3", "x4", "x5")))
    assert p.notebookId != a.notebookId and p.recording is False and p.notices == []
    assert env.reg.candidates(p.notebookId, False) == []
    assert [c["notebookId"] for c in env.reg.candidates(p.notebookId, True)] == [a.notebookId]
    env.files.add("whole.ipynb")  # the whole file with the original gone is that notebook, moved
    w = env.reg.register(registration(path="whole.ipynb", instance="i2", ids=ids))
    assert w.notebookId == a.notebookId and [n.code for n in w.notices] == ["moved"]


def test_a_second_identical_register_writes_nothing(env):
    env.reg.register(registration())
    saves = []
    real = env.store.save
    env.store.save = lambda *a, **k: (saves.append(a), real(*a, **k))[1]
    env.clock._ms += 1000
    env.reg.register(registration())
    assert saves == []


@pytest.mark.parametrize("path,confine,refused", [
    ("/etc/a.ipynb", True, True), ("../a.ipynb", True, True), ("sub/../../a.ipynb", True, True),
    ("sub/a.ipynb", True, False), ("/etc/a.ipynb", False, False),
])
def test_a_path_outside_the_root_is_refused_only_when_confined(tmp_path, path, confine, refused):
    r = Registry(FolderRegistryStore(tmp_path), FakeClock(), Counter(), path_exists=lambda p: True, confine_paths=confine)
    if refused:
        with pytest.raises(ValueError):
            r.register(registration(path))
        assert r.notebook_id_for_path(path) is None
    else:
        assert r.register(registration(path)).notebookId
