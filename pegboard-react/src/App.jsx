import { Routes, Route, Navigate } from "react-router-dom";
import { PegboardProvider } from "./state/PegboardContext.jsx";
import DashboardLayout from "./layouts/DashboardLayout.jsx";
import Home from "./pages/dashboard/Home.jsx";
import PromptQueue from "./pages/dashboard/PromptQueue.jsx";
import Episodes from "./pages/dashboard/Episodes.jsx";
import Library from "./pages/dashboard/Library.jsx";
import Scripts from "./pages/dashboard/Scripts.jsx";
import Calendar from "./pages/dashboard/Calendar.jsx";
import PublishLog from "./pages/dashboard/PublishLog.jsx";
import Settings from "./pages/dashboard/Settings.jsx";
import Welcome from "./pages/welcome/Welcome.jsx";
import Reference from "./pages/reference/Reference.jsx";

export default function App() {
  return (
    <PegboardProvider>
      <Routes>
        <Route path="/welcome" element={<Welcome />} />
        <Route path="/reference" element={<Reference />} />
        <Route element={<DashboardLayout />}>
          <Route path="/" element={<Navigate to="/home" replace />} />
          <Route path="/home" element={<Home />} />
          <Route path="/queue" element={<PromptQueue />} />
          <Route path="/episodes" element={<Episodes />} />
          <Route path="/library" element={<Library />} />
          <Route path="/scripts" element={<Scripts />} />
          <Route path="/calendar" element={<Calendar />} />
          <Route path="/publish" element={<PublishLog />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/home" replace />} />
        </Route>
      </Routes>
    </PegboardProvider>
  );
}
