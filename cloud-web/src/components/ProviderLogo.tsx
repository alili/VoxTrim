import React from 'react';

interface ProviderLogoProps {
  provider?: string;
  txType?: 'bonus' | 'recharge' | 'spend' | 'adjust';
  size?: 'sm' | 'md';
}

export const ProviderLogo: React.FC<ProviderLogoProps> = ({
  provider,
  txType,
  size = 'md',
}) => {
  const dim = size === 'sm' ? 'w-5 h-5' : 'w-7 h-7';
  const iconDim = size === 'sm' ? 'w-3 h-3' : 'w-4 h-4';

  if (txType === 'recharge') {
    return (
      <span
        className={`${dim} rounded-lg bg-emerald-500 text-white inline-flex items-center justify-center shrink-0 shadow-2xs`}
        title="微信支付"
      >
        <svg viewBox="0 0 24 24" className={iconDim} fill="currentColor">
          <path d="M9.5 4C5.36 4 2 6.8 2 10.25c0 1.98 1.12 3.74 2.86 4.89l-.72 2.16 2.52-1.26c.9.25 1.85.39 2.84.39.32 0 .63-.02.94-.05A5.86 5.86 0 0 1 10 14.5c0-3.31 3.13-6 7-6 .35 0 .69.02 1.03.07C17.2 5.95 13.68 4 9.5 4zm7.5 6c-3.04 0-5.5 2.07-5.5 4.62 0 2.55 2.46 4.63 5.5 4.63.74 0 1.44-.12 2.09-.34l1.91.95-.53-1.6C21.69 17.4 22.5 16.09 22.5 14.62 22.5 12.07 20.04 10 17 10z" />
        </svg>
      </span>
    );
  }

  if (txType === 'bonus') {
    return (
      <span
        className={`${dim} rounded-lg bg-sky-500 text-white inline-flex items-center justify-center shrink-0 shadow-2xs`}
        title="系统赠送"
      >
        <svg viewBox="0 0 24 24" className={iconDim} fill="none" stroke="currentColor" strokeWidth="2.2">
          <path d="M20 12v10H4V12M2 7h20v5H2zM12 22V7M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z" />
        </svg>
      </span>
    );
  }

  if (txType === 'adjust') {
    return (
      <span
        className={`${dim} rounded-lg bg-amber-500 text-white inline-flex items-center justify-center shrink-0 shadow-2xs`}
        title="管理员调账"
      >
        <svg viewBox="0 0 24 24" className={iconDim} fill="none" stroke="currentColor" strokeWidth="2.2">
          <path d="M12 2l3 6 6 .9-4.5 4.3 1.1 6.3L12 16.5 6.4 19.5l1.1-6.3L3 8.9 9 8z" />
        </svg>
      </span>
    );
  }

  switch (provider) {
    case 'deepseek':
      return (
        <span
          className={`${dim} rounded-lg bg-[#4D6BFE] text-white inline-flex items-center justify-center shrink-0 shadow-2xs`}
          title="DeepSeek 深度求索"
        >
          <svg viewBox="0 0 24 24" className={iconDim} fill="currentColor">
            <path d="M19.6 10.2c-.8-2.9-3.5-5-6.7-5-2.6 0-4.9 1.4-6.1 3.6C4.4 9.2 2.5 11.3 2.5 13.8c0 2.9 2.4 5.2 5.4 5.2h9.8c2.4 0 4.3-1.9 4.3-4.3 0-2.1-1-3.9-2.4-4.5zm-7.1 5.3c-1.8 0-3.2-1.4-3.2-3.2 0-1.4.9-2.6 2.1-3 .3 1.6 1.5 2.9 3.1 3.3-.4 1.6-1.2 2.9-2 2.9z" />
          </svg>
        </span>
      );

    case 'gemini':
      return (
        <span
          className={`${dim} rounded-lg bg-gradient-to-br from-blue-500 via-indigo-500 to-purple-500 text-white inline-flex items-center justify-center shrink-0 shadow-2xs`}
          title="Google Gemini"
        >
          <svg viewBox="0 0 24 24" className={iconDim} fill="currentColor">
            <path d="M12 2c.6 5.2 4.8 9.4 10 10-5.2.6-9.4 4.8-10 10-.6-5.2-4.8-9.4-10-10 5.2-.6 9.4-4.8 10-10z" />
          </svg>
        </span>
      );

    case 'openai':
      return (
        <span
          className={`${dim} rounded-lg bg-slate-900 text-white inline-flex items-center justify-center shrink-0 shadow-2xs`}
          title="OpenAI"
        >
          <svg viewBox="0 0 24 24" className={iconDim} fill="none" stroke="currentColor" strokeWidth="1.9">
            <circle cx="12" cy="12" r="8" />
            <path d="M12 4v16M5.1 8l13.8 8M18.9 8L5.1 16" />
          </svg>
        </span>
      );

    case 'volcengine_doubao':
      return (
        <span
          className={`${dim} rounded-lg bg-gradient-to-br from-orange-500 to-rose-500 text-white inline-flex items-center justify-center shrink-0 shadow-2xs`}
          title="火山引擎豆包"
        >
          <svg viewBox="0 0 24 24" className={iconDim} fill="currentColor">
            <path d="M12 2.5L4.5 9.8c-1.5 1.5-1.5 4 0 5.5L12 21.5l7.5-6.2c1.5-1.5 1.5-4 0-5.5L12 2.5zm0 5.2l3.8 4.1-3.8 3.6-3.8-3.6L12 7.7z" />
          </svg>
        </span>
      );

    case 'xfyun':
      return (
        <span
          className={`${dim} rounded-lg bg-[#0070F3] text-white inline-flex items-center justify-center shrink-0 shadow-2xs`}
          title="科大讯飞"
        >
          <svg viewBox="0 0 24 24" className={iconDim} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
            <path d="M5 10v4M9 6v12M13 8v8M17 5v14M21 10v4" />
          </svg>
        </span>
      );

    case 'local_sensevoice':
      return (
        <span
          className={`${dim} rounded-lg bg-violet-600 text-white inline-flex items-center justify-center shrink-0 shadow-2xs`}
          title="本地 SenseVoice"
        >
          <svg viewBox="0 0 24 24" className={iconDim} fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="6" y="6" width="12" height="12" rx="2" />
            <path d="M9 1v3M15 1v3M9 20v3M15 20v3M1 9h3M1 15h3M20 9h3M20 15h3" />
          </svg>
        </span>
      );

    default:
      return (
        <span
          className={`${dim} rounded-lg bg-indigo-500 text-white inline-flex items-center justify-center shrink-0 shadow-2xs`}
          title="云端 AI 服务"
        >
          <svg viewBox="0 0 24 24" className={iconDim} fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" />
          </svg>
        </span>
      );
  }
};
