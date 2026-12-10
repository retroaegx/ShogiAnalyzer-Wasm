import assert from "node:assert/strict";
import { test } from "node:test";
import { currentLine, exportGame, newGame, appendMove, positionCommand } from "../web/js/game.js";
import { parseInfo } from "../web/js/engine.js";

test("Export preserves comments and branches", () => {
  const game = newGame("検証");
  appendMove(game, "7g7f");
  const first = game.current;
  game.nodes[first].comment = "前進";
  appendMove(game, "8c8d");
  game.current = first;
  appendMove(game, "3c3d");
  assert.match(exportGame(game), /表題：検証[\s\S]*\*前進[\s\S]*変化：2手/);
  assert.equal(game.nodes[first].children.length, 2);
  assert.match(positionCommand(game, currentLine(game).at(-1)), /moves 7g7f 3c3d$/);
  assert.throws(() => appendMove(newGame(), "7g7e"), /合法手/);
});

test("multi-PV scores preserve rank, side-relative centipawns and mate scores", () => {
  assert.deepEqual(parseInfo("info depth 16 multipv 2 score cp -20 nodes 810 pv 7g7f 3c3d"),
    { index: 2, depth: 16, type: "cp", value: -20, nodes: 810, pv: ["7g7f", "3c3d"] });
  assert.equal(parseInfo("info depth 10 score mate -4 pv 7g7f").value, -4);
  assert.equal(parseInfo("info string loading progress file"), null);
  assert.deepEqual(parseInfo("info depth 0 score mate 0"), { index: 1, depth: 0, type: "mate", value: 0, pv: [] });
  assert.deepEqual(parseInfo("info depth 22 score cp 20 pv 7g7f 3c3d repetition").pv, ["7g7f", "3c3d"]);
});
