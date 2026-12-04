// A DELIBERATELY BAD tool, for the comparison in COMPARISON.md.
// It is never registered in the server. Do not copy this style.
import { z } from "zod";

export const badTool = {
  name: "do_note", // vague: do what?
  description: "", // the model has nothing to choose with
  inputSchema: z.object({
    action: z.string(), // free text instead of an enum: "delete", "remove", "del"?
    data: z.any(), // anything goes, so nothing is validated early
  }),
  // No annotations: a host cannot tell this reads AND deletes.
  // Failure would be: throw new Error("failed")  <- no hint what to do next
};
