import { describe, expect, it } from "vitest";
import { projectIntake, renderDirExtras, renderSummaryFields, type IntakeEvent } from "@/lib/intake/project";
import { buildDirDraft } from "@/lib/design/dir-draft";
import { SUMMARY_FIELD_KEYS, type SummaryFields } from "@/lib/design/summary-fields";
import { canonical, R07_ITEMS, REQUIRED_SECTION_KEYS, smokeTestDir } from "@/lib/design/dir-smoke-test";
import { QUESTIONS } from "@/lib/intake/protocol";
import { FIXTURE_ANSWERS, fixtureEvents } from "./helpers/intake-fixture";

// NASI DIR v2.2 WP-03 (R-07, R-08, R-09; AT-V2-01, AT-V2-02): fixed-rule customer DIR smoke test. Pure; no DB.
const summaryOf = (events: IntakeEvent[]) => {
  const f = renderSummaryFields(projectIntake(events));
  return { status: "approved", approved_at: "2026-11-24T00:00:00Z",
    fields: Object.fromEntries(SUMMARY_FIELD_KEYS.map((k) => [k, { ai_proposed: null, customer_confirmed: f[k] }])) as SummaryFields };
};
const dirOf = (events: IntakeEvent[]) => buildDirDraft(summaryOf(events), renderDirExtras(projectIntake(events)));
const run = (events: IntakeEvent[], content = dirOf(events)) => smokeTestDir(projectIntake(events), content, dirOf(events));
const failing = (r: ReturnType<typeof smokeTestDir>) => r.rules.filter((x) => x.result === "FAIL").map((x) => x.id);

describe("WP-03 DIR smoke test", () => {
  it("the protocol asks every R-07 item, including the four new questions", () => {
    const ids = QUESTIONS.map((q) => q.id);
    for (const q of ["q02a_current_process", "q03a_permissions", "q04a_outcome_criteria", "q08a_scale"]) expect(ids).toContain(q);
    expect(R07_ITEMS.map((i) => i.item)).toEqual(["purpose", "problem", "actors/users", "current processes", "data", "permissions",
      "scale", "budget", "constraints", "outcome criteria", "out of scope", "open questions"]);
    for (const it of R07_ITEMS) for (const q of it.questions) expect(ids).toContain(q);
  });

  it("the fixture DIR passes every rule; the new answers are their own sections word for word", () => {
    const r = run(fixtureEvents());
    expect(failing(r)).toEqual([]);
    expect(r.pass).toBe(true);
    const by = Object.fromEntries(dirOf(fixtureEvents()).sections.map((s) => [s.key, s.content]));
    expect(by.current_process).toBe(FIXTURE_ANSWERS.q02a_current_process);
    expect(by.permissions).toBe(FIXTURE_ANSWERS.q03a_permissions);
    expect(by.outcome_criteria).toBe(FIXTURE_ANSWERS.q04a_outcome_criteria);
    expect(by.scale).toBe(FIXTURE_ANSWERS.q08a_scale);
    for (const k of REQUIRED_SECTION_KEYS) expect(by[k]).toBeTruthy();
  });

  it("deterministic: the same record twice gives byte-identical DIRs and reports; event input order does not matter", () => {
    const a = fixtureEvents(), b = [...fixtureEvents()].reverse();
    expect(canonical(dirOf(a))).toBe(canonical(dirOf(b)));
    expect(JSON.stringify(run(a))).toBe(JSON.stringify(run(b)));
  });

  it("AT-V2-02: a missing R-07 item FAILS naming the item and the question to answer", () => {
    const r = run(fixtureEvents({ ...FIXTURE_ANSWERS, q08a_scale: undefined as unknown as string }));
    const sm02 = r.rules.find((x) => x.id === "SM02")!;
    expect(r.pass).toBe(false);
    expect(sm02.failing).toEqual([{ ref: "scale", question_id: "q08a_scale", fix: expect.stringMatching(/^Answer question \d+ \(Scale\)\.$/) }]);
  });

  it("None is refused where the item must be answered, allowed where it may be none", () => {
    expect(run(fixtureEvents({ ...FIXTURE_ANSWERS, q03a_permissions: null })).rules.find((x) => x.id === "SM02")!.failing
      .map((f) => f.ref)).toEqual(["permissions"]);
    expect(failing(run(fixtureEvents({ ...FIXTURE_ANSWERS, q05_out_of_scope: null })))).toEqual([]);
  });

  it("unconfirmed answers and unset open questions FAIL", () => {
    expect(failing(run(fixtureEvents(FIXTURE_ANSWERS, { confirm: false })))).toContain("SM03");
    expect(failing(run(fixtureEvents(FIXTURE_ANSWERS, { settle: false })))).toContain("SM04");
  });

  it("a DIR changed after generation FAILS (answer lost, rebuild differs, section emptied, status removed)", () => {
    const ev = fixtureEvents(), d = dirOf(ev);
    const swap = (key: string, content: string) => ({ ...d, sections: d.sections.map((s) => (s.key === key ? { ...s, content } : s)) });
    expect(failing(run(ev, swap("permissions", "Everyone may do everything.")))).toEqual(["SM05", "SM06"]);
    expect(failing(run(ev, swap("scale", "")))).toEqual(["SM05", "SM06", "SM07"]);
    expect(failing(run(ev, { ...d, status: "APPROVED" as "AI_DRAFT" }))).toEqual(["SM06", "SM08"]);
  });

  it("a DIR with no fixed-question intake record (legacy chat) FAILS SM01 and cannot pass", () => {
    const d = dirOf(fixtureEvents());
    const r = smokeTestDir(null, d, d);
    expect(r.pass).toBe(false);
    expect(failing(r)).toContain("SM01");
  });
});
