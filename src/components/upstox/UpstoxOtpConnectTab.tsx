import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Key,
  Lock,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import { translations } from '../../translations';

import { useUpstoxApiModal } from './useUpstoxApiModal';
type Hook = ReturnType<typeof useUpstoxApiModal>;

interface UpstoxOtpConnectTabProps {
  config: Hook['config'];
  apiKey: Hook['apiKey'];
  setApiKey: Hook['setApiKey'];
  apiSecret: Hook['apiSecret'];
  setApiSecret: Hook['setApiSecret'];
  savedMobile: Hook['savedMobile'];
  setSavedMobile: Hook['setSavedMobile'];
  otpInput: Hook['otpInput'];
  setOtpInput: Hook['setOtpInput'];
  otpRequested: Hook['otpRequested'];
  showKeySettings: Hook['showKeySettings'];
  setShowKeySettings: Hook['setShowKeySettings'];
  loading: Hook['loading'];
  handleForceSendSmsOtp: Hook['handleForceSendSmsOtp'];
  handleOtpOrAutoConnect: Hook['handleOtpOrAutoConnect'];
  totpSecretInput: Hook['totpSecretInput'];
  setTotpSecretInput: Hook['setTotpSecretInput'];
  handleSaveTotpSecret: Hook['handleSaveTotpSecret'];
  testingAutoLogin: Hook['testingAutoLogin'];
  handleTestAutoLogin: Hook['handleTestAutoLogin'];
  onClose: Hook['onClose'];
  language: Hook['language'];
}

