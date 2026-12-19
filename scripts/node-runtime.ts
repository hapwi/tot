/** Same supported LTS range as engines.node. Earlier Node 26 builds lack the JSON.parse fix. */
export function assertNodeRuntime(version: string) {
  const match = /^v?26\.(\d+)\.(\d+)$/.exec(version);
  if (!match || Number(match[1]) < 15 || (Number(match[1]) === 15 && Number(match[2]) < 1))
    throw new Error("Node 26.15.1 or a newer Node 26 LTS patch is required.");
}
