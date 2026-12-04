/** Nhận khóa Owner hoặc PIN mà listener hiện hành yêu cầu, rồi trao token đã kiểm cho Desktop. */
import { useState, type FormEvent } from 'react';
import { isNonemptyText, isRecord } from '../contracts/workspace_state.ts';
import { createHarnessClient, describeRequestError } from '../services/harness_client.ts';
import { BrandMark } from './desktop_icons.tsx';

interface LoginScreenProperties {
  onLogin: (token: string) => void;
  notice: string;
}

/** Khóa gửi trong lúc chờ xác thực và hiển thị nguyên mã lỗi server nếu bị giới hạn. */
export function LoginScreen({ onLogin, notice }: LoginScreenProperties) {
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  /** Gửi form tới đúng listener mà người dùng đang mở. */
  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const enteredPassword = new FormData(event.currentTarget).get('password');
    if (submitting || typeof enteredPassword !== 'string' || !enteredPassword) return;
    setSubmitting(true);
    setErrorMessage('');
    try {
      const responseBody = await createHarnessClient(null).request('/api/auth/login', {
        body: { username: 'owner', password: enteredPassword, workspaceType: 'BUSINESS' },
      });
      if (!isRecord(responseBody) || !isNonemptyText(responseBody.token)) throw new Error('Máy chủ không cấp token đăng nhập.');
      onLogin(responseBody.token);
    } catch (error) {
      setErrorMessage(describeRequestError(error));
    } finally {
      setSubmitting(false);
    }
  }

  return <main className="login-page">
    <form id="login-form" className="desktop-card card login-card" onSubmit={(event) => { void authenticate(event); }}>
      <div className="brand"><BrandMark /><div><span className="kicker">Mission Control</span><h1>Multi-Agents-Harness</h1></div></div>
      <label className="form-label" htmlFor="login-password">Khóa đăng nhập hoặc PIN
      <input type="password" name="password" id="login-password" autoComplete="current-password" required
        value={password} onChange={(event) => setPassword(event.currentTarget.value)} /></label>
      {(errorMessage || notice) && <p role="alert">{errorMessage || notice}</p>}
      <button className="primary" type="submit" disabled={submitting}>Đăng nhập</button>
    </form>
  </main>;
}
