import { createContext, useContext } from "react";
import type { ApiClient } from "../../api";
import type { CryptoClient } from "../../crypto/client";
import type { DiagnosticLog } from "../diagnostics/log";

export interface WorkspaceServices {
  transport: ApiClient;
  generation?: string;
  cryptoClient: CryptoClient;
  diagnostics?: DiagnosticLog;
}

export const WorkspaceServicesContext = createContext<WorkspaceServices | null>(null);

export function useWorkspaceServices(): WorkspaceServices {
  const services = useContext(WorkspaceServicesContext);
  if (!services) throw new Error("Workspace services are unavailable");
  return services;
}
