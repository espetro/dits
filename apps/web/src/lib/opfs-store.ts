import * as v from "valibot";
import { SessionSchema } from "@di/shared/session";
import type { Session, Turn } from "@di/shared/session";
import type { Report } from "@di/shared/report";

/**
 * Client-only persistence: no di server means no sqlite, so a session's
 * session/turns/report live in one OPFS file each, keyed by session id under
 * `sessions/<id>.json`. Read-modify-write operations are serialized per
 * session (a user turn and the agent's answer can land in the same tick),
 * mirroring the server's store/db.ts responsibilities without a database.
 */

interface SessionRecord {
  session: Session;
  turns: Turn[];
  report?: Report;
}

/** Typed text turns queued for the server (p0.5), keyed by session id. */
export interface PendingTurn {
  id: string;
  text: string;
  queued_at: string;
}

async function root(): Promise<FileSystemDirectoryHandle> {
  const opfsRoot = await navigator.storage.getDirectory();
  return opfsRoot.getDirectoryHandle("sessions", { create: true });
}

/** Queue/bookkeeping files, kept out of `sessions/` so listings stay clean. */
async function metaRoot(): Promise<FileSystemDirectoryHandle> {
  const sessionsDir = await root();
  return sessionsDir.getDirectoryHandle("meta", { create: true });
}

async function readRecord(id: string): Promise<SessionRecord | undefined> {
  const dir = await root();
  let handle: FileSystemFileHandle;
  try {
    handle = await dir.getFileHandle(`${id}.json`);
  } catch {
    return undefined;
  }
  const file = await handle.getFile();
  return JSON.parse(await file.text()) as SessionRecord;
}

async function writeRecord(id: string, record: SessionRecord): Promise<void> {
  const dir = await root();
  const handle = await dir.getFileHandle(`${id}.json`, { create: true });
  const writable = await handle.createWritable();
  await writable.write(JSON.stringify(record));
  await writable.close();
}

// OPFS files have no transactional append: without this queue two async turns
// can both read the pre-write record and the later close() silently drops the
// first turn. Keep one read-modify-write chain per session id; plain reads go
// through the same chain so they never observe a file mid-rewrite.
const recordQueues = new Map<string, Promise<unknown>>();

async function enqueueRecord<T>(
  id: string,
  task: (record: SessionRecord | undefined) => T | Promise<T>,
): Promise<T> {
  const previous = recordQueues.get(id) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(async () => task(await readRecord(id)));
  recordQueues.set(id, next);
  try {
    return await next;
  } finally {
    if (recordQueues.get(id) === next) recordQueues.delete(id);
  }
}

async function mutateRecord(
  id: string,
  mutate: (record: SessionRecord) => void | Promise<void>,
): Promise<void> {
  await enqueueRecord(id, async (record) => {
    if (!record) return;
    await mutate(record);
    await writeRecord(id, record);
  });
}

export async function createClientSession(input: {
  title: string;
  mode: Session["mode"];
  duration_min: number;
  tools?: Session["tools"];
  prompt?: Session["prompt"];
  persona?: Session["persona"];
  tone?: Session["tone"];
}): Promise<Session> {
  const session: Session = {
    id: crypto.randomUUID(),
    title: input.title,
    mode: input.mode,
    duration_min: input.duration_min,
    created_at: new Date().toISOString(),
    status: "created",
    tools: input.tools,
    prompt: input.prompt,
    persona: input.persona,
    tone: input.tone,
  };
  await writeRecord(session.id, { session, turns: [] });
  return session;
}

export async function getClientSession(id: string): Promise<Session | undefined> {
  return enqueueRecord(id, (record) => record?.session);
}

export async function setClientSessionStatus(id: string, status: Session["status"]): Promise<void> {
  await mutateRecord(id, (record) => {
    record.session.status = status;
    if (status === "interviewing" && !record.session.started_at) {
      record.session.started_at = new Date().toISOString();
    }
  });
}

export async function listClientSessions(): Promise<Session[]> {
  const dir = await root();
  const sessions: Session[] = [];
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind !== "file" || !name.endsWith(".json")) continue;
    const file = await handle.getFile();
    const record = JSON.parse(await file.text()) as SessionRecord;
    const parsed = v.safeParse(SessionSchema, record.session);
    if (!parsed.success) continue;
    sessions.push(parsed.output);
  }
  return sessions;
}

/** Delete one client session record (and its queued turns) from OPFS. */
export async function deleteClientSession(id: string): Promise<void> {
  const dir = await root();
  try {
    await dir.removeEntry(`${id}.json`);
  } catch {
    // already absent is success for delete
  }
  try {
    const meta = await metaRoot();
    await meta.removeEntry(`pending-turns-${id}.json`);
  } catch {
    // absent is fine
  }
}

/** Delete every client session record (and its queued turns) from OPFS. */
export async function clearClientSessions(): Promise<void> {
  const dir = await root();
  const names: string[] = [];
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind === "file" && name.endsWith(".json")) names.push(name);
  }
  for (const name of names) await dir.removeEntry(name);
  try {
    await dir.removeEntry("meta", { recursive: true });
  } catch {
    // absent is fine
  }
}

export async function getClientTurns(id: string): Promise<Turn[]> {
  return enqueueRecord(id, (record) => record?.turns ?? []);
}

export async function appendClientTurn(id: string, turn: Turn): Promise<void> {
  await mutateRecord(id, (record) => {
    record.turns.push(turn);
  });
}

export async function getClientReport(id: string): Promise<Report | undefined> {
  return enqueueRecord(id, (record) => record?.report);
}

export async function saveClientReport(id: string, report: Report): Promise<void> {
  await mutateRecord(id, (record) => {
    record.report = report;
  });
}

interface QueueRecord {
  pending: PendingTurn[];
}

async function readQueue(id: string): Promise<QueueRecord> {
  const dir = await metaRoot();
  let handle: FileSystemFileHandle;
  try {
    handle = await dir.getFileHandle(`pending-turns-${id}.json`);
  } catch {
    return { pending: [] };
  }
  return JSON.parse(await (await handle.getFile()).text()) as QueueRecord;
}

async function writeQueue(id: string, record: QueueRecord): Promise<void> {
  const dir = await metaRoot();
  const handle = await dir.getFileHandle(`pending-turns-${id}.json`, { create: true });
  const writable = await handle.createWritable();
  await writable.write(JSON.stringify(record));
  await writable.close();
}

export async function enqueuePendingTurn(id: string, turn: PendingTurn): Promise<void> {
  const record = await readQueue(id);
  record.pending.push(turn);
  await writeQueue(id, record);
}

export async function dequeuePendingTurn(id: string, turnId: string): Promise<void> {
  const record = await readQueue(id);
  record.pending = record.pending.filter((t) => t.id !== turnId);
  await writeQueue(id, record);
}

export async function getPendingTurns(id: string): Promise<PendingTurn[]> {
  return (await readQueue(id)).pending;
}
