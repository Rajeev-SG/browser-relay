// About 150,000 tokens of ordinary, unrelated work: a real first turn in which
// the user pasted modules from Python's standard library for review. Every run
// of the large-conversation arms forks from it.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MODULES = ["argparse.py", "difflib.py", "configparser.py", "shutil.py", "statistics.py", "optparse.py", "threading.py", "ipaddress.py", "pickle.py", "traceback.py", "dataclasses.py"];

export function padding(chars) {
  const dir = execFileSync("uv", ["run", "python", "-I", "-c", "import sysconfig;print(sysconfig.get_paths()['stdlib'])"]).toString().trim();
  let text = "";
  for (const name of MODULES) {
    if (text.length >= chars) break;
    text += `\n\n<file path="vendor/${name}">\n${readFileSync(join(dir, name), "utf8").slice(0, chars - text.length)}\n</file>`;
  }
  if (text.length < chars) throw new Error("not enough padding");
  return `We are reviewing some vendored modules before an upgrade. Read them; we will come back to them later. Reply with one short line per file saying what it is for, and nothing else.${text}`;
}
