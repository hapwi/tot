# Persona conversation cards

Persona setup is one card, anchored to the first assistant update in its creation flow. Progress, clarification, review, confirmed save and an immediate refinement update that card's state and latest content. Independent creations retain separate cards. Original native messages remain in history; unrelated requests and persona invocations do not acquire setup framing.

States distinguish Creating/Updating, Needs your input, Ready to review, Draft ready, Saved and Could not save. A completed matching native save receipt proves Saved, including serialized tool input/output. When a provider hides the nested receipt, the current persona inventory can verify a uniquely named persona updated during that operation. Assistant prose alone and an older saved version cannot prove a new save. A confirmed native receipt triggers one catalog refresh per receipt so the new persona and artwork become available without opening Settings.

The presentation follows [Unslop by Damir Sokolovsky](https://github.com/heydamir/unslop), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): a neutral card, one clear state, readable content and a quiet identity byline for normal persona replies. Creation intent is a compact byline rather than another setup card.

Focused helper regressions cover decoded receipts, clarification/review, refinement, failed saves, unrelated turns, independent creations and inventory timestamps. The browser fixture verifies one card stays mounted through Creating, Review, Saved and Failed, latest content replaces progress, and the main draft and mobile width are preserved. These are presentation checks; they do not create a real persona or grant account permissions.
