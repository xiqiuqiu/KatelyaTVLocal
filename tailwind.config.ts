import type { Config } from 'tailwindcss';
import defaultTheme from 'tailwindcss/defaultTheme';

const config: Config = {
  darkMode: 'class',
  // 避免触屏点击后 hover 态残留（仅在精细指针 + 真 hover 设备启用 hover 变体）
  future: {
    hoverOnlyWhenSupported: true,
  },
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      screens: {
        xs: '475px',
        'mobile-landscape': {
          raw: '(orientation: landscape) and (max-height: 700px)',
        },
      },
      gridTemplateColumns: {
        '13': 'repeat(13, minmax(0, 1fr))',
        '14': 'repeat(14, minmax(0, 1fr))',
        '15': 'repeat(15, minmax(0, 1fr))',
        '16': 'repeat(16, minmax(0, 1fr))',
      },
      fontFamily: {
        primary: ['var(--font-primary)', ...defaultTheme.fontFamily.sans],
        display: ['var(--font-display)', ...defaultTheme.fontFamily.serif],
        mono: ['var(--font-mono)', ...defaultTheme.fontFamily.mono],
      },
      borderRadius: {
        'ui-xs': 'var(--ui-radius-xs)',
        'ui-sm': 'var(--ui-radius-sm)',
        'ui-md': 'var(--ui-radius-md)',
        'ui-lg': 'var(--ui-radius-lg)',
      },
      colors: {
        ui: {
          bg: 'rgb(var(--ui-bg) / <alpha-value>)',
          surface: 'rgb(var(--ui-surface) / <alpha-value>)',
          surfaceStrong: 'rgb(var(--ui-surface-strong) / <alpha-value>)',
          border: 'rgb(var(--ui-border) / <alpha-value>)',
          text: 'rgb(var(--ui-text) / <alpha-value>)',
          muted: 'rgb(var(--ui-text-muted) / <alpha-value>)',
          accent: 'rgb(var(--ui-accent) / <alpha-value>)',
          accentWarm: 'rgb(var(--ui-accent-warm) / <alpha-value>)',
          cta: 'rgb(var(--ui-cta) / <alpha-value>)',
          onCta: 'rgb(var(--ui-on-cta) / <alpha-value>)',
          onAccent: 'rgb(var(--ui-on-accent) / <alpha-value>)',
          success: 'rgb(var(--ui-success) / <alpha-value>)',
          critical: 'rgb(var(--ui-critical) / <alpha-value>)',
          focus: 'rgb(var(--ui-focus) / <alpha-value>)',
        },
        primary: {
          50: 'rgb(var(--ui-accent) / <alpha-value>)',
          100: 'rgb(var(--ui-accent) / <alpha-value>)',
          200: 'rgb(var(--ui-accent) / <alpha-value>)',
          300: 'rgb(var(--ui-accent) / <alpha-value>)',
          400: 'rgb(var(--ui-accent) / <alpha-value>)',
          500: 'rgb(var(--ui-accent) / <alpha-value>)',
          600: 'rgb(var(--ui-accent) / <alpha-value>)',
          700: 'rgb(var(--ui-accent) / <alpha-value>)',
          800: 'rgb(var(--ui-accent) / <alpha-value>)',
          900: 'rgb(var(--ui-accent) / <alpha-value>)',
        },
        dark: 'rgb(var(--ui-bg) / <alpha-value>)',
      },
      boxShadow: {
        'ui-soft': 'var(--ui-shadow-soft)',
        'ui-strong': 'var(--ui-shadow-strong)',
        'ui-glass': 'var(--ui-shadow-glass)',
      },
      transitionTimingFunction: {
        easeOutStrong: 'cubic-bezier(0.23, 1, 0.32, 1)',
        easeInOutStrong: 'cubic-bezier(0.77, 0, 0.175, 1)',
        easeDrawer: 'cubic-bezier(0.32, 0.72, 0, 1)',
      },
      transitionDuration: {
        motionFast: '120ms',
        motionBase: '180ms',
        motionSlow: '220ms',
      },
      keyframes: {
        flicker: {
          '0%, 19.999%, 22%, 62.999%, 64%, 64.999%, 70%, 100%': {
            opacity: '0.99',
            filter:
              'drop-shadow(0 0 1px rgba(252, 211, 77)) drop-shadow(0 0 15px rgba(245, 158, 11)) drop-shadow(0 0 1px rgba(252, 211, 77))',
          },
          '20%, 21.999%, 63%, 63.999%, 65%, 69.999%': {
            opacity: '0.4',
            filter: 'none',
          },
        },
        shimmer: {
          '0%': {
            backgroundPosition: '-700px 0',
          },
          '100%': {
            backgroundPosition: '700px 0',
          },
        },
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        slideUp: {
          '0%': { transform: 'translateY(10px)', opacity: '0' },
          '100%': { transform: 'translateY(0)', opacity: '1' },
        },
        slideDown: {
          '0%': { transform: 'translateY(-10px)', opacity: '0' },
          '100%': { transform: 'translateY(0)', opacity: '1' },
        },
      },
      animation: {
        flicker: 'flicker 3s linear infinite',
        shimmer: 'shimmer 1.3s linear infinite',
        'fade-in': 'fadeIn 180ms cubic-bezier(0.23, 1, 0.32, 1)',
        'slide-up': 'slideUp 220ms cubic-bezier(0.23, 1, 0.32, 1)',
        'slide-down': 'slideDown 220ms cubic-bezier(0.23, 1, 0.32, 1)',
      },
      backgroundImage: {
        'gradient-radial': 'radial-gradient(var(--tw-gradient-stops))',
        'gradient-conic':
          'conic-gradient(from 180deg at 50% 50%, var(--tw-gradient-stops))',
      },
    },
  },
  plugins: [require('@tailwindcss/forms')],
} satisfies Config;

export default config;
