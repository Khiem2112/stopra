import { useEffect, useRef, useState } from 'react';
import { authenticate, getAccount, logoutAccount } from '../services/tourismApi';
import type { Account } from '../types/tourism';

type AccountPanelProps = { account: Account | null; onAccount: (account: Account | null) => void };

export function AccountPanel({ account, onAccount }: AccountPanelProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const generation = useRef(0);
  const initialRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    initialRequest.current = controller;
    const current = ++generation.current;
    void getAccount(controller.signal).then((value) => { if (generation.current === current) onAccount(value); }).catch(() => undefined);
    return () => { generation.current += 1; controller.abort(); };
  }, [onAccount]);
  const handleAuth = async (mode: 'login' | 'register'): Promise<void> => {
    initialRequest.current?.abort(); const current = ++generation.current;
    setPending(true); setMessage(null);
    try {
      const value = await authenticate(mode, email.trim(), password);
      if (generation.current === current) { onAccount(value); setPassword(''); }
    } catch (error: unknown) { if (generation.current === current) setMessage(error instanceof Error ? error.message : 'Đăng nhập thất bại.'); }
    finally { if (generation.current === current) setPending(false); }
  };
  return <section className="space-y-2 rounded-xl border border-line bg-surface p-3" aria-label="Tài khoản">
    <h2 className="font-semibold">Tài khoản và lịch sử cá nhân</h2>
    {account ? <>
      <p className="break-all text-body">{account.email}</p>
      <button type="button" disabled={pending} onClick={() => {
        initialRequest.current?.abort(); const current = ++generation.current;
        setPending(true); setMessage(null);
        void logoutAccount().then(() => { if (generation.current === current) onAccount(null); }).catch((error: unknown) => {
          if (generation.current === current) setMessage(error instanceof Error ? error.message : 'Đăng xuất thất bại.');
        }).finally(() => { if (generation.current === current) setPending(false); });
      }} className="min-h-11 rounded-lg border border-line px-3 text-body hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">Đăng xuất</button>
    </> : <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void handleAuth('login'); }}>
      <label className="block text-body">Email<input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="username" maxLength={254} className="mt-1 min-h-11 w-full rounded-lg border border-line bg-surface px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring" /></label>
      <label className="block text-body">Mật khẩu (ít nhất 10 ký tự)<input type="password" required minLength={10} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" className="mt-1 min-h-11 w-full rounded-lg border border-line bg-surface px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring" /></label>
      <div className="flex gap-2">
        <button type="submit" disabled={pending} className="min-h-11 rounded-lg bg-brand px-3 text-body text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">Đăng nhập</button>
        <button type="button" disabled={pending || password.length < 10 || !email.includes('@')} onClick={() => void handleAuth('register')} className="min-h-11 rounded-lg border border-line px-3 text-body hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ring disabled:opacity-50">Đăng ký</button>
      </div>
      <p className="text-body text-muted">Bản đầu chưa hỗ trợ khôi phục mật khẩu qua email. Lịch sử là kế hoạch đã lưu, không phải ghi nhận đã di chuyển.</p>
    </form>}
    {message ? <p role="alert" className="text-body text-warning">{message}</p> : null}
  </section>;
}
