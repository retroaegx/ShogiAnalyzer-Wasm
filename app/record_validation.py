from collections import Counter
import json
import re
from uuid import UUID

from fastapi import HTTPException

NODE_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
MOVE = re.compile(r"(?:[1-9][a-i][1-9][a-i]\+?|[RBGSNLP]\*[1-9][a-i])")
SFEN = re.compile(r"([1-9PLNSGBRKplnsgbrk+]+(?:/[1-9PLNSGBRKplnsgbrk+]+){8}) "
                  r"[bw] (-|(?:[1-9][0-9]{0,2})?[RBGSNLPrbgsnlp]"
                  r"(?:(?:[1-9][0-9]{0,2})?[RBGSNLPrbgsnlp])*) [1-9][0-9]{0,9}")
RANK_PIECES = re.compile(r"\+[PLNSBRplnsbr]|[PLNSGBRKplnsgbrk]|[1-9]")
HAND_PIECES = re.compile(r"([0-9]*)([RBGSNLPrbgsnlp])")
PIECE_LIMITS = dict(K=2, R=2, B=2, G=4, S=4, N=4, L=4, P=18)


def valid_sfen(value):
    if not isinstance(value, str) or len(value) > 256:
        return False
    match = SFEN.fullmatch(value)
    if not match:
        return False
    counts = Counter()
    for rank in match[1].split("/"):
        pieces = RANK_PIECES.findall(rank)
        if "".join(pieces) != rank or sum(int(piece) if piece.isdigit() else 1 for piece in pieces) != 9:
            return False
        counts.update(piece[-1] for piece in pieces if not piece.isdigit())
    for amount, piece in HAND_PIECES.findall(match[2]):
        counts[piece] += int(amount or "1")
    return (counts["K"] <= 1 and counts["k"] <= 1 and
            all(counts[piece] + counts[piece.lower()] <= limit for piece, limit in PIECE_LIMITS.items()))


def require(condition):
    if not condition:
        raise ValueError("invalid record")


def valid_move(move):
    return isinstance(move, str) and len(move) <= 5 and MOVE.fullmatch(move) is not None


def checked_nodes(nodes, current, start):
    require(isinstance(nodes, dict) and 0 < len(nodes) <= 20_000 and "root" in nodes)
    require(isinstance(current, str) and current in nodes)
    result = {}
    referenced = set()
    for node_id, node in nodes.items():
        require(node_id == "root" or NODE_ID.fullmatch(node_id))
        require(isinstance(node, dict) and node.get("id") == node_id)
        parent, sfen, move, children, comment = (node[key] for key in ("parent", "sfen", "move", "children", "comment"))
        require(isinstance(comment, str) and valid_sfen(sfen))
        if node_id == "root":
            require(parent is None and move is None and sfen == start)
        else:
            require(isinstance(parent, str) and parent in nodes and valid_move(move))
        require(isinstance(children, list) and len(children) < len(nodes))
        for child in children:
            require(isinstance(child, str) and child != "root" and child not in referenced)
            require(isinstance(nodes.get(child), dict) and nodes[child].get("parent") == node_id)
            referenced.add(child)
        result[node_id] = dict(id=node_id, parent=parent, sfen=sfen, move=move, children=children, comment=comment)
    pending = ["root"]
    reachable = 0
    while pending:
        reachable += 1
        pending.extend(result[pending.pop()]["children"])
    require(reachable == len(result))
    return result


def checked_evaluations(evals, nodes):
    require(isinstance(evals, dict) and len(evals) <= len(nodes))
    result = {}
    for node_id, lines in evals.items():
        require(node_id in nodes and isinstance(lines, list) and len(lines) <= 5)
        result[node_id] = []
        for line in lines:
            require(isinstance(line, dict))
            index, depth, score_type, value, pv = (line[key] for key in ("index", "depth", "type", "value", "pv"))
            require(type(index) is int and 1 <= index <= 5 and type(depth) is int and depth >= 0)
            require(score_type in ("cp", "mate") and type(value) is int and abs(value) < 2**53)
            require(isinstance(pv, list) and all(valid_move(move) for move in pv))
            checked = dict(index=index, depth=depth, type=score_type, value=value, pv=pv)
            for key in ("seldepth", "nodes", "nps", "time"):
                if key in line:
                    metric = line[key]
                    require(type(metric) is int and 0 <= metric < 2**53)
                    checked[key] = metric
            result[node_id].append(checked)
    return result


