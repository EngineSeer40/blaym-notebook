"""Jupyter AI chat files: the reader, turn stamps, a half-written file, and storage in a history."""

import json
import shutil
from pathlib import Path

from blaym_jupyter.adapters.jupyter.chat import JupyterAiReader, install_chat_watcher

from blaym_notebook.recording.chat import ChatDetector
from blaym_notebook.recording.chat_watcher import ChatWatcher

from .test_contents import history, make_notebook, settle, start_recording

FIXTURE = Path(__file__).parent / "ai_add_and_run.chat"  # a real chat: add a cell to wr.ipynb, run it
FIXTURE_330 = FIXTURE.with_name("ai_add_and_run_330.chat")  # the same chat as Jupyter AI 3.3.0 lays it out
NEW_CELL = "f31bf089-8192-4a81-bbfc-400b1c0814c3"  # the id Jupyter gave the added cell


class Registry:
    """The registry's part the reader uses: `wr.ipynb` is recorded as `nb-1`, its cell known as `c9`."""

    def notebook_id_for_path(self, path):
        return "nb-1" if path == "wr.ipynb" else None

    def recording(self, notebook_id):
        return True

    def alias_for(self, notebook_id, cell_id):
        return "c9" if cell_id == NEW_CELL else cell_id


class Sink:
    def __init__(self):
        self.writes = []

    def submit(self, write):
        self.writes.append(write)


class Scheduler:
    def call_later(self, ms, fn):
        return lambda: None


class Ids:
    n = 0

    def new(self):
        Ids.n += 1
        return f"00000000-0000-4000-8000-{Ids.n:012d}"


class Clock:
    def now_ms(self):
        return 1000


def test_the_real_chat_gives_messages_neutral_tool_calls_with_blaym_ids_and_turns(tmp_path):
    shutil.copy(FIXTURE, tmp_path / "a.chat")
    messages = JupyterAiReader(Registry(), tmp_path)(tmp_path / "a.chat")["nb-1"]
    prompts = [m for m in messages if m.sender_kind == "person"]
    assert len(messages) == 5 and len(prompts) == 1 and prompts[0].turn_id == prompts[0].message_id
    assert all(m.turn_id == prompts[0].message_id and m.conversation_id == "626e17551264405da3d98d96117f27ae"
               for m in messages)
    calls = [c for m in messages for c in m.tool_calls]
    by_title = {c["title"].rsplit("__", 1)[-1]: c for c in calls}
    added = by_title["add_cell"]
    assert (added["action"], added["code"], added["cellId"], added["status"]) == (
        "added", "print(1)", "c9", "completed")
    assert by_title["run_cell"]["action"] == "ran" and by_title["run_cell"]["cellId"] == "c9"
    assert by_title["ToolSearch"]["action"] == "other" and "cellId" not in by_title["ToolSearch"]
    assert any(m.agent_session_id for m in messages if m.sender_kind == "agent")


def test_messages_after_a_prompt_carry_its_turn_until_the_next_prompt(tmp_path):
    chat = json.loads(FIXTURE.read_text())
    first, reply = chat["messages"][0], chat["messages"][1]
    second = {**first, "id": "p2", "time": first["time"] + 100}
    insert = {"tool_call_id": "t-ins", "title": "mcp__Jupyter_MCP_Server__insert_cell", "status": "completed",
              "raw_input": {"file_path": "wr.ipynb", "content": "print(2)"},
              "raw_output": json.dumps({"result": {"cellId": NEW_CELL}})}
    late = {**reply, "id": "r2", "time": first["time"] + 101, "metadata": {"tool_calls": [insert]}}
    chat["messages"] = [first, reply, second, late]  # the reply holds the add and run calls
    (tmp_path / "b.chat").write_text(json.dumps(chat))
    messages = JupyterAiReader(Registry(), tmp_path)(tmp_path / "b.chat")["nb-1"]
    assert [m.turn_id for m in messages] == [first["id"], first["id"], "p2", "p2"]
    (call,) = messages[3].tool_calls
    assert (call["action"], call["cellId"], call["code"]) == ("added", "c9", "print(2)")


def test_a_330_chat_gives_the_same_tool_calls_as_a_320_chat(tmp_path):
    def read(fixture):
        shutil.copy(fixture, tmp_path / "a.chat")
        messages = JupyterAiReader(Registry(), tmp_path)(tmp_path / "a.chat").get("nb-1", [])
        return [(m.message_id, m.tool_calls) for m in messages]

    old = read(FIXTURE)
    assert any(calls for _, calls in old) and read(FIXTURE_330) == old


