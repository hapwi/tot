// The host passes one injectable service through provider and worker boundaries.
// Effect 4.1 supplies secure randomness and digests in separate layers.
import * as Context from "effect/Context";
import { Digest, SecureRandom } from "effect/crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const hashes = { "SHA-1": Digest.sha1, "SHA-256": Digest.sha256 };

export interface Crypto {
  readonly randomBytes: (size: number) => Effect.Effect<Uint8Array>;
  readonly randomUUIDv4: () => Effect.Effect<string>;
  readonly digest: (algorithm: keyof typeof hashes, data: Uint8Array) => Effect.Effect<Uint8Array>;
}

export const Crypto = Context.Service<Crypto>("@t3tools/shared/Crypto");

function service(random: SecureRandom.SecureRandom["Service"], digest: Crypto["digest"]): Crypto {
  return { randomBytes: random.randomBytes, randomUUIDv4: random.uuidV4, digest };
}

export const make = (options: {
  readonly randomBytes: (size: number) => Uint8Array;
  readonly digest: Crypto["digest"];
}): Crypto => service(SecureRandom.make(options.randomBytes), options.digest);

export const layer = Layer.effect(
  Crypto,
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const digest = yield* Digest.Digest;
    return service(random, (algorithm, bytes) => digest.digest(hashes[algorithm], bytes));
  }),
).pipe(Layer.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]));
