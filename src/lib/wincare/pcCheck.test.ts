import { describe, expect, it } from "vitest";

import { mergeProblems } from "./pcCheck";
import type { Recommendation } from "./recommendations";
import type { SlowCause } from "./slowCheck";

const rec = (id: string, severity: Recommendation["severity"]) =>
  ({ id, severity, title: id, detail: "", action: { label: "Ver" } }) as Recommendation;
const cause = (id: string, kind: SlowCause["kind"], impact: SlowCause["impact"]): SlowCause => ({
  id,
  kind,
  impact,
  score: 0,
  title: id,
  detail: "",
  action: null,
});
const ids = (recs: Recommendation[], causes: SlowCause[]) =>
  mergeProblems(recs, causes).map((p) => p.id);

describe("mergeProblems", () => {
  it("ordena por gravidade; no empate, o que dura vem antes", () => {
    expect(
      ids(
        [rec("schedule", "tip"), rec("defender", "critical"), rec("boot-heavy", "warning")],
        [cause("chrome", "cpu", "high"), cause("disco", "disk", "medium")],
      ),
    ).toEqual(["rec:defender", "cause:chrome", "rec:boot-heavy", "cause:disco", "rec:schedule"]);
  });

  it("não repete o mesmo assunto", () => {
    expect(
      ids(
        [rec("ram-high", "warning"), rec("uptime", "tip"), rec("disk-C", "critical")],
        [
          cause("mem", "memory", "high"),
          cause("ligado", "uptime", "low"),
          cause("cheio", "storage", "high"),
        ],
      ),
    ).toEqual(["rec:disk-C", "cause:mem", "rec:uptime"]);
  });
});
