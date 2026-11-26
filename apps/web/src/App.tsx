import { lazy, Suspense, type ReactNode } from "react";
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom";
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
const JudgeAssignments = lazy(() => import("./pages/JudgeAssignments"));
const AccessRequests = lazy(() => import("./pages/AccessRequests"));
const JudgeDashboard = lazy(() => import("./pages/judge/JudgeDashboard"));
const AssignedCases = lazy(() => import("./pages/judge/AssignedCases"));
const CaseIntelligence = lazy(() => import("./pages/judge/CaseIntelligence"));
const DocumentReview = lazy(() => import("./pages/judge/DocumentReview"));
const JudgeEvidenceReview = lazy(() => import("./pages/judge/Wrappers").then((m) => ({ default: m.JudgeEvidenceReview })));
const JudgeCitationVerification = lazy(() => import("./pages/judge/Wrappers").then((m) => ({ default: m.JudgeCitationVerification })));
const JudgeLegalResearch = lazy(() => import("./pages/judge/JudgeLegalResearch"));
const ArgumentAnalysis = lazy(() => import("./pages/judge/ArgumentAnalysis"));
const JudgeHearings = lazy(() => import("./pages/judge/JudgeHearings"));
const JudicialDrafting = lazy(() => import("./pages/judge/JudicialDrafting"));
const KnowledgeGraph = lazy(() => import("./pages/judge/KnowledgeGraph"));
const ResearchNotes = lazy(() => import("./pages/judge/ResearchNotes"));

const Loading = () => <div className="grid min-h-[50vh] place-items-center"><Spinner className="h-6 w-6" /></div>;

/** Judges land on their own workspace; everyone else on the advocate dashboard. */
function RoleHome() {
  const { user } = useAuth();
  return user?.role === "judge" ? <Navigate to="/app/judge/dashboard" replace /> : <Dashboard />;
}

function Protected({ children, role }: { children: ReactNode; role?: string | string[] }) {
  const { user, ready } = useAuth();
  const loc = useLocation();
  if (!ready) return <Loading />;
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if (role && !(Array.isArray(role) ? role : [role]).includes(user.role)) return <Navigate to="/app" replace />;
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
                <Route index element={<RoleHome />} />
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
                <Route path="restricted-access" element={<Protected role={["advocate", "admin"]}><AccessRequests /></Protected>} />
                <Route path="judge-assignments" element={<Protected role="admin"><JudgeAssignments /></Protected>} />
                <Route path="judge" element={<Protected role="judge"><Outlet /></Protected>}>
                  <Route index element={<Navigate to="dashboard" replace />} />
                  <Route path="dashboard" element={<JudgeDashboard />} />
                  <Route path="assigned-cases" element={<AssignedCases />} />
                  <Route path="case-intelligence" element={<CaseIntelligence />} />
                  <Route path="document-review" element={<DocumentReview />} />
                  <Route path="evidence-review" element={<JudgeEvidenceReview />} />
                  <Route path="legal-research" element={<JudgeLegalResearch />} />
                  <Route path="citation-verification" element={<JudgeCitationVerification />} />
                  <Route path="argument-analysis" element={<ArgumentAnalysis />} />
                  <Route path="hearings" element={<JudgeHearings />} />
                  <Route path="drafting" element={<JudicialDrafting />} />
                  <Route path="knowledge-graph" element={<KnowledgeGraph />} />
                  <Route path="research-notes" element={<ResearchNotes />} />
                </Route>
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
