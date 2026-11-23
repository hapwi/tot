/** A local desktop instance and the service environment to which it is bound. */
export const previewHostIdentity = (
  host: { instanceId: string; environmentId: string } | null | undefined,
) => (host ? `${host.instanceId}:${host.environmentId}` : null);
