'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import Script from 'next/script';
import { useRouter, useSearchParams } from 'next/navigation';
import { useStore } from '../../contexts/store-context';
import { message } from '../../lib/utils';
import { Icon } from '../ui/icon';

export interface AuthViewProps {
  isRegister?: boolean;
}

export function AuthView({ isRegister = false }: AuthViewProps) {
  const store = useStore();
  const router = useRouter();
  const searchParams = useSearchParams();

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [googleConfig, setGoogleConfig] = useState<{ clientId: string; nonce: string } | null>(null);
  const [googleReady, setGoogleReady] = useState(false);

  const nextPath = searchParams.get('returnUrl') || '/';
  const returnUrl = /^\/(?![/\\])/.test(nextPath) && !nextPath.includes('\\') ? nextPath : '/';

  useEffect(() => {
    const errorParam = searchParams.get('error');
    if (errorParam) setError(errorParam);
    void store.ensureRestored().then(user => {
      if (user && !errorParam) router.push(returnUrl);
    });
  }, [searchParams]);

  useEffect(() => {
    void store.getGoogleConfig().then(config => {
      if (config.clientId && config.nonce) setGoogleConfig(config);
    }).catch(() => {});
  }, [store.getGoogleConfig]);

  // Google GSI button rendering
  useEffect(() => {
    if (!googleConfig || !googleReady) return;

    const renderBtn = () => {
      const el = document.getElementById('google-btn-container');
      if (!el) return;
      const w = window as any;
      if (!w.google?.accounts?.id) return;

      el.innerHTML = '';
      const parent = el.parentElement || el;
      const availableWidth = parent.clientWidth || 320;
      const targetWidth = Math.max(200, Math.min(380, Math.floor(availableWidth)));
      const isLight = store.settings.theme === 'light';

      try {
        w.google.accounts.id.initialize({
          client_id: googleConfig.clientId,
          nonce: googleConfig.nonce,
          callback: (res: any) => {
            if (res?.credential) {
              void handleGoogleCredential(res.credential);
            }
          },
          auto_select: false,
          cancel_on_tap_outside: true
        });

        w.google.accounts.id.renderButton(el, {
          type: 'standard',
          shape: 'rectangular',
          theme: isLight ? 'outline' : 'filled_black',
          text: isRegister ? 'signup_with' : 'signin_with',
          size: 'large',
          locale: 'vi',
          width: targetWidth
        });
      } catch {}
    };

    const timer = setTimeout(renderBtn, 100);
    return () => clearTimeout(timer);
  }, [googleConfig, googleReady, isRegister, returnUrl, store.settings.theme]);

  const handleGoogleCredential = async (credential: string) => {
    setBusy(true);
    setError('');
    try {
      await store.loginWithGoogle(credential);
      store.notify(isRegister ? 'Đăng ký Google thành công!' : 'Đăng nhập Google thành công!');
      router.push(returnUrl);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isRegister && password !== confirm) {
      setError('Mật khẩu xác nhận chưa trùng khớp.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await store.login(email, password, isRegister ? name : undefined);
      store.notify(
        isRegister ? 'Đăng ký và đăng nhập thành công!' : 'Đăng nhập thành công!'
      );
      router.push(returnUrl);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap">
      {googleConfig && <Script
        src="https://accounts.google.com/gsi/client"
        strategy="afterInteractive"
        onReady={() => setGoogleReady(true)}
        onError={() => setError('Không tải được nút đăng nhập Google. Vui lòng tải lại trang.')}
      />}
      <section className="auth-panel glass-panel">
        <Link href="/" className="brand auth-brand" aria-label="DokiTruyen - Trang chủ">
          <img
            className="brand-symbol"
            src="/brand-mark.png"
            width="44"
            height="44"
            alt=""
            aria-hidden="true"
          />
          <span className="brand-wordmark">
            <span className="brand-doki">Doki</span><span className="brand-truyen">Truyen</span>
          </span>
        </Link>
        <h1>{isRegister ? 'Tạo tài khoản' : 'Chào mừng trở lại'}</h1>
        <p className="muted">
          {isRegister
            ? 'Lưu những bộ truyện yêu thích và tiếp tục hành trình đọc truyện của bạn.'
            : 'Đăng nhập để đồng bộ truyện theo dõi và lịch sử đọc trên mọi thiết bị.'}
        </p>

        {googleConfig && <>
          <div className="google-auth-section">
            <div id="google-btn-container" className="gsi-slot" />
            <Link href="/quyen-rieng-tu">Dữ liệu dùng khi đăng nhập bằng Google</Link>
          </div>
          <div className="auth-divider">
            <span>hoặc sử dụng email</span>
          </div>
        </>}

        <form className="auth-form" onSubmit={submit}>
          {isRegister && (
            <label>
              <span>Tên hiển thị</span>
              <input
                name="name"
                value={name}
                onChange={e => setName(e.target.value)}
                required
                minLength={2}
                maxLength={60}
                autoComplete="nickname"
                placeholder="Ví dụ: Hoàng Long"
              />
            </label>
          )}

          <label>
            <span>{isRegister ? 'Địa chỉ Email' : 'Email hoặc Tên tài khoản'}</span>
            <input
              type={isRegister ? 'email' : 'text'}
              name="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              required
              maxLength={254}
              autoComplete={isRegister ? 'email' : 'username'}
              placeholder={isRegister ? 'name@example.com' : 'Nhập username'}
            />
          </label>

          <label>
            <span>Mật khẩu</span>
            <input
              type="password"
              name="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              required
              minLength={isRegister ? 10 : 1}
              maxLength={128}
              autoComplete={isRegister ? 'new-password' : 'current-password'}
              placeholder="Nhập mật khẩu"
            />
          </label>

          {isRegister && (
            <label>
              <span>Xác nhận mật khẩu</span>
              <input
                type="password"
                name="confirm"
                value={confirm}
                onChange={e => setConfirm(e.target.value)}
                required
                autoComplete="new-password"
                placeholder="Nhập lại mật khẩu"
              />
            </label>
          )}

          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}

          <button type="submit" className="primary btn-auth-submit" disabled={busy}>
            {busy
              ? 'Đang xử lý…'
              : isRegister
              ? 'Đăng ký tài khoản'
              : 'Đăng nhập'}{' '}
            <Icon name="arrowRight" />
          </button>
        </form>

        <div className="auth-switch-row">
          <span>{isRegister ? 'Đã có tài khoản?' : 'Chưa có tài khoản?'}</span>
          <Link
            href={`${isRegister ? '/dang-nhap' : '/dang-ky'}?returnUrl=${encodeURIComponent(returnUrl)}`}
          >
            {isRegister ? 'Đăng nhập ngay' : 'Đăng ký ngay'}
          </Link>
        </div>
        <small className="auth-note muted">DokiTruyen · Nền tảng đọc truyện online miễn phí</small>
      </section>
    </div>
  );
}
