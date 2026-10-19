const versionPattern = /\bv?\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z.-]+)?\b/;
export function versionedTitle(title, targetVersion) {
  if (!title || !targetVersion || versionPattern.test(title ?? '')) return title;
  return `${targetVersion} · ${title}`;
}
export function taskTarget(store, workId, projectId) {
  const rootId = store.get(`work-goal:${workId}`) ?? workId;
  const target = store.get(`task-target:${workId}`) ?? store.get(`task-target:${rootId}`);
  return target?.projectId === projectId ? target : null;
}
const hasVersion = (source, version) => (source.request?.match(new RegExp(versionPattern.source, 'g')) ?? []).includes(version);
export function recordTaskTarget(store, workId, projectId, version, sources) {
  if (!version) return taskTarget(store, workId, projectId);
  if (typeof version !== 'string' || version.match(versionPattern)?.[0] !== version || version.length > 80
    || !sources.some(source => hasVersion(source, version) && !store.get(`stop:${source.id}`))) throw new Error('A release target needs the exact known version from accepted task feedback. Never invent a version.');
  const previous = store.get(`task-target:${workId}`);
  if (previous && previous.projectId !== projectId) throw new Error('This release target belongs to another project.');
  const source = sources.find(source => hasVersion(source, version) && !store.get(`stop:${source.id}`));
  const target = { projectId, version, sourceWorkId: source.id };
  store.set(`task-target:${workId}`, target);
  return target;
}
