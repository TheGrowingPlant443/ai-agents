import { ShieldAlert } from "lucide-react";
import type { ActionProposal } from "@ai-team/contracts";

export function ApprovalQueue({ proposals }: { proposals: ActionProposal[] }) {
  return (
    <section className="panel">
      <div className="panel-header">
        <div>
          <span className="eyebrow">Guardrails</span>
          <h2>Approval Queue</h2>
        </div>
      </div>
      <div className="approval-list">
        {proposals.length === 0 ? <p className="muted">No proposals have been created yet.</p> : null}
        {proposals.map((proposal) => (
          <article className="approval-row" key={proposal.id}>
            <ShieldAlert size={18} />
            <div>
              <h3>{proposal.summary}</h3>
              <p>{proposal.rationale}</p>
            </div>
            <span className={`outcome outcome-${proposal.outcome}`}>{proposal.outcome}</span>
          </article>
        ))}
      </div>
    </section>
  );
}
