import type { AuditEvent, BoardState, ProviderDetection, TaskRunEvent } from "./types";

export type RuntimeEvent =
  | { type: "board.updated"; projectId: string; board: BoardState }
  | { type: "audit.created"; event: AuditEvent }
  | { type: "run.event"; event: TaskRunEvent }
  | { type: "provider.detected"; detection: ProviderDetection };

export interface RuntimeHealth {
  ok: boolean;
  version: string;
  databasePath: string;
  uptimeSeconds: number;
}
