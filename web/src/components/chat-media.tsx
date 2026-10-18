import { useEffect, useRef, useState } from 'react'
import { Maximize2Icon } from 'lucide-react'

import type { VisualArtifact } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { usePreferences } from '@/components/preferences'
import { artifactHeight } from '@/lib/artifact-height'
import { useResourceUrl } from '@/hooks/use-resource-url'

export function ImageView({ url: source, alt, className, imageClassName, onError }: { url: string; alt: string; className?: string; imageClassName?: string; onError?: () => void }) {
  const url = useResourceUrl(source)
  const [actualSize, setActualSize] = useState(false)
  return <Dialog onOpenChange={open => { if (!open) setActualSize(false) }}><DialogTrigger asChild><button type="button" aria-label={`Expand ${alt || 'image'}`} className={className ?? 'block max-w-full cursor-zoom-in rounded-lg focus-visible:ring-2 focus-visible:ring-ring'}><img src={url} alt={alt} loading="lazy" referrerPolicy="no-referrer" onError={onError} className={imageClassName ?? 'max-h-64 max-w-full rounded-lg object-contain'} /></button></DialogTrigger><DialogContent className="max-h-[94dvh] max-w-[96vw] overflow-auto sm:max-w-[min(96vw,80rem)]"><DialogHeader><DialogTitle className="pr-5 break-words">{alt || 'Image'}</DialogTitle></DialogHeader><div className="max-h-[72dvh] min-w-0 overflow-auto overscroll-contain" tabIndex={actualSize ? 0 : undefined} aria-label={actualSize ? 'Actual-size image, scroll to inspect' : undefined}><img src={url} alt={alt} referrerPolicy="no-referrer" className={actualSize ? 'h-auto w-auto max-w-none' : 'max-h-[72dvh] w-full object-contain'} /></div><div className="flex flex-wrap items-center gap-3"><Button type="button" variant="secondary" size="sm" aria-pressed={actualSize} onClick={() => setActualSize(value => !value)}>{actualSize ? 'Fit image' : 'Actual size'}</Button><a href={url} target="_blank" rel="noreferrer" className="text-sm underline">Open original</a></div></DialogContent></Dialog>
}

export function ChatMedia({ source, alt, messageId }: { source: string; alt: string; messageId?: string }) {
  const [failed, setFailed] = useState(false)
  const remote = /^https?:\/\//i.test(source)
  const local = source.startsWith('/') || source.startsWith('file:///')
  const resource = remote ? source : local && messageId ? `/api/media?${new URLSearchParams({ messageId, src: source })}` : undefined
  const url = useResourceUrl(resource)
  if (!resource || failed) return <span className="text-sm text-muted-foreground">{alt || 'Image'} · preview unavailable</span>
  if (/\.(mp4|webm)(?:[?#]|$)/i.test(source)) return <video src={url} controls preload="metadata" aria-label={alt} className="my-2 max-h-[32rem] max-w-full rounded-xl" onError={() => setFailed(true)} />
  return <ImageView url={resource} alt={alt} className="my-2 block max-w-full cursor-zoom-in overflow-hidden rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring" imageClassName="max-h-[32rem] max-w-full object-contain" onError={() => setFailed(true)} />
}

// T3's published html_render document is rendered in an opaque sandbox, never in the app DOM.
export function ArtifactFrame({ artifact }: { artifact: VisualArtifact }) {
  const resource = useResourceUrl(`/api/artifact?id=${artifact.id}`)
  const box = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const expandedFrame = useRef<HTMLIFrameElement>(null)
  const [width, setWidth] = useState(728)
  const [runtimeHeight, setRuntimeHeight] = useState<number>()
  const height = artifactHeight(artifact, width, runtimeHeight)
  const { prefs } = usePreferences()
  useEffect(() => {
    const node = box.current
    if (!node) return
    let lastWidth = node.clientWidth
    const observer = new ResizeObserver(() => {
      if (node.clientWidth === lastWidth) return
      lastWidth = node.clientWidth
      setWidth(lastWidth); setRuntimeHeight(undefined)
    })
    observer.observe(node); setWidth(lastWidth)
    return () => observer.disconnect()
  }, [])
  function sendTheme(target = frame.current) {
    const style = getComputedStyle(document.documentElement)
    const names = ['background', 'foreground', 'card', 'card-foreground', 'muted', 'muted-foreground', 'primary', 'primary-foreground', 'accent', 'accent-foreground', 'border', 'secondary', 'secondary-foreground', 'destructive', 'ring', 'radius', 'font-sans', 'font-mono', 'chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5']
    target?.contentWindow?.postMessage({ type: 'tot:theme', values: Object.fromEntries(names.map(name => [`--${name}`, style.getPropertyValue(`--${name}`).trim()])) }, '*')
  }
  useEffect(() => {
    const listener = (event: MessageEvent) => {
      const target = [frame.current, expandedFrame.current].find(target => target?.contentWindow === event.source)
      if (!target) return
      if (event.data?.type === 'tot:ready') sendTheme(target)
      if (target === frame.current && event.data?.type === 'tot:height' && Number.isFinite(event.data.height) && event.data.height > 0) setRuntimeHeight(event.data.height + 2)
    }
    window.addEventListener('message', listener)
    return () => window.removeEventListener('message', listener)
  }, [artifact.height])
  useEffect(() => { sendTheme(); sendTheme(expandedFrame.current) }, [prefs.theme, prefs.color])
  return <div ref={box} className="group/visual relative w-full" data-artifact-id={artifact.id}>
    <iframe ref={frame} title={artifact.title} src={resource} sandbox="allow-scripts" referrerPolicy="no-referrer" className="w-full border-0" style={{ height }} onLoad={() => sendTheme()} />
    <Dialog>
      <DialogTrigger asChild><Button variant="secondary" size="icon-sm" aria-label={`Expand ${artifact.title}`} className="absolute top-2 right-2 opacity-0 group-hover/visual:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"><Maximize2Icon /></Button></DialogTrigger>
      <DialogContent className="max-h-[94dvh] max-w-[96vw] overflow-auto sm:max-w-[min(96vw,80rem)]">
        <DialogHeader><DialogTitle>{artifact.title}</DialogTitle></DialogHeader>
        <iframe ref={expandedFrame} title={artifact.title} src={resource} sandbox="allow-scripts" referrerPolicy="no-referrer" className="h-[72dvh] w-full border-0" onLoad={() => sendTheme(expandedFrame.current)} />
      </DialogContent>
    </Dialog>
  </div>
}
