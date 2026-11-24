import type { SafeStorage, Session } from "electron";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { FiltersEngine, Request } from "@ghostery/adblocker";
import { readBrowserProfile, writeBrowserProfile } from "./browser-profile.ts";

function siteOrigin(raw: string) {
  if (!/^https?:\/\//i.test(raw)) return undefined;
  try {
    return new URL(raw).origin;
  } catch {
    return undefined;
  }
}

export class BrowserAdBlocker {
  #installed = false;
  #exceptions = new Set<string>();
  readonly #file: string;
  readonly #storage: Pick<SafeStorage, "encryptString" | "decryptString">;

  constructor(file: string, storage: Pick<SafeStorage, "encryptString" | "decryptString">) {
    this.#file = file;
    this.#storage = storage;
  }

  async install(browser: Session, lists: string) {
    if (this.#installed) return;
    const engine = FiltersEngine.parse(gunzipSync(await readFile(lists)).toString("utf8"), {
      loadCosmeticFilters: false,
      loadCSPFilters: false,
      enableHtmlFiltering: false,
    });
    const saved = readBrowserProfile<unknown>(this.#file, this.#storage);
    if (Array.isArray(saved))
      this.#exceptions = new Set(
        saved.filter((row) => typeof row === "string" && siteOrigin(row) === row),
      );
    browser.webRequest.onBeforeRequest(
      { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
      (details, done) => {
        let cancel = false;
        try {
          if (details.resourceType !== "mainFrame") {
            const source =
              details.initiatorOrigin || details.referrer || details.webContents?.getURL() || "";
            const top = siteOrigin(
              details.frame?.top?.url || details.webContents?.getURL() || source,
            );
            if (!top || !this.#exceptions.has(top)) {
              cancel = engine.match(
                Request.fromRawDetails({
                  sourceUrl: source,
                  url: details.url,
                  type: details.resourceType,
                }),
              ).match;
            }
          }
        } catch {
          /* A frame can disappear while its request is being evaluated. */
        }
        done({ cancel });
      },
    );
    this.#installed = true;
  }

  enabled(url: string) {
    const origin = siteOrigin(url);
    return this.#installed && origin ? !this.#exceptions.has(origin) : undefined;
  }

  toggle(url: string) {
    const origin = siteOrigin(url);
    if (!this.#installed || !origin) return;
    const next = new Set(this.#exceptions);
    if (!next.delete(origin)) next.add(origin);
    writeBrowserProfile(this.#file, this.#storage, [...next]);
    this.#exceptions = next;
  }
}
