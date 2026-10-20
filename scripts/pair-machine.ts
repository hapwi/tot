import { errorMessage } from "../src/shared/json.ts";
import { parseArgs } from "node:util";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pairingCommand, saveInvitation } from "../src/pairing.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    directory: { type: "string" },
    origin: { type: "string" },
    label: { type: "string" },
    access: { type: "string" },
    out: { type: "string" },
    device: { type: "string" },
  },
});
try {
  const directory = resolve(
    values.directory ??
      process.env.TOT_DATA_DIR ??
      join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "tot"),
  );
  const command = positionals[0];
  if (command !== "grant" && command !== "list" && command !== "revoke")
    throw new Error("Use grant, list, or revoke.");
  if (command === "grant" && (!values.out || !values.origin))
    throw new Error("Grant requires --origin and --out. Invitations are never printed.");
  if (command === "grant") {
    if (!values.out || !values.origin) throw new Error("Grant requires --origin and --out.");
    const result = await pairingCommand(directory, {
      command,
      origin: values.origin,
      label: values.label,
      access: values.access,
    });
    saveInvitation(resolve(values.out), result);
    console.log(
      "Private invitation written. Select it on the approved website within five minutes.",
    );
  } else if (command === "revoke") {
    if (!values.device) throw new Error("Revoke requires --device.");
    console.log(
      JSON.stringify(
        await pairingCommand(directory, { command, deviceId: values.device }),
        null,
        2,
      ),
    );
  } else console.log(JSON.stringify(await pairingCommand(directory, { command }), null, 2));
} catch (error) {
  console.error(errorMessage(error));
  process.exitCode = 1;
}
