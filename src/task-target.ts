import type { Store } from "./store.ts";


const versionPattern = /\bv?\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z.-]+)?\b/;
export function versionedTitle(title: string        , targetVersion: string|null|undefined                       ) {
  if (!title || !targetVersion || versionPattern.test(title ?? '')) return title;
  return `${targetVersion} · ${title}`;
}
export function taskTarget(store: Store       , workId, projectId) {
  const rootId = store.get(`work-goal:${workId}`) ?? workId;
  const target = store.get(`task-target:${workId}:${projectId}`) ?? store.get(`task-target:${rootId}:${projectId}`) ?? store.get(`task-target:${workId}`) ?? store.get(`task-target:${rootId}`);
  return target?.projectId === projectId ? target : null;
}
const hasVersion = (source: { request: string; }                      , version: string        ) => (source.request?.match(new RegExp(versionPattern.source, 'g')) ?? []).includes(version);
export function recordTaskTarget(store: Store, workId, projectId, version: string|undefined                  , sources) {
  if (!version) return taskTarget(store, workId, projectId);
  if (typeof version !== 'string' || version.match(versionPattern)?.[0] !== version || version.length > 80
    || !sources.some((source) => hasVersion(source, version) && !store.get(`stop:${source.id}`))) throw new Error('A release target needs the exact known version from accepted task feedback. Never invent a version.');
  const previous = store.get(`task-target:${workId}:${projectId}`);
  if (previous && previous.projectId !== projectId) throw new Error('This release target belongs to another project.');
  const source = sources.find((source) => hasVersion(source, version) && !store.get(`stop:${source.id}`));
  const target = { projectId, version, sourceWorkId: source.id };
  if (!store.get(`task-target:${workId}`) || store.get(`task-target:${workId}`).projectId === projectId) store.set(`task-target:${workId}`, target);
  store.set(`task-target:${workId}:${projectId}`, target);
  return target;
}

export function selectShipmentTarget(store: Store       , workId: string        , projectId: string        , version: string|undefined                  , source, policyEvidence: string        ) {
  const items = store.get('ordered-work')?.items ?? [];
  if (!items.some((item) => item.workId === workId && item.gate === 'continue' && item.completion === 'shipment') || store.get(`stop:${workId}`)
    || !store.get('discovery')?.projects.some((project) => project.id === projectId) || !source?.request?.trim()
    || typeof policyEvidence !== 'string' || !policyEvidence.trim() || policyEvidence.length > 2000
    || typeof version !== 'string' || version.match(versionPattern)?.[0] !== version || version.length > 80) throw new Error('Policy selection needs an already-authorized shipment task, exact project/version and inspected release-policy evidence.');
  const target = { projectId, version, sourceWorkId: source.id, selection: 'release-policy', policyEvidence };
  store.set(`task-target:${workId}:${projectId}`, target);
  return target;
}
