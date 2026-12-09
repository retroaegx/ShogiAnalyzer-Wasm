import assert from "node:assert/strict";
import { test } from "node:test";
import { currentLine, exportGame, importGame, positionCommand } from "../web/js/game.js";
import { parseInfo } from "../web/js/engine.js";

test("KIF variations and comments survive KIF export and reimport", () => {
  const original = importGame(`表題：検証
手合割：平手
手数----指手---------消費時間--
   1 ７六歩(77)
*前進
   2 ３四歩(33)

変化：2手
   2 ８四歩(83)
`);
  const again = importGame(exportGame(original));
  assert.equal(again.title, "検証");
  const [, first, second] = currentLine(again);
  assert.equal(again.nodes[first].comment, "前進");
  assert.equal(again.nodes[first].children.length, 2);
  assert.match(positionCommand(again, second), /moves 7g7f 3c3d$/);
});

test("USI imports reject impossible moves and excessive pieces", () => {
  assert.throws(() => importGame("position startpos moves 7g7e"), /合法手/);
  assert.throws(() => importGame("position sfen 9/9/9/9/9/9/9/9/9 b 200P 1"), /上限/);
});

test("multi-PV scores preserve rank, side-relative centipawns and mate scores", () => {
  assert.deepEqual(parseInfo("info depth 16 multipv 2 score cp -20 nodes 810 pv 7g7f 3c3d"),
    { index: 2, depth: 16, type: "cp", value: -20, nodes: 810, pv: ["7g7f", "3c3d"] });
  assert.equal(parseInfo("info depth 10 score mate -4 pv 7g7f").value, -4);
  assert.equal(parseInfo("info string loading progress file"), null);
  assert.deepEqual(parseInfo("info depth 0 score mate 0"), { index: 1, depth: 0, type: "mate", value: 0, pv: [] });
  assert.deepEqual(parseInfo("info depth 22 score cp 20 pv 7g7f 3c3d repetition").pv, ["7g7f", "3c3d"]);
});
