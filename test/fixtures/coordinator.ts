import type { TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../../src/store.ts";
import { T3 } from "../../src/t3.ts";

type CoordinatorConstructor<T> = new (
  store: Store,
  worker: T3,
  directory: string,
  origin: string,
  notify: () => void,
) => T;
export function coordinatorFixture<T extends { close: () => void }>(
  t: TestContext,
  Coordinator: CoordinatorConstructor<T>,
) {
  const directory = mkdtempSync(join(tmpdir(), "tot-coordinator-fixture-"));
  const store = new Store(directory),
    worker = new T3(store);
  const coordinator = new Coordinator(store, worker, directory, "http://127.0.0.1:4317", () => {});
  t.after(() => {
    coordinator.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, store, worker, coordinator };
}
