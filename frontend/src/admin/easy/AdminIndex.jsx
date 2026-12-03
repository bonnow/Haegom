import { Navigate } from 'react-router-dom';

// /admin 으로 들어오면 설정 홈으로 (예전에는 저장된 모드에 따라 갈렸다)
export default function AdminIndex() {
  return <Navigate to="/admin/easy" replace />;
}
