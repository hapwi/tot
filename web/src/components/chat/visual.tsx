import { useEffect, useRef, useState } from "react";
import { Maximize2Icon } from "lucide-react";
import { useChatAsset } from "./assets";
import { useDirectChat } from "./chat-context";
import { publishedHtmlReference, htmlRenderFrameHeight, type HtmlRenderReference } from "@/lib/chat/visual";
import { nativeColorTokens } from "@/lib/native-theme";
import { usePreferences } from "@/components/preferences";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { TurnItem } from "@/lib/chat/projection";

function Document({reference,expanded=false}:{reference:HtmlRenderReference;expanded?:boolean}) {
  const {url,error}=useChatAsset({_tag:"attachment",attachmentId:reference.attachmentId,fileName:`${reference.title.replace(/[\\/:*?"<>|]/g," ")}.html`,mimeType:"text/html",disposition:"inline"});
  const box=useRef<HTMLDivElement>(null);const frame=useRef<HTMLIFrameElement>(null);
  const [width,setWidth]=useState(728);
  const {prefs}=usePreferences();
  const theme=()=>{
    const styles=getComputedStyle(document.documentElement);
    return {appearance:document.documentElement.classList.contains("dark")?"dark":"light",variables:Object.fromEntries(nativeColorTokens.map((token)=>[token,styles.getPropertyValue(token).trim()]))};
  };
  const postTheme=()=>{const value=theme();frame.current?.contentWindow?.postMessage({jsonrpc:"2.0",method:"ui/notifications/host-context-changed",params:{theme:value.appearance,styles:{variables:value.variables}}},"*");};
  useEffect(()=>{if(!box.current)return;const resize=new ResizeObserver(([entry])=>setWidth(entry.contentRect.width));resize.observe(box.current);return()=>resize.disconnect();},[]);
  useEffect(()=>{postTheme();},[prefs.theme,prefs.color]);
  return <div ref={box} className="w-full">{url?<iframe ref={frame} src={`${url}#t3-theme=${encodeURIComponent(JSON.stringify(theme()))}`} title={reference.title} sandbox="allow-scripts allow-forms" className="w-full border-0" style={{height:expanded?"76dvh":htmlRenderFrameHeight(reference,width)}} onLoad={postTheme}/>:<p role="status" className="p-4 text-sm text-muted-foreground">{error??"Loading visual…"}</p>}</div>;
}

export function PublishedVisual({item,sourceThreadId}:{item:TurnItem;sourceThreadId:string}) {
  const session=useDirectChat()!;
  const [reference,setReference]=useState(()=>publishedHtmlReference(item.type==="dynamic_tool"?item.output:null));
  const [error,setError]=useState<string|null>(null);
  useEffect(()=>{
    if(reference)return;
    let active=true;
    void session.thread.rpc.request("orchestration.getTurnItem",{threadId:sourceThreadId,itemId:item.id}).then(({item:full})=>{
      if(!active)return;
      const result=publishedHtmlReference(full?.type==="dynamic_tool"?full.output:null);
      if(result)setReference(result);else setError("This visual is unavailable.");
    }).catch(()=>{if(active)setError("This visual could not load.");});
    return()=>{active=false;};
  },[session,item.id,sourceThreadId,reference]);
  if(!reference)return <p role="status" className="py-3 text-sm text-muted-foreground">{error??"Loading visual…"}</p>;
  return <section className="relative my-3"><Document reference={reference}/><Dialog><DialogTrigger asChild><Button variant="outline" size="icon-sm" aria-label={`Expand ${reference.title}`} className="absolute top-2 right-2 bg-background"><Maximize2Icon/></Button></DialogTrigger><DialogContent className="max-w-[96vw] sm:max-w-[96vw]"><DialogTitle>{reference.title}</DialogTitle><Document reference={reference} expanded/></DialogContent></Dialog></section>;
}
