import { z } from "zod";

// Notes live in Workers KV, never in the Worker's memory: Cloudflare may run
// many copies of this Worker, and a copy can vanish between two calls.
// KV is eventually consistent (changes can take up to a minute to show up in
// other regions), which is fine for notes.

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

const PREFIX = "note:";

export function newId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
}

export async function putNote(kv: KVNamespace, note: Note): Promise<void> {
  // Title and tag go in KV metadata so list_notes needs no extra reads.
  await kv.put(PREFIX + note.id, JSON.stringify(note), {
    metadata: { title: note.title, tag: note.tag, createdAt: note.createdAt },
  });
}

export async function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
  const raw = await kv.get(PREFIX + id);
  return raw ? NoteSchema.parse(JSON.parse(raw)) : null;
}

// Plain text a resource returns for one note.
export async function getNoteText(kv: KVNamespace, id: string): Promise<string | null> {
  const note = await getNote(kv, id);
  return note ? `${note.title} [${note.tag}]
${note.body}` : null;
}

export async function deleteNote(kv: KVNamespace, id: string): Promise<boolean> {
  const exists = (await kv.get(PREFIX + id)) !== null;
  if (exists) await kv.delete(PREFIX + id);
  return exists;
}

export type NoteSummary = Pick<Note, "id" | "title" | "tag" | "createdAt">;

export async function listNotes(
  kv: KVNamespace,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const page = await kv.list<{ title: string; tag: Note["tag"]; createdAt: string }>({
    prefix: PREFIX,
    limit,
    cursor,
  });
  return {
    notes: page.keys.map((k) => ({
      id: k.name.slice(PREFIX.length),
      title: k.metadata?.title ?? "(untitled)",
      tag: k.metadata?.tag ?? "other",
      createdAt: k.metadata?.createdAt ?? "",
    })),
    nextCursor: page.list_complete ? null : page.cursor,
  };
}
