import { QUESTIONS, questionById, DIR_SECTION_OF } from "@/lib/intake/protocol";
import type { IntakeView } from "@/lib/intake/project";
import { SUMMARY_FIELD_KEYS } from "./summary-fields";
import type { DirDraftContent } from "./dir-draft";

/**
 * Fixed-rule customer DIR smoke test (NASI DIR v2.2 WP-03; R-07, R-08, R-09; AT-V2-01, AT-V2-02).
 * Pure and deterministic: same inputs -> same report. No clock, no randomness, no AI, no I/O.
 * Every failure names what is wrong and the question the customer must answer or confirm to fix it.
 * A DIR may be approved only when every rule passes (R-08).
 */
export const DIR_SMOKE_VERSION = "nasi-dir-smoke-1";

/** R-07 design-discussion items -> the fixed questions that capture them. */
export const R07_ITEMS: readonly { item: string; questions: readonly string[]; noneAllowed: boolean }[] = [
  { item: "purpose", questions: ["q01_original_description"], noneAllowed: false },
  { item: "problem", questions: ["q02_problem"], noneAllowed: false },
  { item: "actors/users", questions: ["q03_users"], noneAllowed: false },
  { item: "current processes", questions: ["q02a_current_process"], noneAllowed: true },
  { item: "data", questions: ["q08_data"], noneAllowed: true },
  { item: "permissions", questions: ["q03a_permissions"], noneAllowed: false },
  { item: "scale", questions: ["q08a_scale"], noneAllowed: false },
  { item: "budget", questions: ["q10_limits"], noneAllowed: false },
  { item: "constraints", questions: ["q06_tech_stack", "q07_integrations", "q09_privacy"], noneAllowed: true },
  { item: "outcome criteria", questions: ["q04a_outcome_criteria"], noneAllowed: false },
  { item: "out of scope", questions: ["q05_out_of_scope"], noneAllowed: true },
  { item: "open questions", questions: ["q11_open_questions"], noneAllowed: true },
];

/** Sections every customer DIR must carry (the six summary fields + the field-null question sections). */
export const REQUIRED_SECTION_KEYS: readonly string[] = [...SUMMARY_FIELD_KEYS, ...Object.values(DIR_SECTION_OF).map((s) => s.key)];

export type SmokeFailure = { ref: string; question_id: string | null; fix: string };
export type SmokeRule = { id: string; title: string; result: "PASS" | "FAIL"; failing: SmokeFailure[] };
export type SmokeReport = { version: string; pass: boolean; rules: SmokeRule[] };

const label = (qid: string) => {
  const i = QUESTIONS.findIndex((q) => q.id === qid);
  return i < 0 ? qid : `question ${i + 1} (${QUESTIONS[i].heading})`;
};

/** Stable JSON with sorted keys (jsonb returns keys in its own order). */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}

/**
 * view: the projected intake record (null = no deterministic intake record, e.g. a legacy design chat).
 * content: the stored DIR. rebuilt: the DIR rebuilt now from the same approved summary and record (null if impossible).
 */
export function smokeTestDir(view: IntakeView | null, content: DirDraftContent | null, rebuilt: DirDraftContent | null): SmokeReport {
  const rules: SmokeRule[] = [];
  const rule = (id: string, title: string, failing: SmokeFailure[]) => rules.push({ id, title, result: failing.length ? "FAIL" : "PASS", failing });
  const sections = content?.sections ?? [];
  const dirText = sections.map((s) => s.content).join("\n");

  rule("SM01", "The DIR comes from the fixed-question intake record (W1)", view ? [] : [{ ref: "intake record", question_id: null,
    fix: "This design was not captured with the fixed questions. Press Revise design and answer the questions." }]);

  const captured: SmokeFailure[] = [];
  if (view) for (const it of R07_ITEMS) for (const qid of it.questions) {
    const q = view.questions.find((x) => x.id === qid);
    if (!q || q.state === "empty") captured.push({ ref: it.item, question_id: qid, fix: `Answer ${label(qid)}.` });
    else if (q.state === "none" && !it.noneAllowed) captured.push({ ref: it.item, question_id: qid, fix: `"None" is not enough here: answer ${label(qid)}.` });
  }
  rule("SM02", "Every R-07 design-discussion item is captured", captured);

  rule("SM03", "Every answer is confirmed after its last change", (view?.gate.issues ?? [])
    .filter((i) => (i.code === "UNCONFIRMED_SECTION" || i.code === "NEEDS_RECHECK") && questionById(i.ref))
    .map((i) => ({ ref: i.ref, question_id: i.ref, fix: `Check and confirm ${label(i.ref)}.` })));

  rule("SM04", "Every open question is marked still open or settled with a decision", (view?.open_items ?? [])
    .filter((i) => i.status === "UNSET" || i.status === "NEEDS_RECHECK")
    .map((i) => ({ ref: i.text, question_id: "q11_open_questions", fix: `Mark "${i.text}" as still open, or settle it with your decision.` })));

  const missing: SmokeFailure[] = [];
  if (view) for (const q of view.questions) for (const a of q.answers) {
    if (!dirText.includes(a.text)) missing.push({ ref: `${q.id}:${a.source}`, question_id: q.id, fix: `Regenerate the DIR: an answer to ${label(q.id)} is not in it word for word.` });
  }
  rule("SM05", "Every answer appears in the DIR word for word (AT-V2-01)", missing);

  rule("SM06", "The DIR equals the deterministic rebuild from the same record (AT-V2-01)",
    content && rebuilt && canonical(content) === canonical(rebuilt) ? [] : [{ ref: "rebuild", question_id: null,
      fix: "The stored DIR differs from what the approved answers produce. Revise the design and regenerate the DIR." }]);

  const byKey = new Map(sections.map((s) => [s.key, s]));
  rule("SM07", "Every required DIR section is present and not empty", REQUIRED_SECTION_KEYS
    .filter((k) => !byKey.get(k)?.content?.trim())
    .map((k) => ({ ref: k, question_id: Object.keys(DIR_SECTION_OF).find((q) => DIR_SECTION_OF[q].key === k)
      ?? QUESTIONS.find((q) => q.field === k)?.id ?? null, fix: `The DIR section "${k}" is missing or empty: answer its question and regenerate.` })));

  rule("SM08", "The DIR says it is a draft until the customer approves it (R-09)",
    content?.status === "AI_DRAFT" && /does not approve this DIR/.test(content.governance ?? "") ? [] : [{ ref: "status", question_id: null,
      fix: "The DIR draft has no draft status line. Regenerate the DIR." }]);

  return { version: DIR_SMOKE_VERSION, pass: rules.every((r) => r.result === "PASS"), rules };
}
