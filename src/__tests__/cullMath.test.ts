import { describe, expect, it } from "vitest";
import type { Entry } from "../api";
import { burstAt, DROP, groupIndex, KEEP, MAYBE, nextUndecided, tally } from "../cullMath";

const e = (name: string, kind: Entry["kind"] = "image"): Entry => ({ name, path: `C:\\f\\${name}`, kind, modifiedMs: 1, size: 1 });
const items = ["a", "b", "c", "d", "e"].map((n) => e(n));
const p = (n: string) => `C:\\f\\${n}`;

describe("modo Seleccionar", () => {
  it("retoma en la primera sin decidir; azul no cuenta como decisión", () => {
    const labels = { [p("a")]: KEEP, [p("b")]: "azul", [p("c")]: DROP };
    expect(nextUndecided(items, labels, 0)).toBe(1);
    expect(nextUndecided(items, labels, 2)).toBe(3);
    expect(nextUndecided(items, { ...labels, [p("b")]: MAYBE, [p("d")]: KEEP, [p("e")]: KEEP }, 0)).toBe(5);
  });

  it("cuenta me quedo, descarto, dudosas y pendientes", () => {
    expect(tally(items, { [p("a")]: KEEP, [p("b")]: KEEP, [p("c")]: DROP, [p("d")]: MAYBE })).toEqual({ keep: 2, drop: 1, maybe: 1, pending: 1 });
  });

  it("una ráfaga son parecidas seguidas y sin decidir", () => {
    const groupOf = groupIndex([[p("b"), p("c"), p("d")], [p("a"), p("e")]]);
    expect(burstAt(items, 1, groupOf, {}).map((x) => x.name)).toEqual(["b", "c", "d"]);
    expect(burstAt(items, 0, groupOf, {}), "a y e no están juntas").toEqual([]);
    expect(burstAt(items, 1, groupOf, { [p("c")]: KEEP }), "c ya decidida corta la ráfaga").toEqual([]);
    expect(burstAt(items, 1, groupOf, {}, 2).length).toBe(2);
    const conVideo = [e("b"), e("c", "video")];
    expect(burstAt(conVideo, 0, groupIndex([[p("b"), p("c")]]), {})).toEqual([]);
  });
});