def test_an_added_cell_takes_the_results_id_and_notebook_path_links_a_chat(tmp_path):
    def read(title, raw_input, result):
        call = {"toolCallId": "t", "title": f"mcp__jupyter__{title}", "status": "completed",
                "rawInput": raw_input, "rawOutput": json.dumps({"result": result})}
        components = {"application/vnd.jupyter.chat.components": {"toolCalls": [call]}}
        message = {"id": "m", "sender": "bot", "body": "", "mime_model": {"metadata": components}}
        (tmp_path / "d.chat").write_text(json.dumps({"messages": [message]}))
        ((got,),) = [m.tool_calls for m in JupyterAiReader(Registry(), tmp_path)(tmp_path / "d.chat")["nb-1"]]
        return got

    beside = {"file_path": "wr.ipynb", "cell_id": "neighbour", "content": "print(2)"}
    for title in ("add_cell", "insert_cell"):
        assert read(title, beside, {"cellId": NEW_CELL})["cellId"] == "c9"
        assert "cellId" not in read(title, beside, {})
    read("read_notebook_cells", {"notebook_path": "wr.ipynb"}, [])


def test_a_half_written_chat_keeps_the_last_good_read(tmp_path):
    path = tmp_path / "c.chat"
    shutil.copy(FIXTURE, path)
    sink = Sink()
    watcher = ChatWatcher(Registry(), sink, ChatDetector(Clock(), Ids(), editor="jupyterlab"),
                          JupyterAiReader(Registry(), tmp_path), lambda nb: [], Scheduler(), tmp_path,
                          suffix=".chat")
    watcher.check("c.chat")
    first = [e["type"] for w in sink.writes for e in w.events]
    assert first == ["chat_message_added"] * 5
    path.write_text(path.read_text()[:300])  # cut in the middle
    watcher.check("c.chat")  # looks once more later
    assert len(sink.writes) == 1
    watcher.check("c.chat", 1)
    gap = [e["type"] for e in sink.writes[-1].events]
    assert gap == ["recording_gap_started"] and sink.writes[-1].events[0]["payload"]["source"] == "chat"
    shutil.copy(FIXTURE, path)
    watcher.check("c.chat")
    assert [e["type"] for e in sink.writes[-1].events] == ["recording_gap_ended"]  # nothing re-added


def test_a_linked_or_oversized_chat_file_is_not_read(tmp_path, monkeypatch, caplog):
    from blaym_notebook.recording import chat_watcher
    (tmp_path / "real.chat").write_text("{}")
    (tmp_path / "link.chat").symlink_to(tmp_path / "real.chat")
    (tmp_path / "big.chat").write_text("x" * 50)
    monkeypatch.setattr(chat_watcher, "CHAT_FILE_MAX_BYTES", 10)
    watcher = ChatWatcher(Registry(), Sink(), ChatDetector(Clock(), Ids(), editor="jupyterlab"),
                          JupyterAiReader(Registry(), tmp_path), lambda nb: [], Scheduler(), tmp_path,
                          suffix=".chat")
    with caplog.at_level("WARNING", logger="blaym_notebook.chat_watcher"):
        assert [p for p, _ in watcher._chat_files("")] == ["real.chat"]
        watcher._chat_files("")
    assert [r.getMessage().count("big.chat") for r in caplog.records] == [1]
    monkeypatch.setattr(chat_watcher, "CHAT_FILE_MAX_BYTES", 10_000_000)
    assert sorted(p for p, _ in watcher._chat_files("")) == ["big.chat", "real.chat"]


async def test_a_chat_naming_a_recorded_notebook_is_stored_in_its_history(jp_fetch, jp_serverapp, jp_root_dir):
    make_notebook(jp_root_dir, "wr.ipynb")
    exp = await start_recording(jp_fetch, "wr.ipynb")
    host = await settle(jp_serverapp)
    shutil.copy(FIXTURE, jp_root_dir / "wr.chat")
    watcher = install_chat_watcher(jp_serverapp, host)
    try:
        watcher.check("wr.chat")
        await settle(jp_serverapp)
        _, state = history(host, exp)
        assert len(state["chat"]) == 5
        assert {c["action"] for m in state["chat"] for c in m.get("toolCalls") or []} == {"added", "ran", "other"}
    finally:
        watcher.close()
