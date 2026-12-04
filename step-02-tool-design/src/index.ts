import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import {
  NoteId,
  NoteSchema,
  deleteNote,
  getNote,
  listNotes,
  newId,
  putNote,
  type Note,
} from "./notes";

// Tool results are untrusted text for the next model call: we return stored
// note text as data inside structuredContent, and never add instructions to it.
function ok<T extends Record<string, unknown>>(text: string, structured: T) {
  return { content: [{ type: "text" as const, text }], structuredContent: structured };
}

// A recoverable error: it says what went wrong AND what to try next.
function fail(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

function createServer(kv: KVNamespace): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "1.0.0" });

  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List saved account notes (id, title, tag), Use this first when the user asks what notes exist, or when you need a note's id. Does not return note bodies: call get_note for the full text. Returns at most `limit` notes; pass `nextCursor` back as `cursor` for more.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(20).describe("Max notes to return (1-50)"),
        cursor: z.string().max(500).optional().describe("The nextCursor from a previous list_notes call"),
      }),
      outputSchema: z.object({
        notes: z.array(z.object({ id: z.string(), title: z.string(), tag: z.string(), createdAt: z.string() })),
        nextCursor: z.string().nullable(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit, cursor }) => {
      const result = await listNotes(kv, limit, cursor);
      const text = result.notes.length
        ? result.notes.map((n) => `${n.id}: ${n.title} [${n.tag}]`).join("\n")
        : "No notes yet. Use create_note to add one.";
      return ok(text, result);
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get one note",
      description:
        "Read the full text of ONE note by its id. Use after list_notes when the user wants the details of a specific note. Do not guess ids.",
      inputSchema: z.object({ id: NoteId }),
      outputSchema: z.object({ note: NoteSchema }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await getNote(kv, id);
      if (!note) {
        return fail(`No note with id "${id}". Call list_notes to see the valid ids, then retry with one of them.`);
      }
      return ok(`${note.title} [${note.tag}]\n${note.body}`, { note });
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create a note",
      description:
        "Save a NEW account note, for example a call summary or a follow-up reminder. Use only when the user asks to save, record or remember something. Creates a new note each time; it never edits an existing one.",
      inputSchema: z.object({
        title: z.string().min(1).max(120).describe("Short title, e.g. 'Karachi Foods price list'"),
        body: z.string().min(1).max(4000).describe("The note text"),
        tag: z
          .enum(["customer", "followup", "pricing", "other"])
          .default("other")
          .describe("Category: customer (about a person or account), followup (a to-do), pricing, or other"),
      }),
      outputSchema: z.object({ note: NoteSchema }),
      // Adds data but removes nothing, and calling twice makes two notes.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ title, body, tag }) => {
      const note: Note = { id: newId(), title, body, tag, createdAt: new Date().toISOString() };
      await putNote(kv, note);
      return ok(`Saved note ${note.id}: ${note.title}`, { note });
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete ONE note by id. This cannot be undone. Use only when the user clearly asks to delete a specific note; if unsure which note, call list_notes and confirm with the user first.",
      inputSchema: z.object({ id: NoteId }),
      outputSchema: z.object({ deleted: z.boolean(), id: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const deleted = await deleteNote(kv, id);
      if (!deleted) {
        return fail(`No note with id "${id}", so nothing was deleted. Call list_notes to see the valid ids.`);
      }
      return ok(`Deleted note ${id}.`, { deleted: true, id });
    },
  );

  return server;
}

// Created once; the factory runs per request. The KV binding is read from `env`
// of the current request, so no request data lives in module scope.
const handler = createMcpHandler(() => createServer(env.NOTES));

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
