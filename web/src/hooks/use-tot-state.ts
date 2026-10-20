import { useEffect, useState } from "react";

import { TotStore } from "@/state/tot-store";

/** Creates the client store for this machine and keeps its refresh loop and event stream running. */
export function useCreateTotStore() {
  const [store] = useState(() => new TotStore());
  useEffect(() => {
    store.start();
    return () => store.stop();
  }, [store]);
  return store;
}
