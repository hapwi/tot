import type { ThreadId } from "@t3tools/contracts";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as KeyedLock from "@t3tools/shared/KeyedLock";
import type * as EffectOutbox from "./EffectOutbox.ts";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProjectStore from "./ProjectStore.ts";
import type * as Context from "effect/Context";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import type * as ServerSettings from "../serverSettings.ts";
import type * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import type { CheckpointServiceV2 } from "./CheckpointService.ts";
import type { CommandPolicyV2 } from "./CommandPolicy.ts";
import type { CommandReceiptStoreV2 } from "./CommandReceiptStore.ts";
import type { ContextHandoffServiceV2 } from "./ContextHandoffService.ts";
import type { EventSinkV2 } from "./EventSink.ts";
import type { ProjectionStoreV2 } from "./ProjectionStore.ts";
import type { ProviderAdapterRegistryV2 } from "./ProviderAdapterRegistry.ts";
import type { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";
import type { ProviderSwitchServiceV2 } from "./ProviderSwitchService.ts";
import type { RuntimePolicyV2 } from "./RuntimePolicy.ts";
import type { ThreadForkServiceV2 } from "./ThreadForkService.ts";

export interface OrchestratorServices {
  readonly checkpointService: CheckpointServiceV2["Service"];
  readonly commandPolicy: CommandPolicyV2["Service"];
  readonly contextHandoffService: ContextHandoffServiceV2["Service"];
  readonly eventSink: EventSinkV2["Service"];
  readonly commandReceipts: CommandReceiptStoreV2["Service"];
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly projects: ProjectStore.ProjectStoreV2["Service"];
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly effectOutbox: EffectOutbox.EffectOutboxV2["Service"];
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly providerAdapters: ProviderAdapterRegistryV2["Service"];
  readonly continuationRequests: Context.Service.Shape<
    typeof ProviderContinuationRequests.ProviderContinuationRequests
  >;
  readonly providerSessions: ProviderSessionManagerV2["Service"];
  readonly providerSwitchService: ProviderSwitchServiceV2["Service"];
  readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
  readonly runtimePolicy: RuntimePolicyV2["Service"];
  readonly threadForkService: ThreadForkServiceV2["Service"];
  readonly threadDispatch: ThreadCommandExecutor.ThreadCommandExecutor["Service"];
  readonly directIntake: KeyedLock.KeyedLock<ThreadId>;
}
