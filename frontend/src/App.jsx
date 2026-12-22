import { Navigate, Route, Routes, useParams } from 'react-router-dom';
import './App.css';
import './styles/auth.css';
import './styles/admin.css';
import './styles/widgets.css';
import './styles/integrations.css';
import './styles/assistant.css';
import './styles/history.css';
import './styles/data-storage.css';
import './styles/flows.css';
import './styles/security.css';
import './styles/mfa.css';
import './styles/system.css';
import './styles/easy.css';
import './styles/welcome.css';
// 테마는 가장 마지막 — 예전 화면의 색·모양을 덮는다
import './styles/theme.css';

import { RequireAuth } from './auth/RequireAuth';
import { useAuth } from './auth/useAuth';
import LoginPage from './pages/LoginPage';
import SetupPage from './pages/SetupPage';
import InvitePage from './pages/InvitePage';
import DevicePage from './pages/DevicePage';
import WelcomePage from './welcome/WelcomePage';

import PortalLayout from './portal/PortalLayout';
import HomePage from './portal/HomePage';
import WidgetPage from './portal/WidgetPage';
import HistoryPage from './portal/HistoryPage';
import AccountPage from './portal/AccountPage';
import CalendarPage from './portal/CalendarPage';

import AdminLayout from './admin/AdminLayout';
import AuthSettingsPage from './admin/pages/AuthSettingsPage';
import WidgetDefaultsPage from './admin/pages/WidgetDefaultsPage';
import CustomWidgetsPage from './admin/pages/CustomWidgetsPage';
import PortalContentPage from './admin/pages/PortalContentPage';
import CustomWidgetEditorPage from './admin/pages/CustomWidgetEditorPage';
import ModelsPage from './admin/pages/ModelsPage';
import ModelUsagePage from './admin/pages/ModelUsagePage';
import IntegrationsPage from './admin/pages/IntegrationsPage';
import IntegrationNewPage from './admin/pages/IntegrationNewPage';
import IntegrationDetailPage from './admin/pages/IntegrationDetailPage';
import AssistantPage from './admin/pages/AssistantPage';
import FlowsPage from './admin/pages/FlowsPage';
import FlowDetailPage from './admin/pages/FlowDetailPage';
import ActionsPage from './admin/pages/ActionsPage';
import IntegrationActivityPage from './admin/pages/IntegrationActivityPage';
import DirectoryPage from './admin/pages/DirectoryPage';
import DataStoragePage from './admin/pages/DataStoragePage';
import SecurityOverviewPage from './admin/pages/security/SecurityOverviewPage';
import SecurityEncryptionPage from './admin/pages/security/SecurityEncryptionPage';
import SecurityNetworkPage from './admin/pages/security/SecurityNetworkPage';
import SecurityTokensPage from './admin/pages/security/SecurityTokensPage';
import SecurityAuditPage from './admin/pages/security/SecurityAuditPage';
import SystemPage from './admin/pages/SystemPage';
import AdminIndex from './admin/easy/AdminIndex';
import EasyHomePage from './admin/easy/EasyHomePage';
import EasyAiPage from './admin/easy/EasyAiPage';
import EasyToolsPage from './admin/easy/EasyToolsPage';
import OutsideAiPage from './admin/easy/OutsideAiPage';
import EasyPeoplePage from './admin/easy/EasyPeoplePage';
import InsightsPage from './admin/easy/InsightsPage';
import UpdatesPage from './admin/easy/UpdatesPage';
import AccessPage from './admin/easy/AccessPage';
import ProPage from './admin/easy/ProPage';
import EasySafetyPage from './admin/easy/EasySafetyPage';

// ==========================================
// 라우팅
//   /login, /setup, /invite → 공개
//   /, /widgets, /history   → 로그인 필요 (임직원 포털)
//   /admin/*                → admin 역할 필요
//     /admin/easy/*         → 쉬운 설정 (IT 담당자가 없는 사무실용, 기본)
//     그 밖의 /admin/*      → 세부 설정 (세부 설정 전부)
// ==========================================
// 예전 /admin/skills/:id 링크(북마크·문서)를 그대로 살려 준다
function LegacySkillRedirect() {
  const { id } = useParams();
  return <Navigate to={`/admin/flows/${encodeURIComponent(id)}`} replace />;
}

