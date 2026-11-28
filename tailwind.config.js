/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'media',
  theme: {
    extend: {
      colors: {
        apple: {
          bg: '#F2F2F7',
          bgDark: '#000000',
          card: '#FFFFFF',
          cardDark: '#1C1C1E',
          elevatedDark: '#2C2C2E',
          red: '#FF3B30',
          pink: '#FA114F',
          orange: '#FF9500',
          green: '#34C759',
          mint: '#00C7BE',
          teal: '#30B0C7',
          blue: '#007AFF',
          indigo: '#5856D6',
          purple: '#AF52DE',
          gray: '#8E8E93',
          separator: '#E5E5EA',
          separatorDark: '#38383A',
        },
      },
      fontFamily: {
        sans: [
          '-apple-system',
          'BlinkMacSystemFont',
          '"SF Pro Display"',
          '"SF Pro Text"',
          '"PingFang SC"',
          '"Helvetica Neue"',
          'sans-serif',
        ],
        rounded: [
          '"SF Pro Rounded"',
          '-apple-system',
          'BlinkMacSystemFont',
          '"PingFang SC"',
          'sans-serif',
        ],
      },
    },
  },
  plugins: [],
};
