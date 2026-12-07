// Snapshot of the live supported T3 MCP tool signatures used by Tot.
// Source API contracts stay separate from Tot's durable state models.
export interface T3Tools {
  list_scheduled_tasks: {
    input: { projectId?: string | null; [key: string]: unknown };
    output: {
      tasks: Array<{
        boundThreadId: string | null;
        enabled: boolean;
        lastRunStatus: "never" | "running" | "succeeded" | "failed";
        nextRunAt: string | null;
        projectId: string;
        prompt: string;
        // Structured trigger. Pass an object with type 'interval', 'fixed_time' or 'webhook'.
        schedule:
          | {
              // Positive interval in milliseconds.
              everyMs: number;
              // Select interval scheduling.
              type: "interval";
              [key: string]: unknown;
            }
          | {
              timeOfDay: string;
              // Select a fixed local wall-clock time.
              type: "fixed_time";
              weekdays?: Array<number> | null;
              [key: string]: unknown;
            }
          | {
              maxDeliveryAgeMinutes?: number | null | null;
              signature: {
                // How the HMAC-SHA256 digest is encoded in the header.
                encoding: "hex" | "base64";
                header: string;
                // Text before the digest in the header value, such as 'sha256='. Empty for none.
                prefix: string;
                [key: string]: unknown;
              } | null;
              // Run when the task's webhook URL receives a request.
              type: "webhook";
              [key: string]: unknown;
            };
        scheduledTaskId: string;
        title: string;
        // Whether requests must carry a valid signature.
        webhookSignature?: "none" | "set" | null;
        // Public URL to give the sender. Absent when this environment has no T3 Connect managed tunnel; the user must enable T3 Connect remote access first.
        webhookUrl?: string | null;
        [key: string]: unknown;
      }>;
      [key: string]: unknown;
    };
  };
  list_thread_pull_requests: {
    input: { threadId?: string | null; [key: string]: unknown };
    output: {
      chains: Array<{ kind: "native" | "derived"; numbers: Array<number>; [key: string]: unknown }>;
      pullRequests: Array<{
        baseBranch: string | null;
        headBranch: string | null;
        host: string;
        isDraft: boolean | null;
        number: number;
        repository: string;
        source: "manual" | "created" | "agent" | "stack" | "stack-dismissed";
        stack: {
          kind: "native" | "derived";
          position: number;
          size: number;
          [key: string]: unknown;
        } | null;
        state: "open" | "closed" | "merged" | null;
        title: string | null;
        url: string;
        watching: boolean;
        [key: string]: unknown;
      }>;
      [key: string]: unknown;
    };
  };
  orchestrator_capabilities: {
    input: {};
    output: {
      features: {
        appOwnedSubagents: boolean;
        asyncPolling: boolean;
        batchThreadCreation: boolean;
        cancellation: boolean;
        incrementalThreadRead: boolean;
        maxBatchThreads: number | "Infinity" | "-Infinity" | "NaN";
        scheduledTasks: boolean;
        threadManagement: boolean;
        [key: string]: unknown;
      };
      inheritedModel: string | null;
      inheritedProviderInstanceId: string | null;
      interactionMode: "default" | "plan";
      parentThreadId: string | null;
      providers: Array<{
        canRunChildTask: boolean;
        canRunCrossProviderChildTask: boolean;
        constraints: Array<string>;
        displayName: string | null;
        driverKind: string;
        models: Array<{
          id: string;
          label: string | null;
          options?: Array<
            | {
                currentValue?: string | null;
                description?: string | null;
                id: string;
                label: string;
                options: Array<{
                  description?: string | null;
                  id: string;
                  isDefault?: boolean | null;
                  label: string;
                  [key: string]: unknown;
                }>;
                promptInjectedValues?: Array<string> | null;
                type: "select";
                [key: string]: unknown;
              }
            | {
                currentValue?: boolean | null;
                description?: string | null;
                id: string;
                label: string;
                type: "boolean";
                [key: string]: unknown;
              }
          > | null;
          [key: string]: unknown;
        }>;
        providerInstanceId: string;
        runtimeModes?: Array<
          "approval-required" | "auto-accept-edits" | "auto" | "full-access"
        > | null;
        [key: string]: unknown;
      }>;
      runtimeMode: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
      [key: string]: unknown;
    };
  };
  t3_attachment_discard: {
    input: { attachmentId: string; [key: string]: unknown };
    output: unknown;
  };
  t3_attachment_prepare_upload: {
    input: {
      upload:
        | {
            mimeType: "image/gif" | "image/jpeg" | "image/png" | "image/webp";
            name: string;
            sizeBytes: number;
            type?: "image";
            [key: string]: unknown;
          }
        | {
            mimeType: string;
            name: string;
            sizeBytes: number;
            type: "file";
            [key: string]: unknown;
          };
      [key: string]: unknown;
    };
    output: {
      attachmentId: string;
      expiresAt: number | "Infinity" | "-Infinity" | "NaN";
      relativeUrl: string;
      [key: string]: unknown;
    };
  };
  t3_pending_request_list: {
    input: { threadId?: string | null; [key: string]: unknown };
    output: { requestIds: Array<string>; [key: string]: unknown };
  };
  t3_pending_request_read: {
    input: { requestId: string; threadId?: string | null; [key: string]: unknown };
    output: {
      questions: Array<{
        allowCustomAnswer?: boolean | null;
        header: string;
        id: string;
        initialAnswer?: string | null;
        multiSelect?: boolean | null;
        options: Array<{
          description: string;
          label: string;
          value?: string | null;
          [key: string]: unknown;
        }>;
        question: string;
        required?: boolean | null;
        [key: string]: unknown;
      }>;
      requestId: string;
      [key: string]: unknown;
    };
  };
  t3_pending_request_respond: {
    input: {
      answers: { [key: string]: unknown };
      requestId: string;
      threadId?: string | null;
      [key: string]: unknown;
    };
    output: { sequence: number; [key: string]: unknown };
  };
  t3_project_list: {
    input: { cursor?: number | null; limit?: number | null; [key: string]: unknown };
    output: {
      nextCursor: number | null;
      projects: Array<{
        autoPull?: boolean | null;
        createdAt: string;
        defaultModelSelection: {
          instanceId?: unknown | null;
          model: unknown;
          options?: unknown | null;
          provider?: unknown | null;
          [key: string]: unknown;
        } | null;
        defaultThreadEnvMode?: "local" | "worktree" | null | null;
        deletedAt: string | null;
        faviconPath?: string | null | null;
        id: string;
        projectIcon?:
          | {
              color:
                | "gray"
                | "red"
                | "orange"
                | "amber"
                | "yellow"
                | "lime"
                | "green"
                | "emerald"
                | "teal"
                | "cyan"
                | "sky"
                | "blue"
                | "indigo"
                | "violet"
                | "purple"
                | "fuchsia"
                | "pink"
                | "rose";
              kind: "lucide";
              monogram?: string | null;
              monogramText?: string | null;
              name: string;
              [key: string]: unknown;
            }
          | { emoji: string; kind: "emoji"; [key: string]: unknown }
          | {
              color:
                | "gray"
                | "red"
                | "orange"
                | "amber"
                | "yellow"
                | "lime"
                | "green"
                | "emerald"
                | "teal"
                | "cyan"
                | "sky"
                | "blue"
                | "indigo"
                | "violet"
                | "purple"
                | "fuchsia"
                | "pink"
                | "rose";
              kind: "monogram";
              text: string;
              [key: string]: unknown;
            }
          | { kind: string; [key: string]: unknown }
          | null
          | null;
        repositoryIdentity?: {
          canonicalKey: string;
          displayName?: string;
          locator: {
            remoteName: string;
            remoteUrl: string;
            source: "git-remote";
            [key: string]: unknown;
          };
          name?: string;
          origin?: { canonicalKey: string; displayName?: string; [key: string]: unknown };
          owner?: string;
          provider?: string;
          rootPath?: string;
          webUrl?: string;
          [key: string]: unknown;
        } | null | null;
        scripts: Array<{
          async?: boolean | null;
          autoOpenPreview?: boolean | null;
          command: string;
          icon: "play" | "test" | "lint" | "configure" | "build" | "debug";
          id: string;
          name: string;
          previewUrl?: string | null;
          runOnSettle?: boolean | null;
          runOnWorktreeCreate: boolean;
          [key: string]: unknown;
        }>;
        title: string;
        updatedAt: string;
        workspaceRoot: string;
        [key: string]: unknown;
      }>;
      [key: string]: unknown;
    };
  };
  t3_project_read: {
    input: { projectId: string; [key: string]: unknown };
    output: {
      autoPull?: boolean | null;
      createdAt: string;
      defaultModelSelection: {
        instanceId?: unknown | null;
        model: unknown;
        options?: unknown | null;
        provider?: unknown | null;
        [key: string]: unknown;
      } | null;
      defaultThreadEnvMode?: "local" | "worktree" | null | null;
      deletedAt: string | null;
      faviconPath?: string | null | null;
      id: string;
      projectIcon?:
        | {
            color:
              | "gray"
              | "red"
              | "orange"
              | "amber"
              | "yellow"
              | "lime"
              | "green"
              | "emerald"
              | "teal"
              | "cyan"
              | "sky"
              | "blue"
              | "indigo"
              | "violet"
              | "purple"
              | "fuchsia"
              | "pink"
              | "rose";
            kind: "lucide";
            monogram?: string | null;
            monogramText?: string | null;
            name: string;
            [key: string]: unknown;
          }
        | { emoji: string; kind: "emoji"; [key: string]: unknown }
        | {
            color:
              | "gray"
              | "red"
              | "orange"
              | "amber"
              | "yellow"
              | "lime"
              | "green"
              | "emerald"
              | "teal"
              | "cyan"
              | "sky"
              | "blue"
              | "indigo"
              | "violet"
              | "purple"
              | "fuchsia"
              | "pink"
              | "rose";
            kind: "monogram";
            text: string;
            [key: string]: unknown;
          }
        | { kind: string; [key: string]: unknown }
        | null
        | null;
      repositoryIdentity?: {
        canonicalKey: string;
        displayName?: string;
        locator: {
          remoteName: string;
          remoteUrl: string;
          source: "git-remote";
          [key: string]: unknown;
        };
        name?: string;
        origin?: { canonicalKey: string; displayName?: string; [key: string]: unknown };
        owner?: string;
        provider?: string;
        rootPath?: string;
        webUrl?: string;
        [key: string]: unknown;
      } | null | null;
      scripts: Array<{
        async?: boolean | null;
        autoOpenPreview?: boolean | null;
        command: string;
        icon: "play" | "test" | "lint" | "configure" | "build" | "debug";
        id: string;
        name: string;
        previewUrl?: string | null;
        runOnSettle?: boolean | null;
        runOnWorktreeCreate: boolean;
        [key: string]: unknown;
      }>;
      title: string;
      updatedAt: string;
      workspaceRoot: string;
      [key: string]: unknown;
    };
  };
  t3_queue_list: {
    input: {
      cursor?: number | null;
      limit?: number | null;
      threadId?: string | null;
      [key: string]: unknown;
    };
    output: {
      items: Array<{
        queuedRunId: string;
        text: string;
        truncated: boolean;
        [key: string]: unknown;
      }>;
      nextCursor: number | null;
      [key: string]: unknown;
    };
  };
  t3_thread_interrupt: {
    input: {
      clientRequestId?: string | null;
      reason?: string | null;
      runId?: string | null;
      threadId: string;
      [key: string]: unknown;
    };
    output: {
      runId: string | null;
      status:
        | "interrupt_requested"
        | "no_active_run"
        | "completed"
        | "failed"
        | "cancelled"
        | "interrupted"
        | "rolled_back";
      threadId: string;
      [key: string]: unknown;
    };
  };
  t3_thread_launch: {
    input: {
      attachments?: Array<
        | {
            id: string;
            mimeType: string;
            name: string;
            sizeBytes: number;
            type: "image";
            [key: string]: unknown;
          }
        | {
            id: string;
            mimeType: string;
            name: string;
            sizeBytes: number;
            source?: { _tag: "pasted-text"; [key: string]: unknown } | null;
            type: "file";
            [key: string]: unknown;
          }
      > | null;
      interactionMode?: "default" | "plan" | null;
      message?: string | null;
      modelSelection?: {
        instanceId?: unknown | null;
        model: unknown;
        options?: unknown | null;
        provider?: unknown | null;
        [key: string]: unknown;
      } | null;
      projectId?: string | null;
      runtimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access" | null;
      scratch?: boolean | null;
      title: string;
      workspaceStrategy?:
        | { branch?: string | null; type: "root"; [key: string]: unknown }
        | {
            branch?: string | null;
            type: "existing_worktree";
            worktreePath: string;
            [key: string]: unknown;
          }
        | {
            baseRef: string;
            branch?: string | null;
            startFromOrigin?: boolean | null;
            type: "worktree";
            [key: string]: unknown;
          }
        | null;
      [key: string]: unknown;
    };
    output: {
      modelSelection: {
        instanceId?: unknown | null;
        model: unknown;
        options?: unknown | null;
        provider?: unknown | null;
        [key: string]: unknown;
      };
      projectId: string;
      runId: string | null;
      status:
        | "preparing"
        | "queued"
        | "starting"
        | "running"
        | "waiting"
        | "completed"
        | "interrupted"
        | "failed"
        | "cancelled"
        | "rolled_back"
        | null;
      threadId: string;
      [key: string]: unknown;
    };
  };
  t3_thread_list: {
    input: {
      cursor?: number | null;
      includeSubagents?: boolean | null;
      limit?: number | null;
      projectId?: string | null;
      settled?: boolean | null;
      snoozed?: boolean | null;
      statuses?: Array<
        | "idle"
        | "preparing"
        | "queued"
        | "starting"
        | "running"
        | "waiting"
        | "completed"
        | "interrupted"
        | "failed"
        | "cancelled"
        | "rolled_back"
      > | null;
      titleContains?: string | null;
      [key: string]: unknown;
    };
    output: {
      currentThreadId: string | null;
      nextCursor: number | null;
      projectId: string;
      threads: Array<{
        createdAt: string;
        createdBy: "user" | "agent" | "system";
        creationSource: "web" | "mobile" | "mcp" | "provider" | "server";
        interactionMode: "default" | "plan";
        itemCount: number;
        latestRunId: string | null;
        linkedPullRequest: {
          number: number;
          projectId: string;
          repository: string;
          url: string;
          [key: string]: unknown;
        } | null;
        model: string;
        parentThreadId: string | null;
        providerInstanceId: string;
        pullRequests?: Array<{
          host: string;
          number: number;
          repository: string;
          source: "manual" | "created" | "agent" | "stack" | "stack-dismissed";
          state: "open" | "closed" | "merged" | null;
          url: string;
          [key: string]: unknown;
        }> | null;
        relationshipToParent: "fork" | "subagent" | null;
        runtimeMode: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
        settled: boolean;
        settledAt: string | null;
        snoozed: boolean;
        snoozedUntil: string | null;
        status:
          | "idle"
          | "preparing"
          | "queued"
          | "starting"
          | "running"
          | "waiting"
          | "completed"
          | "interrupted"
          | "failed"
          | "cancelled"
          | "rolled_back";
        threadId: string;
        title: string;
        updatedAt: string;
        [key: string]: unknown;
      }>;
      total: number;
      [key: string]: unknown;
    };
  };
  t3_thread_organize: {
    input: {
      action:
        | "pin"
        | "unpin"
        | "snooze"
        | "unsnooze"
        | "settle"
        | "unsettle"
        | "archive"
        | "unarchive"
        | "mark_unread";
      snoozedUntil?: string | null;
      threadId?: string | null;
      [key: string]: unknown;
    };
    output: unknown;
  };
  t3_thread_read: {
    input: {
      recent?: boolean | null;
      beforePosition?: number | null;
      beforeItemId?: string | null;
      afterPosition?: number | null;
      itemId?: string | null;
      limit?: number | null;
      maxCharsPerItem?: number | null;
      runLimit?: number | null;
      textOffset?: number | null;
      threadId: string;
      workerDetail?: true;
      view?: "messages" | "activity" | "project-conversation" | "worker-progress" | "worker-messages" | null;
    };
    output: {
      hasMore: boolean;
      items: Array<{
        createdBy: "user" | "agent" | "system" | null;
        creationSource: "web" | "mobile" | "mcp" | "provider" | "server" | null;
        itemId: string;
        messageId: string | null;
        attachments?: Array<{
          id: string;
          name: string;
          mimeType: string;
          sizeBytes: number;
          type: "image" | "file";
          claimedUploadId?: string;
        }>;
        mergeStartsRun?: boolean;
        projectActivityOnly?: true;
        mergedPullRequests?: Array<{ repository: string; number: number; title: string; url: string }>;
        nextTextOffset?: number | null | null;
        position: number;
        runId: string | null;
        senderThreadId?: string | null;
        senderThreadTitle?: string;
        sourceThreadId: string;
        status:
          | "idle"
          | "pending"
          | "running"
          | "waiting"
          | "completed"
          | "failed"
          | "cancelled"
          | "interrupted";
        subagentId?: string | null;
        text: string | null;
        textTruncated: boolean;
        title: string | null;
        type: string;
        updatedAt: string;
        workerProgress?: true;
        workerContext?: {
          preview?: string;
          detail?: string;
          outcome?: "no_matches" | "recovered" | "declined";
          inputHidden?: true;
          command?: true;
          thought?: "summary" | "thinking";
        };
        workerDetail?: {
          label: string;
          state: "visible" | "hidden" | "empty" | "unavailable" | "waiting";
          inputLabel?: string;
          input?: string;
          inputTruncated?: boolean;
          inputRedacted?: boolean;
          text?: string;
          truncated?: boolean;
          redacted?: boolean;
          live?: true;
        };
        visibility: "local" | "inherited" | "synthetic";
        [key: string]: unknown;
      }>;
      earlierConversation?: T3Tools["t3_thread_read"]["output"]["items"][number];
      nextPosition: number | null;
      recentRuns: Array<{
        queueHeld?: boolean;
        completedAt: string | null;
        model: string;
        ordinal: number;
        providerInstanceId: string;
        requestedAt: string;
        runId: string;
        startedAt: string | null;
        status:
          | "preparing"
          | "queued"
          | "starting"
          | "running"
          | "waiting"
          | "completed"
          | "interrupted"
          | "failed"
          | "cancelled"
          | "rolled_back";
        [key: string]: unknown;
      }>;
      thread: {
        activeRunId: string | null;
        archived: boolean;
        branch: string | null;
        createdAt: string;
        createdBy: "user" | "agent" | "system";
        creationSource: "web" | "mobile" | "mcp" | "provider" | "server";
        interactionMode: "default" | "plan";
        itemCount: number;
        latestRunId: string | null;
        linkedPullRequest: {
          number: number;
          projectId: string;
          repository: string;
          url: string;
          [key: string]: unknown;
        } | null;
        model: string;
        parentThreadId: string | null;
        pendingRequestCount: number;
        projectId: string;
        providerInstanceId: string;
        pullRequests?: Array<{
          host: string;
          number: number;
          repository: string;
          source: "manual" | "created" | "agent" | "stack" | "stack-dismissed";
          state: "open" | "closed" | "merged" | null;
          url: string;
          [key: string]: unknown;
        }> | null;
        relationshipToParent: "fork" | "subagent" | null;
        runCount: number;
        runtimeMode: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
        settled: boolean;
        settledAt: string | null;
        snoozed: boolean;
        snoozedUntil: string | null;
        status:
          | "idle"
          | "preparing"
          | "queued"
          | "starting"
          | "running"
          | "waiting"
          | "completed"
          | "interrupted"
          | "failed"
          | "cancelled"
          | "rolled_back";
        threadId: string;
        title: string;
        titleRegeneration: { requestId: string; startedAt: string; [key: string]: unknown } | null;
        updatedAt: string;
        worktreePath: string | null;
        [key: string]: unknown;
      };
      [key: string]: unknown;
    };
  };
  t3_thread_send: {
    input: {
      resumeRunId?: string;
      clientRequestId?: string | null;
      message: string;
      mode?: "auto" | "queue" | "steer" | "restart" | null;
      threadId: string;
      [key: string]: unknown;
    };
    output: {
      delivery: "started" | "queued" | "steered" | "restarted";
      messageId: string;
      runId: string;
      status:
        | "preparing"
        | "queued"
        | "starting"
        | "running"
        | "waiting"
        | "completed"
        | "interrupted"
        | "failed"
        | "cancelled"
        | "rolled_back";
      taskId?: string | null;
      threadId: string;
      [key: string]: unknown;
    };
  };
  t3_thread_send_attachments: {
    input: {
      attachments: Array<
        | {
            id: string;
            mimeType: string;
            name: string;
            sizeBytes: number;
            type: "image";
            [key: string]: unknown;
          }
        | {
            id: string;
            mimeType: string;
            name: string;
            sizeBytes: number;
            source?: { _tag: "pasted-text"; [key: string]: unknown } | null;
            type: "file";
            [key: string]: unknown;
          }
      >;
      message?: string | null;
      threadId?: string | null;
      [key: string]: unknown;
    };
    output: {
      messageId: string;
      runId: string;
      status:
        | "preparing"
        | "queued"
        | "starting"
        | "running"
        | "waiting"
        | "completed"
        | "interrupted"
        | "failed"
        | "cancelled"
        | "rolled_back";
      threadId: string;
      [key: string]: unknown;
    };
  };
  t3_thread_wait: {
    input: {
      runId?: string | null;
      threadId: string;
      timeoutMs?: number | null;
      [key: string]: unknown;
    };
    output: {
      runId: string | null;
      status:
        | "idle"
        | "preparing"
        | "queued"
        | "starting"
        | "running"
        | "waiting"
        | "completed"
        | "interrupted"
        | "failed"
        | "cancelled"
        | "rolled_back";
      threadId: string;
      timedOut: boolean;
      [key: string]: unknown;
    };
  };
}
export type T3ToolName = keyof T3Tools;
export type T3ToolInput<K extends T3ToolName> = T3Tools[K]["input"];
export type T3ToolOutput<K extends T3ToolName> = T3Tools[K]["output"];
