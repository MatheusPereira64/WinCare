import { describe, expect, it } from "vitest";

import { pcCheckList } from "./pcCheck";

type State = Parameters<typeof pcCheckList>[0];
const at = (patch: Partial<State>) =>
  ({ phase: "measuring", startedAt: 0, step: 0, failed: [], slow: null, ...patch }) as State;
const states = (s: State, now: number) => pcCheckList(s, now).map((i) => i.state);

describe("pcCheckList", () => {
  it("começa no processador e só marca o que já passou", () => {
    expect(states(at({}), 0)).toEqual([
      "active",
      "waiting",
      "waiting",
      "waiting",
      "waiting",
      "waiting",
    ]);
    expect(states(at({}), 9000).slice(0, 4)).toEqual(["done", "done", "active", "waiting"]);
  });

  it("durante a medição não adianta os itens das leituras", () => {
    expect(states(at({}), 600_000).slice(3)).toEqual(["active", "waiting", "waiting"]);
  });

  it("nas leituras segue o passo real", () => {
    expect(states(at({ phase: "reading", step: 0 }), 0)[4]).toBe("active");
    expect(states(at({ phase: "reading", step: 3 }), 0).slice(4)).toEqual(["done", "active"]);
  });
});
