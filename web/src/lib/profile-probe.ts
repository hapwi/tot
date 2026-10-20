type ProfileCollector = { render(component: string, entity: string): void };
export function probe(component: string, entity: string) {
  (globalThis as { __TOT_PROFILE__?: ProfileCollector }).__TOT_PROFILE__?.render(component, entity);
}
