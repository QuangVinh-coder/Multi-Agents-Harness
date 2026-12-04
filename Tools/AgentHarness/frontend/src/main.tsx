/** Điểm vào React duy nhất của bản Desktop. */
import { createRoot } from 'react-dom/client';
import { DesktopApplication } from './application/desktop_workspace.tsx';
import './styles/theme.css';
import './styles/desktop.css';

const applicationContainer = document.getElementById('app');
if (!applicationContainer) throw new Error('Không tìm thấy vùng hiển thị Agent Harness.');
createRoot(applicationContainer).render(<DesktopApplication />);
