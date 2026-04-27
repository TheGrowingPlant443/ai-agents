import type { AuditEvent } from "@ai-team/contracts";

export function AuditLog({ events }: { events: AuditEvent[] }) {
  return (
    <section className="panel">
      <div className="panel-header">
        <div>
          <span className="eyebrow">Trace</span>
          <h2>Audit Log</h2>
        </div>
      </div>
      <div className="audit-list">
        {events.map((event) => (
          <article className="audit-row" key={event.id}>
            <time>{new Date(event.at).toLocaleString()}</time>
            <strong>{event.type}</strong>
            <p>{event.message}</p>
          </article>
        ))}
      </div>
    </section>
  );
}
