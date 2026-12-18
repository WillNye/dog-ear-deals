import { HashRouter } from "react-router-dom";
import { EngineProvider } from "./ui/engine/provider";
import { AppRoutes } from "./ui/routes";

export default function App() {
  return (
    <HashRouter>
      <EngineProvider>
        <AppRoutes />
      </EngineProvider>
    </HashRouter>
  );
}
