import { QUESTIONS } from "@/lib/intake/protocol";
import type { IntakeEvent } from "@/lib/intake/project";

/** WP-03 fixed fixture: one deterministic, complete intake record (every question answered, open items settled, all confirmed). */
export const FIXTURE_ANSWERS: Record<string, string> = {
  q01_original_description: "We run two dental clinics and want patients to book online.",
  q02_problem: "Patients cannot book outside office hours.",
  q02a_current_process: "Patients phone the front desk; the receptionist writes the booking in a paper diary.",
  q03_users: "Patient\nReceptionist",
  q03a_permissions: "Patients see and change only their own bookings. Receptionists see and change all bookings. Nobody deletes history.",
  q04_must_haves: "Online booking for patients\nReceptionist schedule view - so that rescheduling takes one click",
  q04a_outcome_criteria: "80% of bookings made online within 3 months; booking takes under 2 minutes.",
  q05_out_of_scope: "Payments",
  q06_tech_stack: "Web app; any stack.",
  q07_integrations: "Email reminders.",
  q08_data: "Patient name, phone, booking time, clinic.",
  q08a_scale: "2 clinics, 3,000 patients, about 60 bookings a day; double in a year.",
  q09_privacy: "Hosted in the EU; patient data protected under GDPR.",
  q10_limits: "Budget 0 for the pilot; 4 weeks.",
  q11_open_questions: "* Do we need SMS reminders?",
};

/** answers: question id -> text, or null for an explicit None. Message ids are fixed so the record is byte-stable. */
export function fixtureEvents(answers: Record<string, string | null> = FIXTURE_ANSWERS, opts: { confirm?: boolean; settle?: boolean } = {}): IntakeEvent[] {
  const ev: IntakeEvent[] = [];
  const add = (e: Omit<IntakeEvent, "seq">) => ev.push({ seq: ev.length + 1, ...e });
  QUESTIONS.forEach((q, i) => {
    const a = answers[q.id];
    if (a === null) add({ event_type: "FieldMarkedNone", question_id: q.id });
    else if (a !== undefined) {
      add({ event_type: "AnswerGiven", question_id: q.id, message_id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, verbatim_text: a });
      add({ event_type: "NextPressed", question_id: q.id });
    }
  });
  if (opts.settle !== false) {
    const oq = ev.find((e) => e.event_type === "AnswerGiven" && e.question_id === "q11_open_questions");
    if (oq) {
      add({ event_type: "OpenQuestionStatusSet", item_id: `e${oq.seq}:0`, status: "SETTLED" });
      add({ event_type: "DecisionRecorded", item_id: `e${oq.seq}:0`, verbatim_text: "Not for the pilot." });
    }
  }
  if (opts.confirm !== false) for (const q of QUESTIONS) add({ event_type: "SectionConfirmed", question_id: q.id });
  return ev;
}
