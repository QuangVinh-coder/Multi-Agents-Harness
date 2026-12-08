/** Điểm vào React duy nhất của bản Desktop và trang đọc tệp /viewer. */
import { createRoot } from 'react-dom/client';
import { DesktopApplication } from './application/desktop_workspace.tsx';
import { FileViewerPage } from './viewer/file_viewer_page.tsx';
import './styles/orchestrator_theme.css';
import './styles/theme.css';
import './styles/desktop.css';

const applicationContainer = document.getElementById('app');
if (!applicationContainer) throw new Error('Không tìm thấy vùng hiển thị Agent Harness.');
const rootView = window.location.pathname === '/viewer' ? <FileViewerPage /> : <DesktopApplication />;
createRoot(applicationContainer).render(rootView);
