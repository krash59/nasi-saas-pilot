import { projectIntake, renderDirExtras, type IntakeEvent, type IntakeView } from "@/lib/intake/project";
import { getSql, withCustomerContext, type SqlClient } from "@/lib/db/client";
import { requireCustomer } from "@/lib/tenant/customer";
import { buildDirDraft, type DirDraftContent } from "./dir-draft";
import { smokeTestDir, type SmokeReport } from "./dir-smoke-test";
import type { SummaryFields } from "./summary-fields";

/** The project's intake record (null when there is none: a legacy design chat). */
async function intakeViewTx(tx: SqlClient, projectId: string): Promise<IntakeView | null> {
  const evRows = await tx`SELECT seq, event_type, question_id, message_id, item_id, verbatim_text, status
    FROM intake_events WHERE project_id = ${projectId}::uuid ORDER BY seq ASC`;
  return evRows.length
    ? projectIntake((evRows as unknown as IntakeEvent[]).map((r) => ({ ...r, message_id: r.message_id ? String(r.message_id) : null })))
    : null;
}

/** The DIR the approved summary and intake record produce now (null if the summary is not approved). Deterministic. */
async function rebuildDirTx(tx: SqlClient, projectId: string, customerId: string, view: IntakeView | null): Promise<DirDraftContent | null> {
  const rows = await tx`SELECT s.fields, s.status, s.approved_at
    FROM design_summaries s JOIN projects p ON p.id = s.project_id
    WHERE p.id = ${projectId}::uuid AND p.customer_id = ${customerId}::uuid`;
  if (!rows.length) return null;
  try { return buildDirDraft(rows[0] as { fields: SummaryFields; status: string; approved_at: unknown }, view ? renderDirExtras(view) : []); }
  catch { return null; }
}

/** WP-03: the fixed-rule smoke test for the project's stored DIR (R-08). */
async function smokeTx(tx: SqlClient, projectId: string, customerId: string, content: DirDraftContent | null): Promise<SmokeReport> {
  const view = await intakeViewTx(tx, projectId);
  return smokeTestDir(view, content, await rebuildDirTx(tx, projectId, customerId, view));
}

/** Customer DIR review: the stored draft, its SHA-256 (what approval binds to) and the smoke-test report. */
export async function getDirReview(projectId: string) {
  const customer = await requireCustomer();
  return withCustomerContext(getSql(process.env.DATABASE_URL!), customer.id, async (tx) => {
    const rows = await tx`SELECT d.*, encode(digest(d.content::text, 'sha256'), 'hex') AS content_sha256 FROM dir_drafts d
      WHERE d.project_id = ${projectId}::uuid AND d.customer_id = ${customer.id}::uuid`;
    if (!rows.length) return null;
    const draft = rows[0] as Record<string, unknown> & { content: DirDraftContent; content_sha256: string };
    return { draft, sha256: draft.content_sha256, smoke: await smokeTx(tx, projectId, customer.id, draft.content) };
  });
}

export async function getDirDraft(projectId: string) {
  const customer = await requireCustomer();
  return withCustomerContext(getSql(process.env.DATABASE_URL!), customer.id, async (tx) => {
    const rows = await tx`SELECT * FROM dir_drafts
      WHERE project_id = ${projectId}::uuid AND customer_id = ${customer.id}::uuid`;
    return rows[0] ?? null;
  });
}

