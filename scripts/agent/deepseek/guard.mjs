// Fail closed before ACP starts if the native registry exceeds the connection's grant.
import { writeFileSync } from "node:fs";
export const name = "writing-profile-guard";
export const inject = [
  "tools",
  "agents",
  "llm",
  "sessionPersistence",
  "sessions",
];
export function apply(ctx) {
  const grant = process.env.DSH_WORKSPACE_GRANT
    ? JSON.parse(process.env.DSH_WORKSPACE_GRANT)
    : null;
  const expected = grant
    ? grant.write
      ? ["edit_file", "read_file", "write_file"]
      : ["read_file"]
    : [];
  const check = (scope) => {
    const names = ctx.tools
      .definitions(scope)
      .map((tool) => tool.name)
      .sort();
    if (JSON.stringify(names) !== JSON.stringify(expected))
      throw Error("Writing profile unexpectedly exposes tools");
  };
  check();
  ctx.on("tools/change", () => check());
  ctx.on("agent/created", ({ agent }) => check(agent));
  writeFileSync(
    process.env.DSH_INVENTORY_FILE,
    JSON.stringify({ tools: expected }),
    {
      mode: 0o600,
    },
  );
  ctx.provide("writingProfileGuard", {});
}