def validate_game(game, record_id):
    require(isinstance(game, dict) and game.get("id") == record_id)
    title, start, current = (game[key] for key in ("title", "start", "current"))
    require(isinstance(title, str) and len(title) <= 200 and valid_sfen(start))
    nodes = checked_nodes(game["nodes"], current, start)
    preferred = game["preferred"]
    require(isinstance(preferred, dict) and len(preferred) <= len(nodes))
    for node_id, child in preferred.items():
        require(node_id in nodes and isinstance(child, str) and child in nodes[node_id]["children"])
    evals = checked_evaluations(game["evals"], nodes)
    record = dict(id=record_id, title=title, start=start, nodes=nodes, current=current,
                  preferred=preferred, evals=evals)
    json.dumps(record, ensure_ascii=False, allow_nan=False).encode("utf-8")
    return record


def parse_record(body, record_id):
    try:
        return validate_game(json.loads(body.decode("utf-8")), record_id)
    except (ValueError, KeyError, RecursionError):
        raise HTTPException(422, "invalid_record") from None


def parse_workspace(body):
    try:
        data = json.loads(body.decode("utf-8"))
        require(isinstance(data, dict) and isinstance(data.get("game"), dict))
        require(isinstance(data["game"].get("id"), str) and isinstance(data.get("writer"), str))
        game = validate_game(data["game"], str(UUID(data["game"]["id"])))
        writer = str(UUID(data["writer"]))
        version, sequence, revision = (data[key] for key in ("version", "sequence", "revision"))
        require(type(version) is int and 0 <= version < 2**53)
        require(type(sequence) is int and 0 < sequence < 2**53)
        require(revision is None or type(revision) is int and 0 < revision < 2**53)
        require(type(data.get("flipped")) is bool and type(data.get("multipv")) is int and 1 <= data["multipv"] <= 5)
        return dict(game=game, writer=writer, version=version, sequence=sequence, revision=revision,
                    flipped=data["flipped"], multipv=data["multipv"])
    except (ValueError, KeyError, RecursionError):
        raise HTTPException(422, "invalid_workspace") from None


def parse_preferences(body):
    try:
        data = json.loads(body.decode("utf-8"))
        require(isinstance(data, dict) and data and set(data) <= {"engine", "display"})
        if "engine" in data:
            engine = data["engine"]
            require(isinstance(engine, dict) and engine and set(engine) <= {"batchSeconds", "multipv"})
            if "batchSeconds" in engine:
                seconds = engine["batchSeconds"]
                require(type(seconds) in (int, float) and 0.5 <= seconds <= 120 and seconds * 2 % 1 == 0)
            if "multipv" in engine:
                count = engine["multipv"]
                require(type(count) is int and 1 <= count <= 5)
        if "display" in data:
            display = data["display"]
            themes = {"uiTheme", "boardTheme", "pieceTheme"}
            toggles = {"showLegal", "showLast", "showNext", "showCandidates", "showLabels"}
            require(isinstance(display, dict) and display and set(display) <= themes | toggles | {"coords"})
            for key, value in display.items():
                if key in themes:
                    require(isinstance(value, str) and re.fullmatch(r"[a-z0-9_-]{1,48}", value) is not None)
                elif key == "coords":
                    require(isinstance(value, str) and value in ("overlay", "outside", "off"))
                else:
                    require(type(value) is bool)
        return data
    except (ValueError, RecursionError):
        raise HTTPException(422, "invalid_preferences") from None
