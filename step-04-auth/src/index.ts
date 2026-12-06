import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import {
  NoteId,
  NoteSchema,
  deleteNote,
  getNoteText,
  getNote,
  listNotes,
  newId,
  putNote,
  type Note,
} from "./notes";
import { isAdmin, listMembers, resolveIdentity, type Identity } from "./identity";
import { createAuth, type Auth } from "./auth";
import { requireMcpAuth } from "@better-auth/mcp";
import { consentPage, signInPage, selectOrganizationPage, html } from "./pages";

// Tool results are untrusted text for the next model call: we return stored
// note text as data inside structuredContent, and never add instructions to it.
function ok<T extends Record<string, unknown>>(text: string, structured: T) {
  return { content: [{ type: "text" as const, text }], structuredContent: structured };
}

// A recoverable error: it says what went wrong AND what to try next.
function fail(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

export function createServer(kv: KVNamespace, db: D1Database, who: Identity): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-04", version: "1.0.0" });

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
      const result = await listNotes(kv, who, limit, cursor);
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
      const note = await getNote(kv, who, id);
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
      await putNote(kv, who, note);
      notifyListChanged();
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
      const deleted = await deleteNote(kv, who, id);
      if (!deleted) {
        return fail(`No note with id "${id}", so nothing was deleted. Call list_notes to see the valid ids.`);
      }
      notifyListChanged();
      return ok(`Deleted note ${id}.`, { deleted: true, id });
    },
  );

  // ADMIN-ONLY tool. The role was looked up in the database for THIS request.
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the caller's company with their roles. Admins and owners only. Use when an admin asks who has access.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      if (!isAdmin(who)) {
        return fail("Forbidden (403): only company admins can list members. Ask an admin of your company.");
      }
      const members = await listMembers(db, who.orgId);
      return ok(members.map((m) => `${m.name} <${m.email}> (${m.role})`).join(", ") || "No members.", { members });
    },
  );

  // RESOURCES: read-only data at a URI that the app or user chooses to attach
  // (the model does not pick these, unlike tools). One template covers every note.
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      // resources/list: one entry per note, built from KV metadata.
      list: async () => {
        const { notes } = await listNotes(kv, who, 100);
        return {
          resources: notes.map((n) => ({
            uri: `note://${n.id}`,
            name: n.title,
            description: `Account note, tag: ${n.tag}`,
            mimeType: "text/plain",
          })),
        };
      },
    }),
    { title: "Account note", description: "The full text of one saved account note.", mimeType: "text/plain" },
    // resources/read. The id comes from the URI, so validate it like tool input.
    async (uri, variables) => {
      const id = NoteId.safeParse(variables.id);
      const text = id.success ? await getNoteText(kv, who, id.data) : null;
      if (text === null) throw new Error(`No note at ${uri.href}. Call resources/list or list_notes for valid ids.`);
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text }] };
    },
  );

  // PROMPT: a message template a PERSON picks (often from a slash menu).
  // Few servers use prompts today; reusable procedures are skills (step 10).
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description: "Ask for a short summary of the saved account notes, optionally for one tag.",
      argsSchema: z.object({
        tag: z.enum(["customer", "followup", "pricing", "other"]).optional().describe("Only summarize notes with this tag"),
      }),
    },
    ({ tag }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text:
              "Summarize my saved account notes" +
              (tag ? ` tagged "${tag}"` : "") +
              ". First call list_notes" +
              (tag ? ` and keep only notes tagged "${tag}"` : "") +
              ", then read each one with get_note (the same text is available as a note://{id} resource). " +
              "Give me a short bulleted summary, then a list of follow-ups with who and when. " +
              "If there are no notes, say so instead of inventing any.",
          },
        },
      ],
    }),
  );

  return server;
}

// Tell clients with an open listen stream that the resource list changed.
// (Clients without one just call resources/list again.)
function notifyListChanged(): void {
  handler.notify.resourcesChanged();
}

// The MCP handler is created ONCE. The factory runs per request and receives the
// identity we resolved (and verified against the database) for that request.
const handler = createMcpHandler((ctx) => {
  const who = ctx.authInfo?.extra?.identity as Identity | undefined;
  if (!who) throw new Error("No verified identity on this request.");
  return createServer(env.NOTES, env.AUTH_DB, who);
});

// Auth holds configuration only (no request data), so one lazy instance is fine.
let authInstance: Auth | undefined;
const getAuth = (): Auth => (authInstance ??= createAuth(env));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export default {
  async fetch(request, _env, ctx): Promise<Response> {
    const url = new URL(request.url);
    const auth = getAuth();
    const p = url.pathname;

    // Better Auth's own endpoints (sign-in, OAuth authorize/token, JWKS, ...).
    if (p.startsWith("/api/auth/")) return auth.handler(request);

    // OAuth discovery documents that live at the root of the domain.
    if (p.startsWith("/.well-known/")) {
      const res = await auth.handler(request);
      if (res.status !== 404) return res;
      return json(404, { error: "not_found" });
    }

    // Our three small pages for the OAuth sign-in flow.
    if (p === "/sign-in") return html(signInPage());
    if (p === "/select-organization") return html(selectOrganizationPage());
    if (p === "/consent") return consentPage(auth, request);

    if (p === "/mcp") {
      // 401 (with discovery info) when there is no valid token for THIS server.
      const protectedHandler = requireMcpAuth(
        auth,
        async (req, claims) => {
          // Company comes from the verified token; role comes from the database.
          const resolved = await resolveIdentity(env.AUTH_DB, claims as Record<string, unknown>);
          if (!resolved.ok) return json(resolved.status, { error: resolved.message });
          return handler.fetch(req, {
            authInfo: {
              token: "verified",
              clientId: String(claims.azp ?? "unknown"),
              scopes: String(claims.scope ?? "").split(" "),
              extra: { identity: resolved.identity },
            },
          });
        },
        { resource: `${env.BASE_URL}/mcp`, requiredScopes: ["mcp:tools"] },
      );
      return protectedHandler(request);
    }

    void ctx;
    return new Response("Stockroom notes MCP server. Connect a client to /mcp.", { status: 200 });
  },
} satisfies ExportedHandler<Env>;
