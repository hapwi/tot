import type { ActAs } from "../../src/act-as.ts";
import type { T3ChatCoordinator } from "../../src/chat/coordinator.ts";
import { PersonaThreads } from "../../src/chat/persona-threads.ts";
import { ProjectWorkerWaits } from "../../src/chat/project-worker-wait.ts";
import type { ChatProviderSession } from "../../src/shared/settings.ts";
import type { Store } from "../../src/store.ts";

type PersonaCoordinatorFixture = {
  store: Store;
  session?: () => Pick<ChatProviderSession, "id" | "environmentId"> | null;
  nativeMcp?: object;
  [key: string]: unknown;
};

export function personaThreadsFixture(main: PersonaCoordinatorFixture, actAs: ActAs) {
  const nativeMcp = { ...main.nativeMcp };
  const coordinator = { session: () => null, ...main, nativeMcp } as T3ChatCoordinator;
  Object.assign(nativeMcp, { workerWaits: new ProjectWorkerWaits(coordinator) });
  return new PersonaThreads(coordinator, actAs);
}
