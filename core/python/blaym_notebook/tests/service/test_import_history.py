"""A bundled history exported from one store and imported again, under new ids."""

from __future__ import annotations

import json
import shutil

import pytest

from blaym_notebook_types import RenameBranchRequest, StateAtRequest

from blaym_notebook.service.bundle import load_bundle, tip_hash, tip_hashes, write_bundle
from blaym_notebook.service.core import ImportFailed
from blaym_notebook.tests.history.scenario import Scenario, output_item
from blaym_notebook.tests.service.helpers import TOKEN, Rig, recorder, replay

CHART = b"\x89PNG not really a chart" * 2000  # over the inline size: the item points at a blob


def source(tmp_path):
    """A history with two branches, a chart blob, a pasted cell and an output that arrived by
    outside change (a `snapshot:` group), exported to a bundle folder."""
    rig, s = Rig(), Scenario()
    chart = rig.service.put_blob(TOKEN, rig.exp, CHART)
    s.start(cells=[("c1", "x = 1")])
    run = s.run("c1")
    out = s.output(run, "chart")
    item = {**output_item("chart"), "contentHash": chart.contentHash, "sizeBytes": len(CHART)}
    s.events[-1] = out.model_copy(update={"payload": out.payload.model_copy(update={
        "item": type(out.payload.item).model_validate(item)})})
    s.finish(run)
    s.insert("c2", "y = 2", outputs=["pasted"])
    s.branch_from(s.tick, "alt")
    s.edit("c1", "x = 2")
    ids = replay(rig, s.events)
    outside = recorder(s.on("main").outside_change([("c1", "x = 1"), ("c2", "y = 2"), ("c3", "z = 3")]))
    outside["payload"]["cells"][2]["outputs"] = [{
        "runId": f"snapshot:{outside['eventId']}", "items": [output_item("from file")]}]
    assert rig.outcomes([outside], target=ids["main"])[0].status == "accepted"
    rig.service.rename_branch(TOKEN, RenameBranchRequest(
        explorationId=rig.exp, branchId=ids["alt"], name="the alternative"))
    switch_off = recorder(s.on("main").gap_start(reason="switched_off"))  # the owner's end-of-recording switch-off
    assert rig.outcomes([switch_off], target=ids["main"])[0].status == "accepted"
    bundle = write_bundle(tmp_path / "bundle", rig.events, rig.blobs, rig.exp)
    return rig, ids, bundle


def tips_of(rig, exploration_id):
    return {b.branch_id: tip_hash(rig.service.state_at(TOKEN, StateAtRequest(
        explorationId=exploration_id, branchId=b.branch_id, tick=rig.events.tip_tick(exploration_id))).state)
        for b in rig.events.branches(exploration_id)}


def test_a_bundle_imported_twice_gives_two_histories_that_rebuild_like_the_source(tmp_path):
    rig, ids, bundle = source(tmp_path)
    kept = rig.stored()[:-1]  # the trailing switch-off is left out of the bundle
    assert rig.stored()[-1].type == "recording_gap_started" and len(bundle.events) == len(kept) and len(bundle.branches) == 2
    for name in ("one", "two"):
        rig.service.import_history(TOKEN, bundle.folder, name)
    old_ids = {str(e.eventId) for e in rig.stored()}
    new_ids = []
    for name in ("one", "two"):
        copy = rig.events.events_for(name)
        new_ids += [str(e.eventId) for e in copy]
        assert tip_hashes(copy) == bundle.tips == tip_hashes(kept)
        assert [e.tick for e in copy] == [e.tick for e in kept]
        assert not any(e.type == "recording_gap_started" for e in copy)
        assert rig.events.branch_names(name) == {ids["alt"]: "the alternative"}
        assert rig.events.exploration(name).active_branch_id == rig.root
        main_tip = rig.service.state_at(TOKEN, StateAtRequest(
            explorationId=name, branchId=ids["main"], tick=rig.events.tip_tick(name))).state
        groups = [g.runId for c in main_tip.notebook.cells for g in c.outputs]
        assert {g.split(":")[0] for g in groups} == {"run-1", "pasted", "snapshot"}  # groups follow the new event ids
        assert not any(g.split(":", 1)[-1] in old_ids for g in groups)
    assert len(set(new_ids)) == len(new_ids) and not old_ids & set(new_ids)
    assert rig.blobs.read("one", next(h for _, h in rig.blobs._blobs if _ == "one")) == CHART


def test_a_bundle_with_a_wrong_blob_or_a_wrong_tip_hash_is_refused_and_registers_nothing(tmp_path):
    rig, _, bundle = source(tmp_path)
    bad_blob = tmp_path / "bad_blob"
    shutil.copytree(bundle.folder, bad_blob)
    blob = next((bad_blob / "blobs").iterdir())
    blob.write_bytes(blob.read_bytes() + b"tampered")
    bad_tip = tmp_path / "bad_tip"
    shutil.copytree(bundle.folder, bad_tip)
    data = json.loads((bad_tip / "history.json").read_text())
    data["tips"][next(iter(data["tips"]))] = "0" * 64
    (bad_tip / "history.json").write_text(json.dumps(data))
    for name, folder in (("blob-refused", bad_blob), ("tip-refused", bad_tip)):
        with pytest.raises(ImportFailed):
            rig.service.import_history(TOKEN, folder, name)
        assert rig.events.exploration(name) is None and rig.events.events_for(name) == []
        assert rig.service.state_at(TOKEN, StateAtRequest(explorationId=name, branchId="x", tick=1)).status == "missing_events"
