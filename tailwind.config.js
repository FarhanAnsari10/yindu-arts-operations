/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#1c1712',
        paper: '#faf5f0',
        clay: '#d96b27',
        muted: '#898078',
        line: '#e9e0d4',
        sage: '#77816a',
      },
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'DM Sans', 'sans-serif'],
        display: ['"Plus Jakarta Sans"', 'DM Sans', 'sans-serif'],
        mono: ['"Red Hat Mono"', 'DM Mono', 'monospace'],
      },
      boxShadow: {
        soft: '0 18px 50px rgba(42, 31, 24, .07)',
      },
    },
  },
  plugins: [],
}
