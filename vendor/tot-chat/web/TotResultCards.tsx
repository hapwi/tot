import { useTheme } from '../hooks/useTheme';
import { useEffect, useSyncExternalStore } from 'react';
import { PullRequestCard } from '@tot/components/pull-request-card';
import { ReleaseCard, isShippedRelease } from '@tot/components/release-card';
import type { PullRequest, ReleaseEvent } from '@tot/lib/api';
import { nativeColorTokens } from '@tot/lib/native-theme';

type Cards = { messageId: string; pullRequests: PullRequest[]; releases: ReleaseEvent[] }[];
let cards: Cards = [];
const listeners = new Set<() => void>();
if (import.meta.env.VITE_TOT_CHAT === '1') window.addEventListener('message', event => {
  if (event.source !== window.parent || event.origin !== window.location.origin || event.data?.type !== 'tot-result-cards' || !Array.isArray(event.data.cards)) return;
  cards = event.data.cards;
  for (const listener of listeners) listener();
});
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function TotResultCards({ messageId }: { messageId: string }) {
  const results = useSyncExternalStore(subscribe, () => cards).find(card => card.messageId === messageId);
  if (!results) return null;
  return <div className="mt-3 flex min-w-0 flex-col gap-3">{results.pullRequests.map(pr => <PullRequestCard key={pr.id} pr={pr} />)}{results.releases.filter(isShippedRelease).map(release => <ReleaseCard key={release.id} release={release} />)}</div>;
}

export function TotClientBridge() {
  const { setAppearanceMode } = useTheme();
  useEffect(() => {
    const palette = document.createElement('style');
    document.head.append(palette);
    const receive = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== window.location.origin || event.data?.type !== 'tot-result-cards') return;
      if (['system', 'light', 'dark'].includes(event.data.theme)) setAppearanceMode(event.data.theme);
      const declarations = nativeColorTokens.flatMap(token => {
        const value = event.data.palette?.[token];
        return typeof value === 'string' && !/[;{}<>]/.test(value) && CSS.supports('color', value) ? [`--${token}: ${value} !important;`] : [];
      });
      // Tot's centered companion owns the small-screen title space.
      palette.textContent = `:root { ${declarations.join(' ')} } @media (max-width: 639px) { [aria-label="Thread breadcrumb"] { visibility: hidden; } }`;
    };
    window.addEventListener('message', receive);
    window.parent.postMessage({ type: 'tot-client-ready' }, location.origin);
    return () => { window.removeEventListener('message', receive); palette.remove(); };
  }, [setAppearanceMode]);
  return null;
}
