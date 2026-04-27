import { CheckCircle2, CircleAlert, RefreshCw, Terminal } from "lucide-react";
import type { ProviderConnection } from "@ai-team/contracts";

export function ProviderPanel({ providers, onRefresh }: { providers: ProviderConnection[]; onRefresh(): void }) {
  return (
    <section className="panel">
      <div className="panel-header">
        <div>
          <span className="eyebrow">Connections</span>
          <h2>Provider Accounts</h2>
        </div>
        <button type="button" onClick={onRefresh}>
          <RefreshCw size={16} /> Refresh
        </button>
      </div>
      <div className="provider-grid">
        {providers.map((provider) => {
          const healthy = provider.authHealth === "healthy";
          return (
            <article className="provider-tile" key={provider.id}>
              <div className="provider-icon">
                <Terminal size={18} />
              </div>
              <div>
                <h3>{provider.accountLabel}</h3>
                <p>{provider.metadata.detectionMessage?.toString() ?? provider.providerId}</p>
              </div>
              <span className={`health ${healthy ? "healthy" : "degraded"}`}>
                {healthy ? <CheckCircle2 size={14} /> : <CircleAlert size={14} />}
                {provider.authHealth}
              </span>
            </article>
          );
        })}
      </div>
    </section>
  );
}
