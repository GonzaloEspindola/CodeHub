import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface UpdateInfo {
  version: string;
  /** Notas de la versión (el texto del release). */
  notes: string | null;
}

/** La versión nueva, si hay, y cómo instalarla. `progress` va de 0 a 1 mientras descarga (null si no se sabe el total). */
export function useUpdate() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<UpdateInfo | null>("pending_update").then(setInfo, () => {});
    const found = listen<UpdateInfo>("codehub-update", (e) => setInfo(e.payload));
    const step = listen<{ downloaded: number; total: number | null }>("codehub-update-progress", (e) =>
      setProgress(e.payload.total ? e.payload.downloaded / e.payload.total : null),
    );
    return () => {
      found.then((off) => off());
      step.then((off) => off());
    };
  }, []);

  /** Descarga e instala; CodeHub se cierra y el instalador lo vuelve a abrir. */
  const install = async () => {
    setError(null);
    setInstalling(true);
    try {
      await invoke("install_update");
    } catch (e) {
      setError(String(e));
      setInstalling(false);
    }
  };

  return { info, installing, progress, error, install };
}
