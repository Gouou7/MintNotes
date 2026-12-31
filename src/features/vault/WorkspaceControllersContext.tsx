import { createContext, useContext, type ReactNode } from "react";
import type { WorkspaceControllers } from "./useWorkspaceControllers";

const WorkspaceControllersContext = createContext<WorkspaceControllers | null>(null);

export function WorkspaceControllersProvider({
  value,
  children
}: {
  value: WorkspaceControllers;
  children: ReactNode;
}) {
  return (
    <WorkspaceControllersContext.Provider value={value}>
      {children}
    </WorkspaceControllersContext.Provider>
  );
}

export function useWorkspaceControllersContext(): WorkspaceControllers {
  const value = useContext(WorkspaceControllersContext);
  if (!value) throw new Error("WorkspaceControllersProvider is required");
  return value;
}
