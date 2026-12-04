# Bad design vs good design

The bad version is in [src/bad-example.ts](src/bad-example.ts) and is never registered. The good ones are in [src/index.ts](src/index.ts).

| | Bad (`do_note`) | Good (`get_note`, `delete_note`, ...) |
| --- | --- | --- |
| **Name** | `do_note` says nothing about what it does | One verb and one thing each: `get_note`, `delete_note` |
| **Description** | Empty, so the model has nothing to choose with | Says when to use it, when not to, and what comes next ("call list_notes first") |
| **Input** | `action: string`, `data: any`: any guess is accepted | `id` must match a pattern, `tag` is an enum, text has length limits, so bad calls fail early and clearly |
| **Granularity** | One tool reads, writes and deletes | Four small tools, so each does one job and can be annotated honestly |
| **Annotations** | None, so a host can't tell it deletes | `readOnlyHint` on reads, `destructiveHint` on `delete_note`, so hosts can ask before deleting |
| **Output** | A string | Text for people plus `structuredContent` matching an `outputSchema` |
| **Errors** | Would throw "failed" | "No note with id X. Call list_notes to see the valid ids" |

Why the good version is called correctly more often: the model chooses from names, descriptions and schemas alone. With a vague name and an empty description it must guess; with a narrow name, a "use when" description and an enum, there is one obvious choice and few ways to get the arguments wrong.
