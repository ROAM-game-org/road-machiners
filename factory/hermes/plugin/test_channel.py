import asyncio
import importlib.util
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

plugin_dir = Path(__file__).parent
spec = importlib.util.spec_from_file_location("factory_plugin_channel", plugin_dir / "__init__.py", submodule_search_locations=[str(plugin_dir)])
plugin = importlib.util.module_from_spec(spec)
sys.modules["factory_plugin_channel"] = plugin
spec.loader.exec_module(plugin)
channel = sys.modules["factory_plugin_channel.channel"]
public = sys.modules["factory_plugin_channel.public"]

COMMITTEE_CHAT = "-100"
DISCUSSION = "-200"
PROPOSAL_CHAT = "-300"
CHANNEL = -1009
PLAYER_CHATS = (DISCUSSION, PROPOSAL_CHAT)
CFG = plugin.Config("/inbox", "/state", COMMITTEE_CHAT, None, DISCUSSION, PROPOSAL_CHAT, "/pub")
BOT = public.Bot(555, "roam_bot")


def chat(chat_id, kind="supergroup"):
    return {"id": int(chat_id), "type": kind}


def channel_post(kind="channel_post", text="Release 2.152 is out. @roam_bot publish it"):
    return {"update_id": 1, kind: {"message_id": 17, "date": 1, "chat": chat(CHANNEL, "channel"), "sender_chat": chat(CHANNEL, "channel"), "text": text}}


def mirrored(chat_id, text="Release 2.152 is out"):
    return {"update_id": 2, "message": {
        "message_id": 90, "date": 1, "chat": chat(chat_id), "from": {"id": 777000, "is_bot": False, "first_name": "Telegram"},
        "sender_chat": chat(CHANNEL, "channel"), "is_automatic_forward": True, "text": text,
        "forward_origin": {"type": "channel", "chat": chat(CHANNEL, "channel"), "message_id": 17, "date": 1},
    }}


def sent_as_channel(chat_id, text="@roam_bot approve 568"):
    return {"update_id": 3, "message": {
        "message_id": 91, "date": 1, "chat": chat(chat_id), "from": {"id": 136817688, "first_name": "Channel"},
        "sender_chat": chat(CHANNEL, "channel"), "text": text,
    }}


def person(chat_id, text, **extra):
    return {"update_id": 4, "message": {
        "message_id": 92, "date": 1, "chat": chat(chat_id), "from": {"id": 42, "is_bot": False, "first_name": "Ann"}, "text": text, **extra,
    }}


@pytest.mark.parametrize("kind", ["channel_post", "edited_channel_post"])
def test_a_post_in_the_channel_itself_is_stopped(kind):
    assert channel.stops_channel_post(channel_post(kind), PLAYER_CHATS) is True


def test_an_automatic_forward_of_a_channel_post_is_stopped_in_the_committee_chat_and_elsewhere():
    assert channel.stops_channel_post(mirrored(COMMITTEE_CHAT), PLAYER_CHATS) is True
    assert channel.stops_channel_post(mirrored("-777"), PLAYER_CHATS) is True


def test_a_message_sent_as_the_channel_is_stopped_outside_the_player_chats():
    assert channel.stops_channel_post(sent_as_channel(COMMITTEE_CHAT), PLAYER_CHATS) is True


@pytest.mark.parametrize("chat_id", PLAYER_CHATS)
def test_the_player_chats_are_left_to_the_public_handler_so_the_forward_event_is_still_recorded(chat_id):
    assert channel.stops_channel_post(mirrored(chat_id), PLAYER_CHATS) is False
    assert channel.stops_channel_post(sent_as_channel(chat_id), PLAYER_CHATS) is False


