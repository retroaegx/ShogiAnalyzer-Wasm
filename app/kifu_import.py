import json

from fastapi import HTTPException

from .kifu_core.import_kif import import_kif_game
from .kifu_core.import_kif2 import import_kif2_game
from .kifu_core.import_usi import detect_format, import_usi_game, normalize_usi_text
from .kifu_core.legality import check_move
from .record_validation import validate_game

MAX_IMPORT_BYTES = 6 * 1024 * 1024


def parse_kifu(body):
    try:
        data = json.loads(body.decode("utf-8"))
        text = data["text"].lstrip("\ufeff").strip()
        fallback_title = data.get("filename", "").strip()[:200] or "読み込んだ棋譜"
        if not text or len(text) > 2_000_000:
            raise ValueError
        notation = detect_format(text)
        if notation == "kif":
            parsed = import_kif_game(text)
        elif notation == "kif2":
            parsed = import_kif2_game(text)
            if len(parsed.nodes) == 1:
                raise ValueError
        elif notation == "usi" or "/" in text.split(maxsplit=1)[0]:
            notation = "usi"
            first = text.split(maxsplit=1)[0]
            usi = "sfen " + text if "/" in first else text
            parsed = import_usi_game(normalize_usi_text(usi), title=fallback_title)
        else:
            raise ValueError
        if len(parsed.nodes) > 20_000:
            raise ValueError

        # The parser owns the tree and notation. Convert to the Wasm app's record shape.
        def node_id(key):
            return "root" if key == parsed.root_node_id else key

        nodes = {}
        for entry in parsed.nodes.values():
            key = node_id(entry.node_id)
            parent = node_id(entry.parent_id)
            nodes[key] = dict(id=key, parent=parent, sfen=entry.position_sfen,
                              move=entry.move_usi, comment=entry.comment, children=[])
            if parent is not None:
                check_move(nodes[parent]["sfen"], entry.move_usi)
                nodes[parent]["children"].append(key)
        current = "root"
        while nodes[current]["children"]:
            current = nodes[current]["children"][0]
        title = fallback_title if parsed.title in ("Imported KIF", "Imported KI2") else parsed.title[:200]
        game = dict(id=parsed.game_id, title=title, start=parsed.initial_sfen, nodes=nodes,
                    current=current, preferred={}, evals={})
        return {"format": notation, "game": validate_game(game, parsed.game_id)}
    except (AttributeError, KeyError, ValueError, TypeError, OverflowError, RecursionError) as exc:
        raise HTTPException(422, "invalid_kifu") from exc
