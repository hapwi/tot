import { useTheme } from '../hooks/useTheme';
import { useEffect, useSyncExternalStore } from 'react';
import { PullRequestCard } from '@tot/components/pull-request-card';
import { ReleaseCard, isShippedRelease } from '@tot/components/release-card';
import type { PullRequest, ReleaseEvent } from '@tot/lib/api';
import { MenuCheckboxItem } from '../components/ui/menu';
import { nativeColorTokens } from '@tot/lib/native-theme';
import { ComposerBanner } from '../components/chat/ComposerBanner';

type Cards = { messageId: string; pullRequests: PullRequest[]; releases: ReleaseEvent[] }[];
let cards: Cards = [];
let harness = { hapstack: true, pending: false, error: '', agentActivity: false };
const listeners = new Set<() => void>();
if (import.meta.env.VITE_TOT_CHAT === '1') window.addEventListener('message', event => {
  if (event.source !== window.parent || event.origin !== window.location.origin || event.data?.type !== 'tot-result-cards' || !Array.isArray(event.data.cards)) return;
  cards = event.data.cards;
  if (typeof event.data.hapstack === 'boolean') harness = { hapstack: event.data.hapstack, pending: event.data.hapstackPending === true, error: event.data.hapstackError ?? '', agentActivity: event.data.agentActivity === true };
  for (const listener of listeners) listener();
});
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function TotResultCards({ messageId }: { messageId: string }) {
  const results = useSyncExternalStore(subscribe, () => cards).find(card => card.messageId === messageId);
  if (!results) return null;
  return <div className="mt-3 flex min-w-0 flex-col gap-3">{results.pullRequests.map(pr => <PullRequestCard key={pr.id} pr={pr} />)}{results.releases.filter(isShippedRelease).map(release => <ReleaseCard key={release.id} release={release} />)}</div>;
}

export function TotHapstackControl() {
  const state = useSyncExternalStore(subscribe, () => harness);
  return <><MenuCheckboxItem checked={state.hapstack} disabled={state.pending} onCheckedChange={enabled => window.parent.postMessage({ type: 'tot-hapstack-change', enabled }, location.origin)}>Use Hapstack</MenuCheckboxItem>{state.error ? <p role="alert" className="max-w-64 px-2 py-1 text-xs text-destructive">{state.error}</p> : null}</>;
}

export function TotAgentDock() {
  const state = useSyncExternalStore(subscribe, () => harness);
  if (!state.agentActivity) return null;
  return <ComposerBanner.Attachment><ComposerBanner.Root><div data-tot-agent-slot /></ComposerBanner.Root></ComposerBanner.Attachment>;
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
      palette.textContent = `:root { ${declarations.join(' ')} }`;
    };
    const shortcut = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey) || target?.closest('input, textarea, select, [contenteditable], [role="textbox"]')) return;
      const key = event.key.toLowerCase();
      if (key !== 'b' && key !== 'j') return;
      event.preventDefault();
      window.parent.postMessage({ type: 'tot-shortcut', command: key === 'b' ? 'sidebar.toggle' : 'work-area.toggle' }, location.origin);
    };
    window.addEventListener('keydown', shortcut);
    window.addEventListener('message', receive);
    window.parent.postMessage({ type: 'tot-client-ready' }, location.origin);
    return () => { window.removeEventListener('message', receive); window.removeEventListener('keydown', shortcut); palette.remove(); };
  }, [setAppearanceMode]);
  return null;
}
