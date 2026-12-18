import { createContext, useContext, type ReactNode } from "react";
import type { ConnectionView, ExportView, Settings } from "../../../engine/api";
import { useEngineQuery, type Query } from "./useEngineData";

/** Queries several Settings pages share, loaded once by the Settings layout. */
export interface SettingsData {
  settings: Query<Settings>;
  connections: Query<ConnectionView[]>;
  exports: Query<ExportView[]>;
}

const Ctx = createContext<SettingsData | null>(null);

export function SettingsDataProvider({ children }: { children: ReactNode }) {
  const settings = useEngineQuery((e) => e.getSettings(), ["settings"]);
  const connections = useEngineQuery((e) => e.listConnections(), ["connections", "settings"]);
  const exports = useEngineQuery((e) => e.listExports(), ["exports"]);
  return <Ctx.Provider value={{ settings, connections, exports }}>{children}</Ctx.Provider>;
}

export function useSettingsData(): SettingsData {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSettingsData must be used inside <SettingsDataProvider>");
  return v;
}
