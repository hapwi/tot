import { isRecord } from "../../../../src/shared/json.ts";
import {
  appReferenceKey,
  parseAppReferences,
  type AppReference,
} from "../../../../src/shared/app-references.ts";
import { contextId } from "./draft-context.ts";

export type AppMentionRecord = {
  version: 1;
  contextId: string;
  kind: "tot-app";
  label: string;
  payload: AppReference;
};
export const APP_MENTION_KIND = "tot-app";
const appLink = /\[@[^\]\n]*\]\(t3-context:\/\/v1\/tot-app\/([A-Za-z0-9_-]{1,128})\)/g;

export function appMentionRecord(reference: AppReference): AppMentionRecord {
  const app = parseAppReferences([reference])[0]!;
  return {
    version: 1,
    contextId: contextId(APP_MENTION_KIND, appReferenceKey(app)),
    kind: APP_MENTION_KIND,
    label: app.name,
    payload: app,
  };
}

export function asAppMentionRecord(value: unknown): AppMentionRecord | null {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    value.kind !== APP_MENTION_KIND ||
    typeof value.contextId !== "string" ||
    typeof value.label !== "string"
  )
    return null;
  try {
    const expected = appMentionRecord(parseAppReferences([value.payload])[0]!);
    return expected.contextId === value.contextId ? expected : null;
  } catch {
    return null;
  }
}

export function appMentionRecords(records: readonly unknown[]): AppMentionRecord[] {
  const seen = new Set<string>();
  return records
    .map(asAppMentionRecord)
    .filter((record): record is AppMentionRecord => {
      if (!record || seen.has(record.contextId)) return false;
      seen.add(record.contextId);
      return true;
    })
    .slice(0, 12);
}

/** Standard native context links keep the exact selected integration available to the provider. */
export function withAppMentionLinks(text: string, records: readonly unknown[]) {
  const mentions = appMentionRecords(records);
  if (!mentions.length) return text;
  const links = mentions
    .map(
      (record) =>
        `[@${record.label.replace(/[[\]\\\r\n]/g, " ")}](t3-context://v1/tot-app/${record.contextId})`,
    )
    .join(" ");
  return `${stripAppMentionLinks(text).trimEnd()}\n\n${links}`.trimStart();
}

export const stripAppMentionLinks = (text: string) => text.replace(appLink, "").trimEnd();

export function messageAppMentions(text: string, context: unknown): AppMentionRecord[] {
  if (!isRecord(context) || context.version !== 1 || !Array.isArray(context.records)) return [];
  const referenced = new Set([...text.matchAll(appLink)].map((match) => match[1]));
  return appMentionRecords(context.records).filter((record) => referenced.has(record.contextId));
}
