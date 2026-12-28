// One JSON object on stdin. Never interpret chat input as command line options or code.
import { calculate } from "./registry.ts";
import { schemas } from "./schema.ts";

const [name] = process.argv.slice(2);
if (name === "--list") {
  console.log(JSON.stringify(schemas()));
} else {
  try {
    let input = "";
    for await (const part of process.stdin.setEncoding("utf8")) {
      input += part;
      if (input.length > 8192) throw Error("Input too long");
    }
    console.log(calculate(name, JSON.parse(input)));
  } catch {
    console.error("Invalid calculation. Use --list to check names, units and bounds.");
    process.exitCode = 1;
  }
}
