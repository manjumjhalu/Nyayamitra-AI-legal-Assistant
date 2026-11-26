import { Suspense, type ReactNode } from "react";
import ErrorBoundary from "./components/ErrorBoundary";
import { lazyPage } from "./lib/lazyPage";
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom";
import AppShell from "./components/AppShell";
import { Spinner } from "./components/ui";
import { AuthProvider, useAuth } from "./lib/auth";
import { PrefsProvider } from "./lib/prefs";

const Landing = lazyPage(() => import("./pages/Landing"));
const Login = lazyPage(() => import("./pages/Auth").then((m) => ({ default: m.Login })));
const Register = lazyPage(() => import("./pages/Auth").then((m) => ({ default: m.Register })));
const Dashboard = lazyPage(() => import("./pages/Dashboard"));
const CaseList = lazyPage(() => import("./pages/Cases").then((m) => ({ default: m.CaseList })));
const CaseDetail = lazyPage(() => import("./pages/Cases").then((m) => ({ default: m.CaseDetail })));
const DocumentList = lazyPage(() => import("./pages/Documents").then((m) => ({ default: m.DocumentList })));
const DocumentDetail = lazyPage(() => import("./pages/Documents").then((m) => ({ default: m.DocumentDetail })));
const Workspace = lazyPage(() => import("./pages/Workspace"));
const Research = lazyPage(() => import("./pages/Research"));
const Drafting = lazyPage(() => import("./pages/Drafting"));
const Admin = lazyPage(() => import("./pages/Admin"));
const Profile = lazyPage(() => import("./pages/Profile"));
const ModelStatus = lazyPage(() => import("./pages/ModelStatus"));
const CaseTimeline = lazyPage(() => import("./pages/CaseTimeline"));
const DocumentComparison = lazyPage(() => import("./pages/DocumentComparison"));
const CitationVerification = lazyPage(() => import("./pages/CitationVerification"));
const EvidenceManagement = lazyPage(() => import("./pages/EvidenceManagement"));
const JudgeAssignments = lazyPage(() => import("./pages/JudgeAssignments"));
const AccessRequests = lazyPage(() => import("./pages/AccessRequests"));
const JudgeDashboard = lazyPage(() => import("./pages/judge/JudgeDashboard"));
const AssignedCases = lazyPage(() => import("./pages/judge/AssignedCases"));
const CaseIntelligence = lazyPage(() => import("./pages/judge/CaseIntelligence"));
const DocumentReview = lazyPage(() => import("./pages/judge/DocumentReview"));
const JudgeEvidenceReview = lazyPage(() => import("./pages/judge/Wrappers").then((m) => ({ default: m.JudgeEvidenceReview })));
const JudgeCitationVerification = lazyPage(() => import("./pages/judge/Wrappers").then((m) => ({ default: m.JudgeCitationVerification })));
const JudgeLegalResearch = lazyPage(() => import("./pages/judge/JudgeLegalResearch"));
const ArgumentAnalysis = lazyPage(() => import("./pages/judge/ArgumentAnalysis"));
const JudgeHearings = lazyPage(() => import("./pages/judge/JudgeHearings"));
const JudicialDrafting = lazyPage(() => import("./pages/judge/JudicialDrafting"));
const KnowledgeGraph = lazyPage(() => import("./pages/judge/KnowledgeGraph"));
const ResearchNotes = lazyPage(() => import("./pages/judge/ResearchNotes"));
const KnowledgeExchange = lazyPage(() => import("./pages/advocate/KnowledgeExchange"));
const DocumentAnonymization = lazyPage(() => import("./pages/advocate/DocumentAnonymization"));
const ConflictCheck = lazyPage(() => import("./pages/advocate/ConflictCheck"));
const MultilingualResearch = lazyPage(() => import("./pages/MultilingualResearch").then((m) => ({ default: m.MultilingualResearch })));
const CorpusCitationGraph = lazyPage(() => import("./pages/MultilingualResearch").then((m) => ({ default: m.CorpusCitationGraph })));
const CorpusAdmin = lazyPage(() => import("./pages/AdminInsights").then((m) => ({ default: m.CorpusAdmin })));
const ConflictReviews = lazyPage(() => import("./pages/AdminInsights").then((m) => ({ default: m.ConflictReviews })));
const FeedbackAdmin = lazyPage(() => import("./pages/AdminInsights").then((m) => ({ default: m.FeedbackAdmin })));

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
          <ErrorBoundary><Suspense fallback={<Loading />}>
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
                <Route path="research/multilingual" element={<MultilingualResearch />} />
                <Route path="research/citation-graph" element={<CorpusCitationGraph />} />
                <Route path="research" element={<Research />} />
                <Route path="research/:tab" element={<Research />} />
                <Route path="drafting" element={<Drafting />} />
                <Route path="case-timeline" element={<CaseTimeline />} />
                <Route path="document-comparison" element={<DocumentComparison />} />
                <Route path="citation-verification" element={<CitationVerification />} />
                <Route path="evidence-management" element={<EvidenceManagement />} />
                <Route path="restricted-access" element={<Protected role={["advocate", "admin"]}><AccessRequests /></Protected>} />
                <Route path="judge-assignments" element={<Protected role="admin"><JudgeAssignments /></Protected>} />
                <Route path="advocate/knowledge-exchange" element={<Protected role={["advocate", "researcher", "admin"]}><KnowledgeExchange /></Protected>} />
                <Route path="advocate/document-anonymization" element={<Protected role={["advocate", "admin"]}><DocumentAnonymization /></Protected>} />
                <Route path="advocate/conflict-check" element={<Protected role="advocate"><ConflictCheck /></Protected>} />
                <Route path="corpus" element={<Protected role="admin"><CorpusAdmin /></Protected>} />
                <Route path="conflict-reviews" element={<Protected role="admin"><ConflictReviews /></Protected>} />
                <Route path="feedback" element={<Protected role="admin"><FeedbackAdmin /></Protected>} />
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
          </Suspense></ErrorBoundary>
        </BrowserRouter>
      </AuthProvider>
    </PrefsProvider>
  );
}
