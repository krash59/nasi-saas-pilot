import DirApproval from "./DirApproval";
import StoryAcceptance from "./StoryAcceptance";
import Link from "next/link";
import ReviseDesign from "../ReviseDesign";
import { notFound } from "next/navigation";
import { getProjectForCustomer } from "@/lib/design/repository";
import { getDirReview } from "@/lib/design/dir-repository";
import type { SmokeReport } from "@/lib/design/dir-smoke-test";
import type { DirDraftContent } from "@/lib/design/dir-draft";

function SmokeResult({ smoke }: { smoke: SmokeReport }) {
  return <section aria-label="DIR check">
    <h2>DIR check: {smoke.pass ? "PASS" : "FAIL"}</h2>
    <ul>{smoke.rules.map(r => <li key={r.id}>{r.result === "PASS" ? "✓" : "✗"} {r.title}
      {r.failing.length > 0 && <ul>{r.failing.map((f, i) => <li key={i}>{f.fix}</li>)}</ul>}</li>)}</ul>
  </section>;
}

export default async function DirPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const project = await getProjectForCustomer(projectId);
  if (!project) notFound();
  const review = await getDirReview(projectId);
  const draft = review?.draft;
  const content = draft?.content as DirDraftContent | undefined;
  return <main style={{ maxWidth: 720, margin: "2rem auto", padding: "0 1rem" }}>
    <Link href={`/dashboard/projects/${projectId}/summary`}>Back to Design Summary</Link>
    <h1>DIR Draft</h1>
    <p>Design version {project.design_version}</p>
    {content ? <>
      <p>Status: <strong>{draft!.status === "approved" ? "Approved by customer" : "AI_DRAFT — awaiting customer review"}</strong></p>
      <p>{content.governance}</p>
      <p>Source: customer-approved Design Summary, {String(draft!.source_approved_at)}</p>
      {content.sections.map(section => <section key={section.key}>
        <h2>{section.title}</h2><p style={{ whiteSpace: "pre-wrap" }}>{section.content}</p>
      </section>)}
      <p>DIR fingerprint (SHA-256): <code style={{ wordBreak: "break-all" }}>{review!.sha256}</code></p>
      {draft!.status === "approved" ? <><p>Design approved at {String(draft!.approved_at)}.</p><StoryAcceptance projectId={projectId} content={content} /></> : <>
        <SmokeResult smoke={review!.smoke} />
        <DirApproval projectId={projectId} content={content} sha256={review!.sha256} smokePass={review!.smoke.pass} />
      </>}
      <ReviseDesign projectId={projectId} />
    </> : <p>No DIR draft yet. Approve your Design Summary, then generate a draft from the summary page.</p>}
  </main>;
}