export async function generateDirDraft(projectId: string) {
  const customer = await requireCustomer();
  return withCustomerContext(getSql(process.env.DATABASE_URL!), customer.id, async (tx) => {
    const rows = await tx`SELECT s.fields, s.status, s.approved_at
      FROM design_summaries s JOIN projects p ON p.id = s.project_id
      WHERE p.id = ${projectId}::uuid AND p.customer_id = ${customer.id}::uuid`;
    if (!rows.length) throw new Error("DESIGN_SUMMARY_NOT_APPROVED");
    const summary = rows[0] as { fields: SummaryFields; status: string; approved_at: unknown };
    // Intake v3: add the customer's own-words sections and decisions (fixed templates; the summary is approved, so the
    // event log is closed and the same log always gives the same DIR).
    const view = await intakeViewTx(tx, projectId);
    const content = buildDirDraft(summary, view ? renderDirExtras(view) : []);
    // Insertion and stage transition commit together. A retry preserves the original draft.
    const result = await tx`WITH draft AS (
      INSERT INTO dir_drafts (project_id, customer_id, content, source_summary, source_approved_at, generated_by)
      SELECT p.id, p.customer_id, ${JSON.stringify(content)}::jsonb,
        s.fields, s.approved_at, ${customer.clerk_user_id}
      FROM projects p JOIN design_summaries s ON s.project_id = p.id
      WHERE p.id = ${projectId}::uuid AND p.customer_id = ${customer.id}::uuid
        AND s.status = 'approved' AND s.approved_at IS NOT NULL
        AND s.fields = ${JSON.stringify(summary.fields)}::jsonb
      ON CONFLICT (project_id) DO UPDATE SET project_id = EXCLUDED.project_id
      RETURNING *
    ), stage AS (
      UPDATE projects SET lifecycle_stage = 'dir'
      WHERE id IN (SELECT project_id FROM draft) AND customer_id = ${customer.id}::uuid
        AND lifecycle_stage IN ('design_discussion', 'design_summary_review')
    ) SELECT * FROM draft`;
    if (!result.length) throw new Error("DESIGN_SUMMARY_NOT_APPROVED");
    return result[0];
  });
}

export class DirSmokeTestFailed extends Error {
  constructor(public report: SmokeReport) { super("DIR_SMOKE_TEST_FAILED"); }
}

/**
 * Customer-only request path: approval is bound to the content actually reviewed AND its SHA-256 (WP-03), and is
 * allowed only when the fixed-rule smoke test passes on the stored DIR (R-08). The project row is locked first.
 */
export async function approveDirDraft(projectId: string, reviewedContent: unknown, reviewedSha256: string) {
  const customer = await requireCustomer();
  return withCustomerContext(getSql(process.env.DATABASE_URL!), customer.id, async (tx) => {
    const locked = await tx`SELECT d.content, d.status, encode(digest(d.content::text, 'sha256'), 'hex') AS sha FROM projects p
      JOIN dir_drafts d ON d.project_id = p.id AND d.customer_id = p.customer_id
      WHERE p.id = ${projectId}::uuid AND p.customer_id = ${customer.id}::uuid FOR UPDATE OF p`;
    if (!locked.length) throw new Error("DIR_REVIEW_MISMATCH_OR_MISSING");
    const current = locked[0] as { content: DirDraftContent; status: string; sha: string };
    if (current.sha !== reviewedSha256) throw new Error("DIR_REVIEW_MISMATCH_OR_MISSING");
    if (current.status !== "approved") {
      const report = await smokeTx(tx, projectId, customer.id, current.content);
      if (!report.pass) throw new DirSmokeTestFailed(report);
    }
    const rows = await tx`WITH approved AS (
      UPDATE dir_drafts d SET status = 'approved',
        approved_at = COALESCE(d.approved_at, now()),
        approved_by = COALESCE(d.approved_by, ${customer.clerk_user_id})
      FROM projects p
      WHERE d.project_id = p.id AND p.id = ${projectId}::uuid
        AND p.customer_id = ${customer.id}::uuid AND d.customer_id = ${customer.id}::uuid
        AND d.content = ${JSON.stringify(reviewedContent)}::jsonb
        AND encode(digest(d.content::text, 'sha256'), 'hex') = ${reviewedSha256}
        AND (d.status = 'AI_DRAFT' OR (d.status = 'approved' AND d.approved_at IS NOT NULL))
      RETURNING d.*
    ), stage AS (
      UPDATE projects SET lifecycle_stage = 'agile_bdd'
      WHERE id IN (SELECT project_id FROM approved)
        AND customer_id = ${customer.id}::uuid AND lifecycle_stage = 'dir'
    ) SELECT * FROM approved`;
    if (!rows.length) throw new Error('DIR_REVIEW_MISMATCH_OR_MISSING');
    return rows[0];
  });
}
