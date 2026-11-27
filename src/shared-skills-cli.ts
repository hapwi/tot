import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { activeSharedSkills, installSharedSkill, verifySharedSkill } from "./shared-skills.ts";

const data =
  process.env.TOT_DATA_DIR ??
  join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "tot");
const [action, value, file, separator, ...args] = process.argv.slice(2);
try {
  if (action === "install" && value && !file) {
    console.log(JSON.stringify(installSharedSkill(data, value)));
  } else if (action === "list" && !value) {
    console.log(JSON.stringify(activeSharedSkills(data), null, 2));
  } else if (action === "run" && value && file?.startsWith("scripts/") && separator === "--") {
    const { manifest, root } = verifySharedSkill(data, value);
    if (!manifest.files.some((item) => item.path === file))
      throw new Error("That script is not in the approved package.");
    const interpreter = {
      ".sh": "bash",
      ".py": "python3",
      ".js": "node",
      ".mjs": "node",
      ".cjs": "node",
    }[extname(file) as ".sh" | ".py" | ".js" | ".mjs" | ".cjs"];
    if (!interpreter) throw new Error("Bundled scripts must use Bash, Python, or JavaScript.");
    // Keep the caller's project working directory and permissions. The script itself comes from the pin.
    const result = spawnSync(interpreter, [join(root, file), ...args], { stdio: "inherit" });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } else {
    throw new Error(
      "Usage: shared-skills-cli.ts install <skill-folder> | list | run <revision> <scripts/file> -- [args]",
    );
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
