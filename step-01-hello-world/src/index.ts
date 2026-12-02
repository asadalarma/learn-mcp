import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// Called once PER REQUEST by the handler. Building a fresh server each time
// keeps requests isolated: nothing one caller sends can leak into another's.
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a friendly greeting for a person. Use when the user asks to greet, welcome or say hello to someone by name.",
      inputSchema: z.object({
        name: z.string().min(1).max(100).describe("The name of the person to greet, e.g. 'Amina'"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => ({
      content: [{ type: "text", text: `Hello, ${name}! Welcome to Stockroom.` }],
    }),
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time in an IANA time zone (for example 'Asia/Karachi'). Defaults to UTC when no time zone is given.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .optional()
          .describe("IANA time zone name, e.g. 'America/New_York'. Defaults to 'UTC'."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      try {
        const time = new Intl.DateTimeFormat("en-GB", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: tz,
        }).format(new Date());
        return { content: [{ type: "text", text: `${time} (${tz})` }] };
      } catch {
        // A recoverable error the model can read and retry from.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown time zone "${tz}". Use an IANA name such as "Europe/London" or "Asia/Karachi".`,
            },
          ],
        };
      }
    },
  );

  return server;
}

// Created once when the Worker starts; it holds no request data.
const handler = createMcpHandler(createServer);

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
