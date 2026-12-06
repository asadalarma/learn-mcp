import { z } from "zod";
import type { Identity } from "./identity";

// Notes live in Workers KV, never in the Worker's memory. From step 4 every key
// starts with the company and the owner:  org:<orgId>:user:<userId>:note:<id>
// and every read, list and delete goes through ONE helper that builds that
// prefix from the verified identity. Tools never build keys themselves.

export const NoteId = z
  .string()
  .regex(/^[a-z0-9]{8,32}$/)
  .describe("A note id exactly as returned by list_notes or create_note, e.g. 'k3j9x0aq'");

export const NoteSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  tag: z.enum(["customer", "followup", "pricing", "other"]),
  createdAt: z.string(),
});
export type Note = z.infer<typeof NoteSchema>;
export type NoteSummary = Pick<Note, "id" | "title" | "tag" | "createdAt">;

// The only place a note key is built.
export function notePrefix(who: Pick<Identity, "orgId" | "userId">): string {
  return `org:${who.orgId}:user:${who.userId}:note:`;
}

export function newId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
}

export async function putNote(kv: KVNamespace, who: Identity, note: Note): Promise<void> {
  await kv.put(notePrefix(who) + note.id, JSON.stringify(note), {
    metadata: { title: note.title, tag: note.tag, createdAt: note.createdAt },
  });
}

export async function getNote(kv: KVNamespace, who: Identity, id: string): Promise<Note | null> {
  const raw = await kv.get(notePrefix(who) + id);
  return raw ? NoteSchema.parse(JSON.parse(raw)) : null;
}

export async function getNoteText(kv: KVNamespace, who: Identity, id: string): Promise<string | null> {
  const note = await getNote(kv, who, id);
  return note ? `${note.title} [${note.tag}]\n${note.body}` : null;
}

export async function deleteNote(kv: KVNamespace, who: Identity, id: string): Promise<boolean> {
  const key = notePrefix(who) + id;
  const exists = (await kv.get(key)) !== null;
  if (exists) await kv.delete(key);
  return exists;
}

export async function listNotes(
  kv: KVNamespace,
  who: Identity,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const prefix = notePrefix(who);
  const page = await kv.list<{ title: string; tag: Note["tag"]; createdAt: string }>({ prefix, limit, cursor });
  return {
    notes: page.keys.map((k) => ({
      id: k.name.slice(prefix.length),
      title: k.metadata?.title ?? "(untitled)",
      tag: k.metadata?.tag ?? "other",
      createdAt: k.metadata?.createdAt ?? "",
    })),
    nextCursor: page.list_complete ? null : page.cursor,
  };
}
