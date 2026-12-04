from typing import Callable

CHANNEL_GROUP = -3
CHANNEL_POST_KINDS = ("channel_post", "edited_channel_post")
MESSAGE_KINDS = ("message", "edited_message")


def update_message(raw: dict) -> tuple:
    for kind in CHANNEL_POST_KINDS + MESSAGE_KINDS:
        if kind in raw:
            return kind, raw[kind]
    return None, None


def is_channel_sender(message: dict) -> bool:
    return (message.get("sender_chat") or {}).get("type") == "channel"


def is_channel_origin(raw: dict) -> bool:
    kind, message = update_message(raw)
    if kind in CHANNEL_POST_KINDS:
        return True
    return kind is not None and (bool(message.get("is_automatic_forward")) or is_channel_sender(message))


def is_public_chat_message(raw: dict, public_chats: tuple) -> bool:
    kind, message = update_message(raw)
    return kind in MESSAGE_KINDS and str(message["chat"]["id"]) in public_chats


def stops_channel_post(raw: dict, public_chats: tuple) -> bool:
    return is_channel_origin(raw) and not is_public_chat_message(raw, public_chats)


def make_channel_handler(public_chats: Callable[[], tuple]):
    from telegram.ext import ApplicationHandlerStop

    async def on_update(update, context) -> None:
        if stops_channel_post(update.to_dict(), public_chats()):
            raise ApplicationHandlerStop

    return on_update


def make_channel_factory(public_chats: Callable[[], tuple]):
    def factory(native, adapter) -> None:
        from telegram import Update
        from telegram.ext import TypeHandler

        native.add_handler(TypeHandler(Update, make_channel_handler(public_chats)), group=CHANNEL_GROUP)

    return factory
