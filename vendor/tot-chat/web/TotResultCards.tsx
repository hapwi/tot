import { useTheme } from '../hooks/useTheme';
import { useEffect, useSyncExternalStore } from 'react';
import { MenuCheckboxItem } from '../components/ui/menu';
import { nativeColorTokens } from '@tot/lib/native-theme';
import { ComposerBanner } from '../components/chat/ComposerBanner';
import { toastManager } from '../components/ui/toast';

let harness = { hapstack: true, pending: false, error: '', agentActivity: false };
const listeners = new Set<() => void>();
if (import.meta.env.VITE_TOT_CHAT === '1') window.addEventListener('message', event => {
  if (event.source !== window.parent || event.origin !== window.location.origin || event.data?.type !== 'tot-shell-state') return;
  if (typeof event.data.hapstack === 'boolean') harness = { hapstack: event.data.hapstack, pending: event.data.hapstackPending === true, error: event.data.hapstackError ?? '', agentActivity: event.data.agentActivity === true };
  for (const listener of listeners) listener();
});
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

// The shell reports an accepted message whose work-area link failed; one toast per message, updated in place.
if (import.meta.env.VITE_TOT_CHAT === '1') window.addEventListener('message', event => {
  const data = event.data;
  if (event.source !== window.parent || event.origin !== window.location.origin || data?.type !== 'tot-input-link' || typeof data.id !== 'string') return;
  const id = `tot-input-link:${data.id}`;
  if (data.state === 'linked') { toastManager.close(id); return; }
  const retry = data.state === 'retry', pending = data.pending === true;
  toastManager.add({
    id,
    type: 'warning',
    title: 'Message sent',
    description: retry ? 'Its work-area link didn’t connect.' : 'Its assignment is linked to an earlier Tot window.',
    timeout: 0,
    actionProps: {
      children: retry ? (pending ? 'Retrying…' : 'Retry link') : 'Open assignment',
      disabled: pending,
      onClick: () => window.parent.postMessage({ type: 'tot-input-link-action', id: data.id }, location.origin),
    },
    data: { hideCopyButton: true, ...(retry && typeof data.detail === 'string' ? { expandableContent: data.detail } : {}) },
  });
});
export function TotHapstackControl() {
  const state = useSyncExternalStore(subscribe, () => harness);
  return <><MenuCheckboxItem checked={state.hapstack} disabled={state.pending} onCheckedChange={enabled => window.parent.postMessage({ type: 'tot-hapstack-change', enabled }, location.origin)}>Use Hapstack</MenuCheckboxItem>{state.error ? <p role="alert" className="max-w-64 px-2 py-1 text-xs text-destructive">{state.error}</p> : null}</>;
}

export function TotAgentDock() {
  const state = useSyncExternalStore(subscribe, () => harness);
  if (!state.agentActivity) return null;
  return <ComposerBanner.Attachment data-tot-agent-dock><ComposerBanner.Root><div data-tot-agent-slot /></ComposerBanner.Root></ComposerBanner.Attachment>;
}

export function TotClientBridge() {
  const { setAppearanceMode } = useTheme();
  useEffect(() => {
    const palette = document.createElement('style');
    document.head.append(palette);
    const receive = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== window.location.origin || event.data?.type !== 'tot-shell-state') return;
      document.documentElement.toggleAttribute('data-tot-keyboard', event.data.keyboard === true);
      if (typeof event.data.safeTop === 'string' && /^\d+(?:\.\d+)?px$/.test(event.data.safeTop)) document.documentElement.style.setProperty('--tot-shell-safe-top', event.data.safeTop);
      if (typeof event.data.safeBottom === 'string' && /^\d+(?:\.\d+)?px$/.test(event.data.safeBottom)) document.documentElement.style.setProperty('--tot-shell-safe-bottom', event.data.safeBottom);
      if (['system', 'light', 'dark'].includes(event.data.theme)) setAppearanceMode(event.data.theme);
      const declarations = nativeColorTokens.flatMap(token => {
        const value = event.data.palette?.[token];
        return typeof value === 'string' && !/[;{}<>]/.test(value) && CSS.supports('color', value) ? [`--${token}: ${value} !important;`] : [];
      });
      palette.textContent = `:root { ${declarations.join(' ')} }`;
    };
    const preventNewConversation = (event: KeyboardEvent) => {
      if (!event.isComposing && !event.altKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {
        event.preventDefault(); event.stopImmediatePropagation();
      }
    };
    window.addEventListener('keydown', preventNewConversation, true);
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
    return () => { window.removeEventListener('keydown', preventNewConversation, true); window.removeEventListener('message', receive); window.removeEventListener('keydown', shortcut); palette.remove(); };
  }, [setAppearanceMode]);
  return null;
}
