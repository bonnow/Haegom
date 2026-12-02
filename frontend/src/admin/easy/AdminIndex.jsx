import { Navigate, useOutletContext } from 'react-router-dom';

// /admin 으로 들어오면 저장된 모드의 첫 화면으로 보낸다
export default function AdminIndex() {
  const { mode } = useOutletContext();
  if (!mode) return null; // 모드를 읽는 중
  return <Navigate to={mode === 'easy' ? '/admin/easy' : '/admin/auth'} replace />;
}