@pytest.mark.parametrize("chat_id", PLAYER_CHATS)
def test_the_public_handler_keeps_a_forward_or_channel_message_from_hermes(chat_id, tmp_path):
    cfg = plugin.Config(str(tmp_path / "inbox"), str(tmp_path / "state"), COMMITTEE_CHAT, None, DISCUSSION, PROPOSAL_CHAT, str(tmp_path / "public-inbox"))
    assert public.handle_public_update(mirrored(chat_id, "@roam_bot publish"), cfg, BOT) is True
    assert public.handle_public_update(sent_as_channel(chat_id), cfg, BOT) is True
    assert public.stops_hermes(sent_as_channel(chat_id), cfg, BOT) is True


def test_a_channel_sender_without_a_bot_flag_is_not_a_player_comment():
    message = sent_as_channel(DISCUSSION)["message"]
    assert public.is_skipped(message, message["text"]) is True
    assert public.to_hermes(message, CFG, BOT) is False


@pytest.mark.parametrize("chat_id", [COMMITTEE_CHAT, DISCUSSION, PROPOSAL_CHAT])
def test_a_person_in_any_chat_is_not_stopped(chat_id):
    assert channel.stops_channel_post(person(chat_id, "@roam_bot how do I fuel up?"), PLAYER_CHATS) is False


def test_a_committee_member_who_forwards_a_channel_post_by_hand_is_not_stopped():
    forwarded = person(COMMITTEE_CHAT, "is this wording right?", forward_origin={"type": "channel", "chat": chat(CHANNEL, "channel"), "message_id": 17, "date": 1})
    assert channel.stops_channel_post(forwarded, PLAYER_CHATS) is False


def test_an_anonymous_group_admin_is_not_the_channel():
    anonymous = person(COMMITTEE_CHAT, "ship it", sender_chat=chat(COMMITTEE_CHAT))
    assert channel.stops_channel_post(anonymous, PLAYER_CHATS) is False


@pytest.mark.parametrize("update", [
    {"update_id": 5, "callback_query": {"id": "1", "data": "factory:publish:40", "message": {"message_id": 9, "chat": chat(COMMITTEE_CHAT)}}},
    {"update_id": 6, "message_reaction": {"chat": chat(DISCUSSION), "message_id": 17}},
    {"update_id": 7, "edited_message": {"message_id": 92, "chat": chat(COMMITTEE_CHAT), "from": {"id": 42, "is_bot": False}, "text": "ship"}},
])
def test_the_publish_button_and_other_updates_are_not_stopped(update):
    assert channel.stops_channel_post(update, PLAYER_CHATS) is False


def test_the_handler_stops_a_channel_post_before_any_other_handler(monkeypatch):
    class Stop(Exception):
        pass

    ext = SimpleNamespace(ApplicationHandlerStop=Stop)
    monkeypatch.setitem(sys.modules, "telegram.ext", ext)
    on_update = channel.make_channel_handler(lambda: PLAYER_CHATS)
    with pytest.raises(Stop):
        asyncio.run(on_update(SimpleNamespace(to_dict=lambda: channel_post()), None))
    with pytest.raises(Stop):
        asyncio.run(on_update(SimpleNamespace(to_dict=lambda: mirrored(COMMITTEE_CHAT)), None))
    asyncio.run(on_update(SimpleNamespace(to_dict=lambda: person(COMMITTEE_CHAT, "approve")), None))
    asyncio.run(on_update(SimpleNamespace(to_dict=lambda: person(DISCUSSION, "the truck stutters")), None))


def test_the_channel_handler_runs_before_the_committee_and_public_handlers(monkeypatch):
    class Update:
        pass

    added = []
    monkeypatch.setitem(sys.modules, "telegram", SimpleNamespace(Update=Update))
    monkeypatch.setitem(sys.modules, "telegram.ext", SimpleNamespace(
        TypeHandler=lambda kind, callback: ("type", kind), ApplicationHandlerStop=Exception,
    ))
    channel.make_channel_factory(lambda: PLAYER_CHATS)(SimpleNamespace(add_handler=lambda handler, group: added.append((handler, group))), None)
    assert added == [(("type", Update), channel.CHANNEL_GROUP)]
    assert channel.CHANNEL_GROUP < plugin.COMMITTEE_MEDIA_GROUP < public.PUBLIC_GROUP < 0
