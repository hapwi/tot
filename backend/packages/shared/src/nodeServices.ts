import * as Platform from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import * as Crypto from "./crypto.ts";

// Effect 4.1 no longer includes cryptography in NodeServices.
export type NodeServices = Platform.NodeServices | Crypto.Crypto;
export const layer = Layer.merge(Platform.layer, Crypto.layer);
