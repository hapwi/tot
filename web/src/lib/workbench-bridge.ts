/** Tot's isolated desktop shell contract. Browser guests never receive this bridge. */
export type PreviewTab = { id: string; projectId: string | null; url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; error: string | null }
export type DesktopSnapshot = { platform: string; nativePreview: true; automation: 'manual'; tabs: PreviewTab[]; activeTabId: string | null }
export type PreviewCommand = { type: 'activate' | 'back' | 'forward' | 'reload' | 'close'; tabId: string } | { type: 'navigate'; tabId: string; url: string }
export type PreviewBounds = { tabId: string; visible: boolean; bounds: { x: number; y: number; width: number; height: number } }
export type DesktopBridge = {
  getState(): Promise<DesktopSnapshot>
  createPreview(input: { url: string; projectId?: string | null }): Promise<DesktopSnapshot>
  command(input: PreviewCommand): Promise<DesktopSnapshot>
  setPreviewBounds(input: PreviewBounds): Promise<void>
  subscribe(listener: (state: DesktopSnapshot) => void): () => void
  capturePreview(input: { tabId: string }): Promise<{ dataUrl: string; url: string; title: string }>
  openExternal(input: { url: string }): Promise<void>
}
declare global { interface Window { totDesktop?: DesktopBridge } }
export const desktopBridge = () => window.totDesktop ?? null
export type ProjectEntry = { name: string; path: string; kind: 'directory' | 'file' }
export type ProjectFiles = { projectId: string; path: string; entries: ProjectEntry[]; truncated: boolean }
export type ProjectFile = { projectId: string; path: string; kind: 'text' | 'image' | 'unsupported'; text?: string; mimeType?: string; url?: string; sizeBytes: number; truncated: boolean }
export type ProjectChanges = { projectId: string; branch: string; files: { path: string; status: string; previousPath?: string }[]; diff?: string; truncated: boolean }
export type WorkbenchCapabilities = { files: 'local-read-only'; changes: 'local-read-only'; terminal: 'unavailable'; preview: 'desktop-only'; previewAutomation: 'not-exposed-by-external-t3'; limits: string }
