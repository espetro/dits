import type { ReportDto, SessionDto, TurnDto } from "./api";
import {
  bulkDeleteSessions,
  exportSessions as exportServerSessions,
  getReport,
  getSession,
  getTurns,
  listSessions,
} from "./api";
import {
  deleteClientSession,
  getClientReport,
  getClientSession,
  getClientTurns,
  listClientSessions,
} from "./opfs-store";
import type { Report } from "@di/shared/report";
import type { Session, Turn } from "@di/shared/session";

/**
 * Browser-side port for session data. Pages depend on this seam rather than
 * fetch/OPFS directly, so the same screens run di-hosted, static client-only,
 * and in Cosmos with an in-memory adapter.
 */
export interface SessionStore {
  listSessions(): Promise<SessionDto[]>;
  getSession(id: string): Promise<SessionDto | undefined>;
  getTurns(id: string): Promise<TurnDto[]>;
  getReport(id: string): Promise<ReportDto | undefined>;
  deleteSession(id: string): Promise<void>;
  /** Bulk-capable delete used after the history undo delay. */
  deleteSessions(ids: readonly string[]): Promise<void>;
  /** Server contract export when hosted; same shape assembled locally in browser mode. */
  exportSessions(ids?: readonly string[]): Promise<ExportBundle>;
}

const serverStore: SessionStore = {
  listSessions,
  getSession,
  getTurns,
  async getReport(id) {
    try {
      return (await getReport(id)) as ReportDto;
    } catch {
      return undefined;
    }
  },
  async deleteSession(id) {
    const res = await fetch(`/v1/sessions/${id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw new Error(`delete failed: ${res.status}`);
  },
  async deleteSessions(ids) {
    if (ids.length === 1) {
      await serverStore.deleteSession(ids[0]!);
      return;
    }
    await bulkDeleteSessions([...ids]);
  },
  async exportSessions(ids) {
    return (await exportServerSessions(ids ? [...ids] : undefined)) as ExportBundle;
  },
};

const localStore: SessionStore = {
  async listSessions() {
    return (await listClientSessions()) as SessionDto[];
  },
  async getSession(id) {
    return (await getClientSession(id)) as SessionDto | undefined;
  },
  async getTurns(id) {
    return (await getClientTurns(id)) as TurnDto[];
  },
  async getReport(id) {
    return (await getClientReport(id)) as ReportDto | undefined;
  },
  deleteSession: deleteClientSession,
  async deleteSessions(ids) {
    for (const id of ids) await deleteClientSession(id);
  },
  async exportSessions(ids) {
    return buildExportBundle(localStore, ids);
  },
};

export function sessionStore(clientOnly: boolean): SessionStore {
  return clientOnly ? localStore : serverStore;
}

export interface ExportBundle {
  version: 1;
  exported_at: string;
  app_version: string;
  sessions: Array<{
    session: SessionDto | Session;
    turns: TurnDto[] | Turn[];
    report?: ReportDto | Report;
  }>;
}

/** Assemble the contract-shaped export client-side for the OPFS store. */
export async function buildExportBundle(
  store: SessionStore,
  ids?: readonly string[],
): Promise<ExportBundle> {
  const all = await store.listSessions();
  const wanted = ids ? new Set(ids) : null;
  const sessions = all.filter((session) => !wanted || wanted.has(session.id));
  const entries = await Promise.all(
    sessions.map(async (session) => ({
      session,
      turns: await store.getTurns(session.id),
      report: await store.getReport(session.id),
    })),
  );
  return {
    version: 1,
    exported_at: new Date().toISOString(),
    app_version: "0.1.0",
    sessions: entries,
  };
}
