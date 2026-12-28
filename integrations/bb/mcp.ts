// Optional, local MCP stdio transport. No HTTP listener, file access or diary client.
import { once } from "node:events";
import { calculate } from "./registry.ts";
import { schemas } from "./schema.ts";

const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
let phase = "new";

function handle(line: string) {
  let req;
  const error = (code: number, message: string, id: unknown = null) => ({jsonrpc: "2.0", id, error: {code, message}});
  try {
    req = JSON.parse(line);
  } catch {
    return error(-32700, "Parse error");
  }
  if (req?.jsonrpc !== "2.0" || typeof req.method !== "string") return error(-32600, "Invalid request");
  const {id, method, params} = req;
  if (id === undefined) {
    if (method === "notifications/initialized" && phase === "initializing") phase = "ready";
    return;
  }
  if (typeof id !== "string" && !Number.isSafeInteger(id)) return error(-32600, "Invalid id");
  const ok = (result: unknown) => ({jsonrpc:"2.0", id, result});
  if (method === "ping") return ok({});
  if (method === "initialize" && phase === "new") {
    if (typeof params?.protocolVersion !== "string") return error(-32602, "Expected protocolVersion", id);
    phase = "initializing";
    return ok({
      protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: {tools:{}}, serverInfo: {name:"endurance-calculators", version:"0.3.0"},
    });
  }
  if (phase !== "ready") return error(-32600, "Initialize first", id);
  if (method === "tools/list") return ok({tools: schemas()});
  if (method !== "tools/call") return error(-32601, "Method not found", id);
  if (typeof params?.name !== "string") return error(-32602, "Expected tool name", id);
  try {
    return ok({ content: [{type:"text", text:calculate(params.name, params.arguments)}] });
  } catch (e) {
    return ok({isError:true, content:[{type:"text", text:e instanceof Error ? e.message : "Invalid calculation"}]});
  }
}

// Bound pending input even if a client omits the newline.
let pending = "";
for await (const chunk of process.stdin.setEncoding("utf8")) {
  const lines = (pending + chunk).split("\n");
  pending = lines.pop()!;
  if (pending.length > 65536) process.exit(1);
  for (const line of lines) {
    if (line.length > 65536) process.exit(1);
    const response = handle(line);
    if (response && !process.stdout.write(JSON.stringify(response) + "\n")) await once(process.stdout, "drain");
  }
}
