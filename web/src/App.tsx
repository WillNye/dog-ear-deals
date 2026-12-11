import { HashRouter, Route, Routes } from "react-router-dom";
import LabPage from "./lab/LabPage";

function Home() {
  return (
    <main>
      <h1>Dog-Ear Deals</h1>
      <p>Coming soon</p>
    </main>
  );
}

export default function App() {
  return (
    <HashRouter>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/lab" element={<LabPage />} />
      </Routes>
    </HashRouter>
  );
}
