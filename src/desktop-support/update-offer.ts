export const changedUpdateOffer =
  "The offered Tot version changed. Check for updates again; the host was not changed.";

export class ChangedUpdateOffer extends Error {
  constructor() {
    super(changedUpdateOffer);
    this.name = "ChangedUpdateOffer";
  }
}
