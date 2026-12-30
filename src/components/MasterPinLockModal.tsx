import React, { useEffect, useState } from 'react';
import { ShieldCheck, Lock, KeyRound } from 'lucide-react';
import type { Language } from '../types';
import { apiFetch, persistTerminalSessionToken } from '../utils/terminalAuth';
import { authFetch, signInWithGoogle } from '../lib/firebase';

interface MasterPinLockModalProps {
  isLocked: boolean;
  onUnlock: () => void;
  language: Language;
  onToggleLanguage?: () => void;
}

export const MasterPinLockModal: React.FC<MasterPinLockModalProps> = ({
  isLocked,
  onUnlock,
  language,
  onToggleLanguage,
}) => {
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [mode, setMode] = useState<'LOADING' | 'SETUP' | 'UNLOCK'>('LOADING');
  const [step, setStep] = useState<'ENTER' | 'CONFIRM'>('ENTER');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [shake, setShake] = useState(false);

  useEffect(() => {
    if (!isLocked) return;
    let active = true;
    setPin('');
    setConfirmPin('');
    setStep('ENTER');
    setErrorMsg(null);
    setMode('LOADING');

    apiFetch('/api/auth/status')
      .then((res) => res.json())
      .then((data) => {
        if (!active) return;
        setMode(data?.configured ? 'UNLOCK' : 'SETUP');
      })
      .catch(() => {
        if (!active) return;
        setMode('UNLOCK');
      });

    return () => {
      active = false;
    };
  }, [isLocked]);

  if (!isLocked) return null;

  const triggerShake = (msg: string) => {
    setShake(true);
    setErrorMsg(msg);
    setTimeout(() => setShake(false), 600);
  };

  const submitToServer = async (passcode: string, isSetup: boolean) => {
    if (submitting) return;
    const clean = passcode.trim();
    if (clean.length < 4) {
      triggerShake(
        language === 'ml'
          ? 'കുറഞ്ഞത് 4 അക്ക/അക്ഷര പിൻ നൽകുക.'
          : 'Enter at least 4 digits/characters.',
      );
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const endpoint = isSetup ? '/api/auth/setup' : '/api/auth/unlock';
      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: clean }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success && data?.sessionToken) {
        persistTerminalSessionToken(data.sessionToken);
        setPin('');
        setConfirmPin('');
        onUnlock();
        return;
      }

      if (data?.needsSetup) {
        setMode('SETUP');
        setStep('ENTER');
        setPin('');
        setConfirmPin('');
        return;
      }

      setPin('');
      triggerShake(
        data?.error ||
          (language === 'ml' ? 'തെറ്റായ പിൻ! വീണ്ടും ശ്രമിക്കുക.' : 'Incorrect PIN. Try again.'),
      );
    } catch {
      triggerShake(
        language === 'ml'
          ? 'സെർവർ കണക്ഷൻ ലഭ്യമല്ല. വീണ്ടും ശ്രമിക്കുക.'
          : 'Unable to reach security server. Try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const activeValue = mode === 'SETUP' && step === 'CONFIRM' ? confirmPin : pin;
  const setActiveValue = (next: string) => {
    setErrorMsg(null);
    if (mode === 'SETUP' && step === 'CONFIRM') {
      setConfirmPin(next);
    } else {
      setPin(next);
    }
  };

  const handleKeyPress = (digit: string) => {
    if (submitting || mode === 'LOADING' || !/^\d$/.test(digit)) return;
    if (activeValue.length >= 12) return;
    const nextVal = activeValue + digit;
    setActiveValue(nextVal);

    if (mode === 'SETUP') {
      if (step === 'ENTER' && nextVal.length === 4) {
        setStep('CONFIRM');
        setConfirmPin('');
      } else if (step === 'CONFIRM' && nextVal.length === pin.length) {
        if (nextVal !== pin) {
          setConfirmPin('');
          setStep('ENTER');
          setPin('');
          triggerShake(
            language === 'ml' ? 'രണ്ട് പിന്നും ഒന്നല്ല. വീണ്ടും നൽകുക.' : 'PINs did not match. Try again.',
          );
        } else {
          void submitToServer(nextVal, true);
        }
      }
    }
  };

  const handleSubmitForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'LOADING' || submitting) return;
    if (mode === 'SETUP') {
      if (step === 'ENTER') {
        if (pin.trim().length < 4) {
          triggerShake(
            language === 'ml' ? 'കുറഞ്ഞത് 4 അക്ക പിൻ നൽകുക.' : 'Enter at least 4 characters.',
          );
          return;
        }
        setStep('CONFIRM');
        setConfirmPin('');
        return;
      }
      if (confirmPin.trim() !== pin.trim()) {
        setConfirmPin('');
        setStep('ENTER');
        setPin('');
        triggerShake(
          language === 'ml' ? 'രണ്ട് പിന്നും ഒന്നല്ല. വീണ്ടും നൽകുക.' : 'PINs did not match. Try again.',
        );
        return;
      }
      void submitToServer(confirmPin, true);
      return;
    }
    void submitToServer(pin, false);
  };

  const handleBackspace = () => {
    if (submitting) return;
    setActiveValue(activeValue.slice(0, -1));
  };

  const handleClear = () => {
    if (submitting) return;
    setActiveValue('');
  };

  const handleGoogleSignIn = async () => {
    if (submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await signInWithGoogle();
      const res = await authFetch('/api/auth/google', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success && data?.sessionToken) {
        persistTerminalSessionToken(data.sessionToken);
        setPin('');
        setConfirmPin('');
        onUnlock();
        return;
      }
      triggerShake(
        data?.error ||
          (language === 'ml'
            ? 'Google സൈൻ-ഇൻ പരാജയപ്പെട്ടു. വീണ്ടും ശ്രമിക്കുക.'
            : 'Google sign-in failed. Please try again.'),
      );
    } catch (err: unknown) {
      const code =
        err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
      if (code === 'auth/popup-blocked' || code === 'auth/unauthorized-domain' || code === 'auth/operation-not-supported-in-this-environment') {
        triggerShake(
          language === 'ml'
            ? 'Google പോപ്പ്-അപ്പ് ഇവിടെ ബ്ലോക്കാണ്. Security PIN ഉപയോഗിക്കുക അല്ലെങ്കിൽ പുതിയ ടാബിൽ തുറക്കുക.'
            : 'Google popup is blocked here. Please use your Security PIN or open in a new tab.',
        );
      } else {
        triggerShake(
          language === 'ml'
            ? 'Google സൈൻ-ഇൻ റദ്ദാക്കി അല്ലെങ്കിൽ പരാജയപ്പെട്ടു.'
            : 'Google sign-in cancelled or failed.',
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const dotCount = Math.max(4, Math.min(8, activeValue.length || 4));

  return (
    <div className="fixed inset-0 z-[99999] bg-[#05070e]/[0.97] backdrop-blur-sm flex flex-col items-center justify-center p-4 select-none">
      <form
        onSubmit={handleSubmitForm}
        className={`relative w-full max-w-sm bg-[#0a0e1a] border border-slate-800/90 rounded-3xl p-6 sm:p-8 shadow-2xl shadow-black flex flex-col items-center text-center space-y-5 transition-transform duration-200 ${
          shake ? 'animate-bounce text-rose-400' : ''
        }`}
      >
        {onToggleLanguage && (
          <button
            type="button"
            onClick={onToggleLanguage}
            className="absolute top-4 right-4 px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-900/90 text-[11px] font-bold text-slate-300 hover:text-white hover:border-slate-500 transition"
          >
            {language === 'ml' ? 'EN' : 'മലയാളം'}
          </button>
        )}
        <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-emerald-500/20 via-cyan-500/10 to-teal-500/20 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shadow-xl shadow-emerald-950/50">
          {mode === 'SETUP' ? <KeyRound className="w-8 h-8" /> : <Lock className="w-8 h-8" />}
        </div>

        <div>
          <h2 className="text-xl font-black text-white tracking-tight flex items-center justify-center gap-2">
            <span>AIZABIZ PRO</span>
            <ShieldCheck className="w-5 h-5 text-emerald-400" />
          </h2>
          <p className="mt-1 text-sm text-slate-300">
            {mode === 'LOADING'
              ? language === 'ml'
                ? 'സുരക്ഷാ പരിശോധന നടക്കുന്നു...'
                : 'Checking terminal security...'
              : mode === 'SETUP'
                ? step === 'ENTER'
                  ? language === 'ml'
                    ? 'പുതിയ സെക്യൂരിറ്റി പിൻ സെറ്റ് ചെയ്യുക (4+ അക്കങ്ങൾ)'
                    : 'Create your Terminal Security PIN (4+ digits)'
                  : language === 'ml'
                    ? 'സ്ഥിരീകരിക്കാൻ പിൻ വീണ്ടും നൽകുക'
                    : 'Re-enter Security PIN to confirm'
                : language === 'ml'
                  ? 'സെക്യൂരിറ്റി പിൻ നൽകി അൺലോക്ക് ചെയ്യുക'
                  : 'Enter your Security PIN to unlock'}
          </p>
        </div>

        <div className="flex gap-2.5" aria-label={`${activeValue.length} PIN characters entered`}>
          {Array.from({ length: dotCount }).map((_, index) => (
            <span
              key={index}
              className={`h-3 w-3 rounded-full border transition ${
                index < activeValue.length
                  ? 'bg-emerald-400 border-emerald-400'
                  : 'border-slate-600'
              }`}
            />
          ))}
        </div>

        <input
          type="password"
          value={activeValue}
          onChange={(e) => setActiveValue(e.target.value)}
          disabled={mode === 'LOADING' || submitting}
          autoFocus
          placeholder={language === 'ml' ? 'പിൻ / പാസ്‌കോഡ് നൽകുക' : 'Enter PIN or Passcode'}
          aria-label="Security PIN"
          className="w-full max-w-[240px] bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-center text-sm font-mono text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
        />

        {errorMsg && (
          <p role="alert" className="text-xs text-rose-400 font-semibold">
            {errorMsg}
          </p>
        )}

        <div className="grid grid-cols-3 gap-2.5 w-full max-w-[240px]">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
            <button
              key={digit}
              type="button"
              disabled={mode === 'LOADING' || submitting}
              onClick={() => handleKeyPress(digit)}
              className="min-h-11 rounded-xl border border-slate-700 bg-slate-900 text-lg font-bold text-white hover:bg-slate-800 active:scale-95 transition"
              aria-label={`Enter ${digit}`}
            >
              {digit}
            </button>
          ))}
          <button
            type="button"
            disabled={mode === 'LOADING' || submitting}
            onClick={handleClear}
            className="min-h-11 rounded-xl border border-slate-700 bg-slate-900 text-xs font-semibold text-slate-300 hover:bg-slate-800"
          >
            {language === 'ml' ? 'മായ്ക്കുക' : 'Clear'}
          </button>
          <button
            type="button"
            disabled={mode === 'LOADING' || submitting}
            onClick={() => handleKeyPress('0')}
            className="min-h-11 rounded-xl border border-slate-700 bg-slate-900 text-lg font-bold text-white hover:bg-slate-800 active:scale-95 transition"
            aria-label="Enter 0"
          >
            0
          </button>
          <button
            type="button"
            disabled={mode === 'LOADING' || submitting}
            onClick={handleBackspace}
            className="min-h-11 rounded-xl border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
            aria-label={language === 'ml' ? 'അവസാന അക്കം നീക്കുക' : 'Delete last digit'}
          >
            ⌫
          </button>
        </div>

        <button
          type="submit"
          disabled={mode === 'LOADING' || submitting || activeValue.trim().length < 4}
          className="w-full max-w-[240px] py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-black uppercase tracking-wider transition shadow-lg"
        >
          {submitting
            ? language === 'ml'
              ? 'പരിശോധിക്കുന്നു...'
              : 'Verifying...'
            : mode === 'SETUP'
              ? step === 'ENTER'
                ? language === 'ml'
                  ? 'തുടരുക'
                  : 'Continue'
                : language === 'ml'
                  ? 'പിൻ സേവ് ചെയ്ത് തുറക്കുക'
                  : 'Save PIN & Unlock'
              : language === 'ml'
                ? 'അൺലോക്ക് ചെയ്യുക'
                : 'Unlock Terminal'}
        </button>

        <button
          type="button"
          disabled={mode === 'LOADING' || submitting}
          onClick={handleGoogleSignIn}
          className="w-full max-w-[240px] py-2.5 rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-slate-200 text-xs font-bold transition flex items-center justify-center gap-2"
        >
          <span>{language === 'ml' ? 'Google വഴി സൈൻ-ഇൻ ചെയ്യുക' : 'Continue with Google'}</span>
        </button>

        <p className="text-[10px] text-slate-500">
          {language === 'ml'
            ? 'API രഹസ്യങ്ങളും ലൈവ് ട്രേഡുകളും സെർവർ സെക്യൂരിറ്റി ലോക്കിൽ സംരക്ഷിച്ചിരിക്കുന്നു.'
            : 'API credentials and live trading actions are protected by server security lock.'}
        </p>
      </form>
    </div>
  );
};
