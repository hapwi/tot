import type { Photo } from "../api.ts";
type Storage = Pick<globalThis.Storage,"getItem"|"setItem">;
export type NativeDraftPhoto = Photo & { nativeAttachmentId?: string; environmentId?: string; needsReattach?: boolean };

/** Copy the exact conversation's old draft once; retain its original record for recovery. */
export function importFramedDraft(storage:Storage,environmentId:string,threadId:string) {
  const marker=`tot:chat-draft-import:${environmentId}:${threadId}`;
  if(storage.getItem(marker))return;
  let source:unknown;
  try{source=JSON.parse(storage.getItem("t3code:composer-drafts:v1")??"null");}catch{return;}
  if(!source||typeof source!=="object")return;
  const drafts=(source as {state?:{draftsByThreadKey?:Record<string,unknown>}}).state?.draftsByThreadKey;
  const draft=drafts?.[`${environmentId}:${threadId}`] as {prompt?:unknown;attachments?:unknown;files?:unknown}|undefined;
  if(!draft)return;
  const photos:NativeDraftPhoto[]=[];
  const arrays=[...(Array.isArray(draft.attachments)?draft.attachments:[]),...(Array.isArray(draft.files)?draft.files:[])];
  for(const value of arrays){
    if(!value||typeof value!=="object")continue;
    const item=value as Record<string,unknown>;
    if(typeof item.id!=="string"||typeof item.name!=="string"||typeof item.mimeType!=="string"||typeof item.sizeBytes!=="number")continue;
    const image=typeof item.dataUrl==="string"&&/^data:image\/(?:png|jpeg|webp|gif);base64,/.test(item.dataUrl);
    const uploaded=typeof item.attachmentId==="string"&&item.environmentId===environmentId;
    photos.push({id:item.id,name:item.name,mimeType:item.mimeType,sizeBytes:item.sizeBytes,type:image?"image":"file",url:image?String(item.dataUrl):"",...(uploaded?{nativeAttachmentId:String(item.attachmentId),environmentId}:{}),...(!image&&!uploaded?{needsReattach:true}:{})});
  }
  const existing=storage.getItem("tot:draft");
  if(!existing&&typeof draft.prompt==="string")storage.setItem("tot:draft",draft.prompt);
  if(!storage.getItem("tot:draftPhotos")&&photos.length)storage.setItem("tot:draftPhotos",JSON.stringify(photos));
  storage.setItem(marker,"1");
}