export const UpstoxOtpConnectTab: React.FC<UpstoxOtpConnectTabProps> = ({
  config,
  apiKey,
  setApiKey,
  apiSecret,
  setApiSecret,
  savedMobile,
  setSavedMobile,
  otpInput,
  setOtpInput,
  otpRequested: _otpRequested,
  showKeySettings,
  setShowKeySettings,
  loading,
  handleForceSendSmsOtp,
  handleOtpOrAutoConnect,
  totpSecretInput,
  setTotpSecretInput,
  handleSaveTotpSecret,
  testingAutoLogin,
  handleTestAutoLogin,
  onClose,
  language,
}) => {
  const t = translations[language];
  const [showTotpAccordion, setShowTotpAccordion] = useState(false);
  const canAutoLogin = Boolean(config.hasTotpSecret && config.hasPin);
  const diagText = String(config.lastWebhookDiagnostic || '');
  const needsStaticIpUndertaking =
    !config.isConnected &&
    (diagText.includes('UDAPI1325') || diagText.toLowerCase().includes('static ip undertaking'));

  return (
    <>
      <form onSubmit={handleOtpOrAutoConnect} className="space-y-4">
        {/* Informational Alert about TOTP, Auto Login & Instant SMS OTP */}
        <div className="p-3.5 rounded-xl bg-gradient-to-r from-emerald-950/40 via-teal-950/30 to-slate-950 border border-emerald-500/30 space-y-2 text-left">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-xs font-black text-emerald-300">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>
                {language === 'ml'
                  ? 'ഓട്ടോമാറ്റിക് TOTP & SMS OTP കണക്ഷൻ'
                  : 'Automated TOTP & SMS OTP Connect'}
              </span>
            </div>
            {config.maskedMobile && (
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-900 text-cyan-300 border border-cyan-500/30">
                {config.maskedMobile}
              </span>
            )}
          </div>
          <p className="text-[11px] text-slate-300 leading-relaxed">
            {canAutoLogin
              ? language === 'ml'
                ? 'TOTP Secret Key-യും PIN-ഉം സെർവറിൽ സേവ് ചെയ്തിട്ടുണ്ട്. താഴെയുള്ള "Auto Login Now" അമർത്തുകയോ, ഫോണിലെ 6-അക്ക TOTP/SMS OTP നൽകി കണക്റ്റ് ചെയ്യുകയോ ചെയ്യാം.'
                : 'TOTP Secret Key and PIN are saved on the server. Tap "Auto Login Now" or enter a 6-digit TOTP/SMS OTP below.'
              : language === 'ml'
                ? 'നിങ്ങളുടെ Upstox അക്കൗണ്ടിലേക്ക് SMS OTP / Google Authenticator വഴി ഒരൊറ്റ ക്ലിക്കിൽ കണക്റ്റ് ചെയ്യാം! PIN ആപ്പ് തനിയെ നൽകും.'
                : 'Connect via SMS OTP or Google Authenticator code! PIN submission is automatic.'}
          </p>

          {canAutoLogin && !config.isConnected && (
            <button
              type="button"
              onClick={handleTestAutoLogin}
              disabled={testingAutoLogin || loading}
              className="w-full py-2.5 px-3 rounded-xl bg-gradient-to-r from-indigo-600 to-emerald-600 hover:from-indigo-500 hover:to-emerald-500 text-white text-xs font-black transition shadow-lg flex items-center justify-center gap-2 disabled:opacity-60 active:scale-95"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${testingAutoLogin ? 'animate-spin' : ''}`} />
              <span>
                {testingAutoLogin
                  ? language === 'ml'
                    ? 'ഓട്ടോ ലോഗിൻ ശ്രമിക്കുന്നു...'
                    : 'Running Auto Login...'
                  : language === 'ml'
                    ? '⚡ 1-ക്ലിക്ക് ഫുൾ ഓട്ടോ ലോഗിൻ (Auto Login Now)'
                    : '⚡ 1-Click Full Auto Login (TOTP + PIN)'}
              </span>
            </button>
          )}
        </div>

        {needsStaticIpUndertaking && (
          <div className="p-3 rounded-xl bg-amber-950/35 border border-amber-500/40 text-left space-y-1">
            <p className="text-[11px] font-bold text-amber-300">
              {language === 'ml'
                ? '⚠️ Upstox Static IP Undertaking ആവശ്യമാണ് (UDAPI1325)'
                : '⚠️ Upstox Static IP Undertaking Required (UDAPI1325)'}
            </p>
            <p className="text-[11px] text-amber-100/90 leading-relaxed">
              {language === 'ml'
                ? 'Upstox Developer Console -> My Apps പേജിൽ പ്രവേശിച്ച് Static IP Undertaking ഒരിക്കൽ Accept ചെയ്യുക (അല്ലെങ്കിൽ "1-ക്ലിക്ക് OAuth ലോഗിൻ" വഴി ഒരിക്കൽ ലോഗിൻ ചെയ്യുക). അതുവരെ SMS OTP / 6-അക്ക OTP നൽകി കണക്റ്റ് ചെയ്യാം.'
                : 'Please open Upstox Developer Console -> My Apps and accept the Static IP Undertaking once (or log in once via 1-Click OAuth). Meanwhile you can connect using the 6-digit SMS/TOTP code below.'}
            </p>
          </div>
        )}

        {/* Single Clean OTP Input Box */}
        <div className="p-4 rounded-2xl bg-gradient-to-b from-emerald-950/30 to-slate-950 border border-emerald-500/40 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-1.5">
            <label className="text-xs sm:text-sm font-extrabold text-emerald-300 flex items-center gap-1.5">
              <Zap className="w-4 h-4 text-emerald-400" />
              <span>
                {language === 'ml'
                  ? '6-അക്ക TOTP അല്ലെങ്കിൽ SMS OTP നൽകുക'
                  : 'Enter 6-Digit TOTP or SMS OTP'}
              </span>
            </label>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-teal-500/15 text-teal-300 border border-teal-500/30">
                {config.hasTotpSecret ? 'TOTP: Saved' : 'TOTP: Manual'}
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                {config.hasPin ? 'PIN: Auto' : 'PIN: Needed'}
              </span>
              <button
                type="button"
                onClick={handleForceSendSmsOtp}
                disabled={loading}
                className="text-[10px] font-bold px-2 py-0.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-500/40 transition flex items-center gap-1 active:scale-95"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                <span>{language === 'ml' ? '📲 SMS OTP' : '📲 SMS OTP'}</span>
              </button>
            </div>
          </div>

          <input
            type="tel"
            inputMode="numeric"
            value={otpInput}
            onChange={(e) => setOtpInput(e.target.value)}
            placeholder={
              language === 'ml'
                ? '6-അക്ക SMS OTP അല്ലെങ്കിൽ Google Authenticator കോഡ് (e.g. 123456)'
                : 'Enter 6-digit SMS OTP or TOTP code here (e.g. 123456)'
            }
            className="w-full bg-slate-900/90 border-2 border-emerald-500/40 focus:border-emerald-400 rounded-xl px-4 py-3.5 text-center text-base sm:text-lg text-white font-mono font-black tracking-widest placeholder-slate-500 focus:outline-none transition shadow-inner"
          />

          <p className="text-[11px] text-slate-300 text-center leading-relaxed">
            {language === 'ml'
              ? 'ഫോണിൽ വന്ന 6-അക്ക SMS OTP അല്ലെങ്കിൽ Google Authenticator കോഡ് നൽകി താഴെയുള്ള പച്ച ബട്ടൺ അമർത്തുക — PIN ആപ്പ് തനിയെ നൽകും!'
              : 'Enter the 6-digit SMS OTP or Google Authenticator code and tap Connect — PIN submission is automatic!'}
          </p>
        </div>

        {/* Bottom Action Buttons */}
        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-200 text-xs font-bold border border-slate-800 transition"
          >
            {t.cancel}
          </button>
          <button
            type="submit"
            disabled={loading}
            className="flex-1 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs sm:text-sm font-extrabold border border-emerald-500 transition flex items-center justify-center gap-2 shadow-lg shadow-emerald-950 active:scale-95"
          >
            {loading ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <ShieldCheck className="w-4 h-4" />
            )}
            <span>
              {otpInput.replace(/\D+/g, '').length === 6
                ? language === 'ml'
                  ? 'പരിശോധിച്ച് കണക്റ്റ് ചെയ്യുക (Connect Live)'
                  : 'Verify & Connect Live'
                : language === 'ml'
                  ? 'കണക്റ്റ് ചെയ്യുക'
                  : 'Connect Live'}
            </span>
          </button>
        </div>

        {/* 100% Zero-Touch Automation (TOTP Secret Key) Accordion */}
        <div className="border border-indigo-500/30 rounded-xl bg-indigo-950/20 overflow-hidden">
          <button
            type="button"
            onClick={() => setShowTotpAccordion(!showTotpAccordion)}
            className="w-full px-3.5 py-3 flex items-center justify-between text-xs font-bold text-indigo-300 hover:text-indigo-200 transition"
          >
            <span className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber-400" />
              <span>
                {language === 'ml'
                  ? '⚡ 100% ഫുൾ ഓട്ടോമാറ്റിക് ലോഗിൻ (TOTP Secret Key)'
                  : '⚡ 100% Full Automated Login (TOTP Secret Key)'}
              </span>
            </span>
            {showTotpAccordion ? (
              <ChevronUp className="w-4 h-4 text-indigo-400" />
            ) : (
              <ChevronDown className="w-4 h-4 text-indigo-400" />
            )}
          </button>

          {showTotpAccordion && (
            <div className="p-3.5 border-t border-indigo-500/20 space-y-3 bg-slate-950/70">
              <p className="text-[11px] text-slate-300 leading-relaxed">
                {language === 'ml'
                  ? 'നിങ്ങളുടെ Upstox പ്രൊഫൈലിൽ "Time-based OTP" പേജിൽ "Reset TOTP" അമർത്തുമ്പോൾ കാണുന്ന "Copy Key / Secret Key" (32 അക്ഷരങ്ങൾ) ഇവിടെ നൽകി സേവ് ചെയ്യുക. ഇത് നൽകിയാൽ ഇനി എല്ലാ ദിവസവും രാവിലെ 9:00 മണിക്ക് തനിയെ ലോഗിൻ ആയി ടോക്കൺ ലഭിക്കും!'
                  : 'Enter the 32-character TOTP Secret Key from Upstox (available by clicking "Reset TOTP" in Upstox profile). This enables 100% hands-free login at 9:00 AM IST every day!'}
              </p>

              <div>
                <label className="text-[11px] font-bold text-indigo-300 block mb-1 flex items-center gap-1.5">
                  <Key className="w-3.5 h-3.5 text-amber-400" />
                  <span>
                    {language === 'ml'
                      ? 'Upstox TOTP Secret Key'
                      : 'Upstox TOTP Secret Key'}
                  </span>
                </label>
                <input
                  type="text"
                  value={totpSecretInput}
                  onChange={(e) => setTotpSecretInput(e.target.value.replace(/\s+/g, '').toUpperCase())}
                  placeholder="e.g. OQMKK5L53ZDRSNKVRNBTYOIB5ZVLEXW3"
                  className="w-full bg-slate-900 border border-indigo-500/40 rounded-lg p-2.5 text-xs text-amber-300 font-mono focus:border-amber-400 focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleSaveTotpSecret}
                  disabled={loading || !totpSecretInput.trim()}
                  className="flex-1 py-2 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>
                    {language === 'ml' ? 'Secret Key സേവ് ചെയ്യുക' : 'Save Secret Key'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={handleTestAutoLogin}
                  disabled={testingAutoLogin}
                  className="py-2 px-3 rounded-lg bg-emerald-600/30 hover:bg-emerald-600/40 text-emerald-300 border border-emerald-500/40 text-xs font-bold transition flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${testingAutoLogin ? 'animate-spin' : ''}`} />
                  <span>
                    {language === 'ml' ? '🚀 Test Auto Login' : '🚀 Test Auto Login'}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Collapsible API Key / Secret / Mobile Settings */}
        <div className="border border-slate-800/80 rounded-xl bg-slate-950/60 overflow-hidden">
          <button
            type="button"
            onClick={() => setShowKeySettings(!showKeySettings)}
            className="w-full px-3.5 py-2.5 flex items-center justify-between text-[11px] font-bold text-slate-400 hover:text-slate-200 transition"
          >
            <span className="flex items-center gap-1.5">
              <Settings className="w-3.5 h-3.5 text-slate-500" />
              <span>
                {language === 'ml'
                  ? 'സേവ് ചെയ്ത വിവരങ്ങൾ (Mobile, PIN, API Key & Secret)'
                  : 'Saved Credentials (Mobile, PIN, API Key & Secret)'}
              </span>
            </span>
            {showKeySettings ? (
              <ChevronUp className="w-4 h-4" />
            ) : (
              <ChevronDown className="w-4 h-4" />
            )}
          </button>

          {showKeySettings && (
            <div className="p-3.5 border-t border-slate-800/80 space-y-3">
              <div>
                <label className="text-[11px] font-bold text-slate-300 block mb-1">
                  {language === 'ml'
                    ? 'രജിസ്റ്റർ ചെയ്ത 10-അക്ക മൊബൈൽ നമ്പർ'
                    : 'Registered 10-Digit Mobile Number'}
                </label>
                <input
                  type="tel"
                  maxLength={10}
                  value={savedMobile}
                  onChange={(e) => {
                    const val = e.target.value.replace(/\D+/g, '').slice(0, 10);
                    setSavedMobile(val);
                  }}
                  placeholder={
                    config.maskedMobile
                      ? language === 'ml'
                        ? `സേവ് ചെയ്തത്: ${config.maskedMobile} (മാറ്റണമെങ്കിൽ മാത്രം നൽകുക)`
                        : `Saved: ${config.maskedMobile} (enter only to change)`
                      : 'Enter 10-digit Upstox mobile (saved securely on server)'
                  }
                  className="w-full bg-slate-900 border border-slate-800 rounded-lg p-2 text-xs text-emerald-300 font-mono focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="text-[11px] font-bold text-slate-300 block mb-1">
                  {t.apiKey} (Client ID)
                </label>
                <input
                  type="text"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-800 rounded-lg p-2 text-xs text-white font-mono focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="text-[11px] font-bold text-slate-300 block mb-1">
                  {t.apiSecret}
                </label>
                <input
                  type="password"
                  value={apiSecret}
                  onChange={(e) => setApiSecret(e.target.value)}
                  placeholder="Upstox API Secret"
                  className="w-full bg-slate-900 border border-slate-800 rounded-lg p-2 text-xs text-white font-mono focus:border-emerald-500 focus:outline-none"
                />
              </div>
            </div>
          )}
        </div>
      </form>
    </>
  );
};

