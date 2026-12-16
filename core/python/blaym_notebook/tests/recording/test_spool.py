import json

from blaym_notebook.recording.spool import SpoolReader


def _line(kind: str, **fields) -> bytes:
    return (json.dumps({"kind": kind, **fields}) + "\n").encode()


def test_reader_retries_a_partial_line_from_its_start(tmp_path):
    path = tmp_path / "k1-1.jsonl"
    path.write_bytes(_line("spool_started", kernel_id="k1") + b'{"kind":"execute_request"')
    reader = SpoolReader(tmp_path)

    first = reader.read_available()
    assert [item.record["kind"] for item in first] == ["spool_started"]

    with path.open("ab") as output:
        output.write(b',"msg_id":"m1"}\n')
    second = reader.read_available()
    assert [item.record["kind"] for item in second] == ["execute_request"]
    assert second[0].record["msg_id"] == "m1"


def test_reader_removes_spool_only_when_final_record_is_acknowledged(tmp_path):
    path = tmp_path / "k1-1.jsonl"
    path.write_bytes(_line("spool_started", kernel_id="k1") + _line("wrapper_exit"))
    reader = SpoolReader(tmp_path)

    records = reader.read_available()
    assert [item.record["kind"] for item in records] == ["spool_started", "wrapper_exit"]
    assert not reader.remove_completed(records[0])
    assert path.exists()
    assert reader.remove_completed(records[1])
    assert not path.exists()


def test_reader_retains_spool_without_wrapper_exit(tmp_path):
    path = tmp_path / "k1-1.jsonl"
    path.write_bytes(_line("spool_started", kernel_id="k1") + _line("execute_request"))
    reader = SpoolReader(tmp_path)

    records = reader.read_available()
    assert len(records) == 2
    assert not any(item.complete for item in records)
    assert path.exists()

