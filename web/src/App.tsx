import { HashRouter, Route, Routes } from "react-router-dom";

function Home() {
  return (
    <main>
      <h1>Dog-Ear Deals</h1>
      <p>Coming soon</p>
    </main>
  );
}

function Lab() {
  return (
    <main>
      <h1>Lab</h1>
      <p>Placeholder until Task 13.</p>
    </main>
  );
}

export default function App() {
  return (
    <HashRouter>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/lab" element={<Lab />} />
      </Routes>
    </HashRouter>
  );
}
