import { lazy, Suspense, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import AppShell from "./components/AppShell";
import { Spinner } from "./components/ui";
import { AuthProvider, useAuth } from "./lib/auth";
import { PrefsProvider } from "./lib/prefs";

const Landing = lazy(() => import("./pages/Landing"));
const Login = lazy(() => import("./pages/Auth").then((m) => ({ default: m.Login })));
const Register = lazy(() => import("./pages/Auth").then((m) => ({ default: m.Register })));
const Dashboard = lazy(() => import("./pages/Dashboard"));
const CaseList = lazy(() => import("./pages/Cases").then((m) => ({ default: m.CaseList })));
const CaseDetail = lazy(() => import("./pages/Cases").then((m) => ({ default: m.CaseDetail })));
const DocumentList = lazy(() => import("./pages/Documents").then((m) => ({ default: m.DocumentList })));
const DocumentDetail = lazy(() => import("./pages/Documents").then((m) => ({ default: m.DocumentDetail })));
const Workspace = lazy(() => import("./pages/Workspace"));
const Research = lazy(() => import("./pages/Research"));
const Drafting = lazy(() => import("./pages/Drafting"));
const Admin = lazy(() => import("./pages/Admin"));
const Profile = lazy(() => import("./pages/Profile"));
const ModelStatus = lazy(() => import("./pages/ModelStatus"));
const CaseTimeline = lazy(() => import("./pages/CaseTimeline"));
const DocumentComparison = lazy(() => import("./pages/DocumentComparison"));
const CitationVerification = lazy(() => import("./pages/CitationVerification"));
const EvidenceManagement = lazy(() => import("./pages/EvidenceManagement"));

const Loading = () => <div className="grid min-h-[50vh] place-items-center"><Spinner className="h-6 w-6" /></div>;

function Protected({ children, role }: { children: ReactNode; role?: string }) {
  const { user, ready } = useAuth();
  const loc = useLocation();
  if (!ready) return <Loading />;
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if (role && user.role !== role) return <Navigate to="/app" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <PrefsProvider>
      <AuthProvider>
        <BrowserRouter>
          <Suspense fallback={<Loading />}>
            <Routes>
              <Route path="/" element={<Landing />} />
              <Route path="/login" element={<Login />} />
              <Route path="/register" element={<Register />} />
              <Route path="/app" element={<Protected><AppShell /></Protected>}>
                <Route index element={<Dashboard />} />
                <Route path="cases" element={<CaseList />} />
                <Route path="cases/:id" element={<CaseDetail />} />
                <Route path="documents" element={<DocumentList />} />
                <Route path="documents/:id" element={<DocumentDetail />} />
                <Route path="workspace" element={<Workspace />} />
                <Route path="workspace/:id" element={<Workspace />} />
                <Route path="research" element={<Research />} />
                <Route path="research/:tab" element={<Research />} />
                <Route path="drafting" element={<Drafting />} />
                <Route path="case-timeline" element={<CaseTimeline />} />
                <Route path="document-comparison" element={<DocumentComparison />} />
                <Route path="citation-verification" element={<CitationVerification />} />
                <Route path="evidence-management" element={<EvidenceManagement />} />
                <Route path="profile" element={<Profile />} />
                <Route path="status" element={<Protected role="admin"><ModelStatus /></Protected>} />
                <Route path="admin" element={<Protected role="admin"><Admin /></Protected>} />
              </Route>
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </BrowserRouter>
      </AuthProvider>
    </PrefsProvider>
  );
}
