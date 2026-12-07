import { defineTool } from "@deepseek-ai/dsh-tools";
import { openWorkspace } from "./workspace-files.mjs";

export const name = "writing-workspace-tools";
export const inject = ["tools"];
export function apply(ctx) {
  const grant = JSON.parse(process.env.DSH_WORKSPACE_GRANT);
  const files = openWorkspace(grant);
  ctx.on("dispose", () => files.close());
  const parameter = { type: "string", required: true };
  const register = (name, description, parameters, execute) => {
    ctx.tools.register(
      defineTool({
        name,
        description,
        parameters,
        output: {
          schema: { type: "string" },
          render: (_args, value) => [{ type: "text", text: value }],
        },
        execute: async (args, exec) => execute(args, exec.signal),
      }),
    );
  };
  register(
    "read_file",
    "Read a bounded window from an authorized project text file. Allowed: manuscript.md, outline.md, project.json, locks.json, comments.json, AGENTS.md. Use the exact filename. Returns JSON with text and next_offset; keep reading at next_offset until null to read the full file. offset defaults to 0; limit defaults to and cannot exceed 32768 characters.",
    {
      file_path: parameter,
      offset: { type: "integer" },
      limit: { type: "integer" },
    },
    (args, signal) =>
      JSON.stringify(
        files.readWindow(args.file_path, args.offset, args.limit, signal),
      ),
  );
  if (grant.write) {
    register(
      "write_file",
      "Atomically save manuscript.md or outline.md after the user confirmed the plan. Use the exact filename.",
      { file_path: parameter, content: parameter },
      (args, signal) => files.write(args.file_path, args.content, signal),
    );
    register(
      "edit_file",
      "Atomically replace one exact, unique passage in manuscript.md or outline.md. Read the file first; old_text must occur exactly once.",
      { file_path: parameter, old_text: parameter, new_text: parameter },
      (args, signal) =>
        files.edit(args.file_path, args.old_text, args.new_text, signal),
    );
  }
  ctx.provide("writingWorkspaceTools", {});
}