// 외부(고객사) 사용자에게는 위젯 화면이 없다 — 홈(채팅)으로 보낸다
function EmployeesOnly({ children }) {
  const { user } = useAuth();
  if (user && user.kind === 'external') return <Navigate to="/" replace />;
  return children;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/setup" element={<SetupPage />} />
      {/* 초대 링크 · 비밀번호 재설정 링크 (로그인 전에 연다) */}
      <Route path="/invite/:token" element={<InvitePage />} />
      {/* 기기 등록 링크 — 사무실 밖에서는 등록한 기기만 들어온다 */}
      <Route path="/device/:token" element={<DevicePage />} />
      {/* 처음 시작하기: 계정을 만든 직후 한 화면씩 (AI → 업무 도구 → 끝) */}
      <Route
        path="/welcome"
        element={
          <RequireAuth role="admin">
            <WelcomePage />
          </RequireAuth>
        }
      />

      <Route
        element={
          <RequireAuth>
            <PortalLayout />
          </RequireAuth>
        }
      >
        <Route index element={<HomePage />} />
        <Route path="widgets" element={<EmployeesOnly><WidgetPage /></EmployeesOnly>} />
        <Route path="calendar" element={<CalendarPage />} />
        <Route path="history" element={<HistoryPage />} />
        <Route path="account" element={<AccountPage />} />
      </Route>

      <Route
        path="/admin"
        element={
          <RequireAuth role="admin">
            <AdminLayout />
          </RequireAuth>
        }
      >
        {/* 저장된 모드의 첫 화면으로: 쉬운 설정(/admin/easy) 또는 세부 설정(/admin/auth) */}
        <Route index element={<AdminIndex />} />
        <Route path="easy" element={<EasyHomePage />} />
        <Route path="easy/ai" element={<EasyAiPage />} />
        <Route path="easy/tools" element={<EasyToolsPage />} />
        <Route path="easy/outside-ai" element={<OutsideAiPage />} />
        <Route path="easy/people" element={<EasyPeoplePage />} />
        <Route path="easy/insights" element={<InsightsPage />} />
        <Route path="easy/updates" element={<UpdatesPage />} />
        <Route path="easy/safety" element={<EasySafetyPage />} />
        <Route path="access" element={<AccessPage />} />
        <Route path="pro" element={<ProPage />} />
        <Route path="auth" element={<AuthSettingsPage />} />
        <Route path="widgets" element={<WidgetDefaultsPage />} />
        <Route path="widgets/content" element={<PortalContentPage />} />
        <Route path="widgets/custom" element={<CustomWidgetsPage />} />
        <Route path="widgets/custom/new" element={<CustomWidgetEditorPage key="new" />} />
        <Route path="widgets/custom/:type" element={<CustomWidgetEditorPage />} />
        <Route path="models" element={<ModelsPage />} />
        <Route path="models/usage" element={<ModelUsagePage />} />
        <Route path="integrations" element={<IntegrationsPage />} />
        <Route path="integrations/assistant" element={<AssistantPage />} />
        <Route path="integrations/directory" element={<DirectoryPage />} />
        <Route path="integrations/activity" element={<IntegrationActivityPage />} />
        <Route path="integrations/new/:type" element={<IntegrationNewPage />} />
        <Route path="integrations/:id" element={<IntegrationDetailPage />} />
        <Route path="flows" element={<FlowsPage />} />
        <Route path="flows/actions" element={<ActionsPage />} />
        <Route path="flows/:id" element={<FlowDetailPage />} />
        <Route path="data" element={<DataStoragePage />} />
        <Route path="security" element={<SecurityOverviewPage />} />
        <Route path="security/encryption" element={<SecurityEncryptionPage />} />
        <Route path="security/network" element={<SecurityNetworkPage />} />
        <Route path="security/tokens" element={<SecurityTokensPage />} />
        <Route path="security/audit" element={<SecurityAuditPage />} />
        <Route path="system" element={<SystemPage />} />
        {/* 예전 Skills 메뉴 → Flow & Action */}
        <Route path="skills" element={<Navigate to="/admin/flows" replace />} />
        <Route path="skills/:id" element={<LegacySkillRedirect />} />
        {/* 예전 메뉴 → Integrations 로 합침 (필드 매핑·연결 설정·Data Sync 는 ServiceNow 연결 화면, AI Test 는 Assistant 탭) */}
        <Route path="mapping" element={<Navigate to="/admin/integrations" replace />} />
        <Route path="settings" element={<Navigate to="/admin/integrations" replace />} />
        <Route path="sync" element={<Navigate to="/admin/integrations" replace />} />
        <Route path="test" element={<Navigate to="/admin/integrations/assistant" replace />} />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
